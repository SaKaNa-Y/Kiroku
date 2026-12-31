import { AsyncLocalStorage } from 'node:async_hooks'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { ForgeApiError, RateLimitedError, TokenRevokedError } from 'forges'
import { github, type GitHubProvider } from 'forges/github'
import type { RequestProvider } from '#src/index'
import { exchange, type WorkExchange } from '#src/work-transport'
import { connection } from '#src/targets'

const run = promisify(execFile)
interface Reader extends RequestProvider {
  recheck(signal: AbortSignal): Promise<() => boolean> | undefined
}
const readers = new WeakMap<RequestProvider, Reader>()

// The workspace can time out and Records can cancel a batch before a shared
// credential check finishes. A terminal rejection still ends the bound session.
function registerReader(
  provider: RequestProvider,
  reader: Reader,
  onRejected: () => Promise<void> | undefined,
) {
  function observe<T>(request: Promise<T>, signal?: AbortSignal) {
    return request.catch(async (error) => {
      if (signal?.aborted) await onRejected()
      throw error
    })
  }
  readers.set(provider, {
    instance: reader.instance,
    request: (method, path, options) =>
      observe(reader.request(method, path, options), options?.signal),
    recheck(signal) {
      const check = reader.recheck(signal)
      return check && observe(check, signal)
    },
  })
}

// Joining an active request bypasses the token callback. Recheck an expired binding first.
export function recheckAccess(provider: RequestProvider, signal: AbortSignal) {
  return readers.get(provider)?.recheck(signal)
}

// Only library-owned status queries can be replayed. Direct forge calls keep their own semantics.
export function statusProvider(provider: RequestProvider) {
  return readers.get(provider) ?? provider
}

function unauthorized(retryAt?: number) {
  if (retryAt && retryAt > Date.now()) return new RecoveryLimited(retryAt)
  return new ForgeApiError('Could not verify the GitHub CLI account.', 401, '')
}

export function isCredentialRejected(error: unknown) {
  return (
    error instanceof TokenRevokedError || (error instanceof ForgeApiError && error.status === 401)
  )
}

class RecoveryLimited extends ForgeApiError {
  readonly retryAt: number
  constructor(retryAt: number) {
    super('GitHub account recovery rate limited.', 401, '')
    this.retryAt = retryAt
  }
}

class MissingCliLogin extends ForgeApiError {}

// A lazy CLI renewal can be the only request made during a GraphQL read.
export class VerificationLimit extends RateLimitedError {
  constructor(until: number) {
    super('GitHub verification rate limit reached.', 429, '', { resetAt: new Date(until) })
  }
}

interface AccountSession {
  retryAt(resource: 'core' | 'graphql', response?: Response): number
  limited(until: number): Promise<void>
  rejected(): Promise<void>
  rotated(): void
}

// Expose only the recovery action and deadline. Never return response bodies or CLI output.
export function verificationFailure(error: unknown) {
  if (error instanceof RecoveryLimited)
    return { status: 'rejected', retryAt: error.retryAt } as const
  if (error instanceof MissingCliLogin) return { status: 'cli-missing' } as const
  if (isCredentialRejected(error)) return { status: 'rejected' } as const
  if (error instanceof RateLimitedError) {
    const now = Date.now()
    const reset = error.resetAt?.getTime()
    return { status: 'rate-limited', retryAt: reset && reset > now ? reset : now + 60_000 } as const
  }
  if (error instanceof ForgeApiError) {
    if (error.status === 403) return { status: 'permission' } as const
    if ([500, 502, 503, 504].includes(error.status)) return { status: 'unavailable' } as const
    return { status: 'failed' } as const
  }
  return { status: 'unreachable' } as const
}

// Keep the CLI's config location, but never let a shell token override a desktop selection.
export function githubCliEnvironment(): NodeJS.ProcessEnv {
  const { HOME, PATH, GH_CONFIG_DIR, XDG_CONFIG_HOME } = process.env
  return {
    HOME,
    PATH,
    GH_CONFIG_DIR,
    XDG_CONFIG_HOME,
    GH_PROMPT_DISABLED: '1',
    GH_NO_UPDATE_NOTIFIER: '1',
    GH_NO_EXTENSION_UPDATE_NOTIFIER: '1',
    GH_TELEMETRY: '0',
  }
}

class CliDeadline extends Error {}

async function cliToken(
  host: string,
  user: string | undefined,
  env: NodeJS.ProcessEnv,
  desktop: boolean,
) {
  const args = ['auth', 'token', '--hostname', host]
  if (user) args.push('--user', user)
  try {
    // gh can renew an expiring token in the credential store. Stop waiting
    // after the desktop deadline, but let that renewal finish without a signal.
    const reading = run('gh', args, { env })
    let timer: NodeJS.Timeout | undefined
    const { stdout } = await (desktop
      ? Promise.race([
          reading,
          new Promise<never>((_, reject) => {
            timer = setTimeout(() => reject(new CliDeadline()), 15_000)
            timer.unref()
          }),
        ]).finally(() => clearTimeout(timer))
      : reading)
    const token = stdout.trim()
    if (token && !/\s/.test(token)) return token
  } catch (error) {
    if (
      error instanceof CliDeadline ||
      (error instanceof Error && 'killed' in error && error.killed)
    )
      throw new Error('GitHub CLI timed out.')
    // The exception may contain the token or CLI diagnostics.
  }
  throw new MissingCliLogin('The selected GitHub CLI login is unavailable.', 401, '')
}

interface Account {
  id: number
  login: string
  restRetryAt?: number
  name?: string
  avatarUrl?: string
  scopes: string | undefined
}

interface Credential {
  token: string
  expires: number
}

function checkBinding(previous: Account, next: Account, rotated = false) {
  if (previous.id !== next.id) throw unauthorized()
  if (previous.scopes !== next.scopes || (!next.scopes && rotated))
    throw unauthorized(next.restRetryAt)
}

// forges normally sleeps and replays short Retry-After responses. Records
// returns the deadline immediately so only the scheduler decides when to retry.
function reportLimit({ wait }: { wait: number }): never {
  throw new RateLimitedError('GitHub rate limit reached.', 429, '', {
    resetAt: new Date(Date.now() + wait),
  })
}

// forges prefers Retry-After even when the exhausted budget resets later.
// Keep the budget scoped to this request, including concurrent client calls.
const budget = new AsyncLocalStorage<{ resetAt?: Date }>()
export const recordsLimits = {
  onRetry(event: { wait: number }) {
    // The same provider also serves standalone calls, which retain forges' retry.
    if (budget.getStore()) reportLimit(event)
  },
  onRateLimit({ rateLimit }: { rateLimit: { remaining?: number; resetAt?: Date } }) {
    const current = budget.getStore()
    if (current) current.resetAt = rateLimit.remaining === 0 ? rateLimit.resetAt : undefined
  },
}

export async function withRecordsLimits<T>(request: () => Promise<T>): Promise<T> {
  const current: { resetAt?: Date } = {}
  try {
    return await budget.run(current, request)
  } catch (error) {
    const { resetAt } = current
    if (error instanceof RateLimitedError && resetAt && (!error.resetAt || resetAt > error.resetAt))
      throw new RateLimitedError('GitHub rate limit reached.', error.status, '', { resetAt })
    throw error
  }
}

async function verify(
  baseUrl: string,
  token: string,
  desktop = true,
  signal?: AbortSignal,
): Promise<Account> {
  signal?.throwIfAborted()
  const probe = github({
    ...recordsLimits,
    baseUrl,
    readOnly: true,
    auth: { type: 'token', token },
  })
  const request = () =>
    probe.request<unknown>('GET', '/user', {
      signal: desktop
        ? AbortSignal.any([AbortSignal.timeout(15_000), ...(signal ? [signal] : [])])
        : undefined,
    })
  // Keep the REST budget of a lazy identity check separate from the status query.
  const { data, headers, rateLimit } =
    desktop || budget.getStore() ? await withRecordsLimits(request) : await request()
  if (!data || typeof data !== 'object' || !('id' in data) || !('login' in data))
    throw unauthorized()
  const { id, login } = data
  if (
    typeof id !== 'number' ||
    !Number.isSafeInteger(id) ||
    id < 1 ||
    typeof login !== 'string' ||
    !validLogin(login)
  )
    throw unauthorized()
  const scopes = headers
    .get('x-oauth-scopes')
    ?.split(',')
    .map((s) => s.trim())
    .filter(Boolean)
    .sort()
    .join(',')
  const name =
    'name' in data && typeof data.name === 'string'
      ? data.name.trim().slice(0, 128) || undefined
      : undefined
  const avatarUrl =
    'avatar_url' in data && typeof data.avatar_url === 'string' && data.avatar_url.length <= 2048
      ? data.avatar_url
      : undefined
  const restRetryAt = rateLimit?.remaining === 0 ? rateLimit.resetAt?.getTime() : undefined
  return { id, login, scopes, name, avatarUrl, restRetryAt }
}

function validLogin(user: string) {
  return typeof user === 'string' && /^[a-z0-9][a-z0-9_-]*$/i.test(user)
}

/** Use the selected CLI account or bind to the first verified account on this host. */
export function gh({
  user,
  instance = 'github.com',
}: { user?: string; instance?: string } = {}): GitHubProvider {
  if (user !== undefined && !validLogin(user)) throw new TypeError('Expected a GitHub login.')
  return cliClient(instance, user, 'standalone').provider
}

type VerificationContext = () => { id?: number; retryAt?: number; cancelled?: boolean }

/** Verify the selected GitHub.com login before returning a client pinned to that identity. */
export async function verifyCliAccount(
  login: string,
  restoring = false,
  signal?: AbortSignal,
  context?: VerificationContext,
): Promise<
  Account & {
    provider: GitHubProvider
    isPaused: () => boolean
    recheck: (signal?: AbortSignal) => Promise<void>
    exchange?: (request: WorkExchange) => Promise<Response>
    bindSession?: (session: AccountSession) => void
  }
> {
  if (!validLogin(login)) throw new TypeError('Expected a GitHub login.')
  return cliClient('github.com', login, 'desktop', restoring, context).verifyAccount(signal)
}

function cliClient(
  instance: string,
  user: string | undefined,
  mode: 'desktop' | 'standalone',
  restoring = false,
  context?: VerificationContext,
) {
  const { instance: host, baseUrl } = connection(instance)
  let account: Account | undefined
  let cached: Credential | undefined
  let pending: Promise<Credential> | undefined
  let paused = false
  let rejected: Credential | undefined
  let verifyAfter = 0
  let session: AccountSession | undefined

  function checkRestLimit() {
    const verification = session ? undefined : context?.()
    if (verification?.cancelled) throw new Error('GitHub sign-in cancelled.')
    const until = Math.max(verifyAfter, session?.retryAt('core') ?? verification?.retryAt ?? 0)
    if (until > Date.now()) {
      // A rejected CLI token must be paused even if we cannot probe its replacement.
      if (rejected) throw new RecoveryLimited(until)
      throw new VerificationLimit(until)
    }
  }
  async function resolve(signal?: AbortSignal) {
    checkRestLimit()
    const login = account?.login ?? user
    const env =
      mode === 'desktop' ? githubCliEnvironment() : { ...process.env, GH_PROMPT_DISABLED: '1' }
    signal?.throwIfAborted()
    let token = await cliToken(host, login, env, mode === 'desktop')
    if (rejected?.token === token) throw unauthorized()
    let next: Account
    try {
      checkRestLimit()
      next = await verify(baseUrl, token, mode === 'desktop', signal)
    } catch (error) {
      // Only a real 401 on the bound login can spend the single recovery attempt.
      if (
        mode !== 'desktop' ||
        (!account && !restoring) ||
        rejected ||
        !(error instanceof TokenRevokedError)
      )
        throw error
      signal?.throwIfAborted()
      try {
        const replacement = await cliToken(host, login, env, true)
        if (token === replacement) throw error
        token = replacement
        checkRestLimit()
        next = await verify(baseUrl, token, true, signal)
      } catch (failure) {
        signal?.throwIfAborted()
        const reason = verificationFailure(failure)
        if (reason.status === 'rate-limited') throw new RecoveryLimited(reason.retryAt)
        throw unauthorized()
      }
    }
    // A rename invalidates the selected CLI login. Only the same user keeps the deadline.
    if (login && next.login.toLowerCase() !== login.toLowerCase()) {
      const id = account?.id ?? context?.().id
      throw unauthorized(next.id === id ? next.restRetryAt : undefined)
    }
    if (account) checkBinding(account, next, cached?.token !== token)
    if (mode === 'desktop' && next.restRetryAt && next.restRetryAt > Date.now()) {
      verifyAfter = next.restRetryAt
      await session?.limited(verifyAfter)
    }
    // Another request can reject this token while the desktop saves the deadline.
    if (paused || rejected?.token === token) throw unauthorized()
    if (account && cached?.token !== token) session?.rotated()
    account = next
    if (cached?.token !== token) cached = { token, expires: 0 }
    cached.expires = Date.now() + 120_000
    rejected = undefined
    return cached
  }

  async function acquire(signal?: AbortSignal) {
    if (paused) throw unauthorized()
    if (pending) return pending
    if (cached && Date.now() < cached.expires) return cached
    pending = resolve(signal)
      .catch(async (error) => {
        const failure = verificationFailure(error)
        if (mode === 'desktop' && 'retryAt' in failure && failure.retryAt) {
          verifyAfter = failure.retryAt
          await session?.limited(verifyAfter)
        }
        // Check after saving on both paths. A concurrent 401 takes precedence over a limit.
        if (isCredentialRejected(error) || (mode === 'desktop' && rejected)) {
          paused = true
          rejected = undefined
          cached = undefined
        }
        if (mode === 'desktop' && failure.status === 'rate-limited') {
          if (paused) throw new RecoveryLimited(verifyAfter)
          throw new VerificationLimit(verifyAfter)
        }
        throw error
      })
      .finally(() => {
        pending = undefined
      })
    return pending
  }

  function invalidate(credential: Credential, signal?: AbortSignal, retried = false) {
    if (cached !== credential) return
    cached = undefined
    if (retried || (mode === 'desktop' && signal?.aborted && !pending)) paused = true
    else rejected = credential
  }

  // Pin the exact credential across transport retries, even when another read refreshes it.
  const active = new AsyncLocalStorage<Credential>()
  const forge = github({
    ...recordsLimits,
    baseUrl,
    readOnly: true,
    auth: {
      type: 'token',
      async token() {
        // forges asks for a token again after a rate-limit wait.
        const pinned = active.getStore()
        const current = await acquire()
        if (pinned && pinned !== current) throw unauthorized()
        return current.token
      },
    },
  })
  const credentials = new WeakMap<AbortSignal, Credential>()
  const reader: Reader = {
    instance: forge.instance,
    recheck(signal) {
      const pinned = credentials.get(signal)
      if (!pinned || (pinned === cached && Date.now() < pinned.expires)) return
      return acquire().then((current) => () => current === credentials.get(signal))
    },
    async request(method, path, options) {
      let denied: string | undefined
      for (let attempt = 0; ; attempt++) {
        const credential = await acquire()
        options?.signal?.throwIfAborted()
        // Either budget can change while this request waits for the CLI.
        if (method === 'GET') checkRestLimit()
        else {
          const until = session?.retryAt('graphql') ?? 0
          if (until > Date.now())
            throw new RateLimitedError('GitHub rate limit reached.', 429, '', {
              resetAt: new Date(until),
            })
        }
        if (credential.token === denied) throw unauthorized()
        if (options?.signal) credentials.set(options.signal, credential)
        let response
        try {
          response = await active.run(credential, () => forge.request(method, path, options))
        } catch (error) {
          if (!(error instanceof TokenRevokedError)) throw error
          denied = credential.token
          invalidate(credential, options?.signal, attempt > 0)
          if (attempt || paused) throw unauthorized()
          if (options?.signal?.aborted && pending) await pending
          options?.signal?.throwIfAborted()
          continue
        }
        if (pending) await pending
        if (cached !== credential) throw unauthorized()
        return response
      }
    },
  }
  registerReader(forge, reader, () => (paused ? session?.rejected() : undefined))
  return {
    provider: forge,
    async verifyAccount(signal?: AbortSignal) {
      await acquire(signal)
      if (!account) throw unauthorized()
      const result = {
        ...account,
        provider: forge,
        async exchange(request: WorkExchange) {
          if (request.mutation && cached) cached.expires = 0
          const credential = await acquire(request.signal)
          if (paused || cached !== credential) throw unauthorized()
          try {
            const response = await exchange(credential.token, request)
            if (response.status === 401) {
              invalidate(credential, request.signal)
              if (rejected === credential) {
                // The 401 itself can exhaust the REST budget for the identity probe.
                if (request.path !== '/graphql' && session)
                  verifyAfter = Math.max(verifyAfter, session.retryAt('core', response))
                // Recover the binding only. Return the original failure even on success.
                await acquire().catch(() => {})
              }
            }
            return response
          } catch {
            throw new Error('GitHub transport unavailable.')
          }
        },
        bindSession(next: AccountSession) {
          session = next
        },
        isPaused: () => paused,
        async recheck(signal?: AbortSignal) {
          if (cached) cached.expires = 0
          await acquire(signal)
          Object.assign(result, account)
        },
      }
      return result
    },
  }
}

/** Personal tokens require explicit replacement after rejection. Never retry with CLI credentials. */
export async function verifyTokenAccount(token: string) {
  if (!/^(ghp_|github_pat_)[A-Za-z0-9_]+$/.test(token))
    throw new TypeError('Expected a personal token.')
  const { baseUrl } = connection('github.com')
  const identity = await verify(baseUrl, token)
  const provider = github({
    ...recordsLimits,
    baseUrl,
    readOnly: true,
    auth: { type: 'token', token },
  })
  let paused = false
  let session: AccountSession | undefined
  const reader: Reader = {
    instance: provider.instance,
    // A personal token cannot rotate within this provider.
    recheck() {
      return paused ? Promise.reject(unauthorized()) : undefined
    },
    async request(method, path, options) {
      if (paused) throw unauthorized()
      try {
        return await provider.request(method, path, options)
      } catch (error) {
        if (isCredentialRejected(error)) {
          paused = true
          throw unauthorized()
        }
        throw error
      }
    },
  }
  registerReader(provider, reader, () => (paused ? session?.rejected() : undefined))
  const result = {
    ...identity,
    provider,
    async exchange(request: WorkExchange) {
      if (paused) throw unauthorized()
      try {
        const response = await exchange(token, request)
        if (response.status === 401) paused = true
        return response
      } catch {
        throw new Error('GitHub transport unavailable.')
      }
    },
    bindSession(next: AccountSession) {
      session = next
    },
    isPaused: () => paused,
    async recheck() {
      if (paused) throw unauthorized()
      const next = await verify(baseUrl, token)
      checkBinding(identity, next)
      Object.assign(result, next)
    },
  }
  return result
}
