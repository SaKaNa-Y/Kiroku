import {
  ForgeApiError,
  ForgeNetworkError,
  ForgeTimeoutError,
  RateLimitedError,
  threadKey,
  type BaseOptions,
} from 'forges'
import { github, type GitHubProvider } from 'forges/github'
import type {
  ClientFor,
  FetchOptions,
  GitHubSync,
  GitHubTarget,
  RequestProvider,
  SyncOptions,
  SyncResult,
  TargetRef,
  SyncError,
} from '#src/index'
import { createBatcher, type Outcome } from '#src/batch'
import { recheckAccess, recordsLimits, VerificationLimit, withRecordsLimits } from '#src/gh'
import { readStatus } from '#src/status'
import { targetResolver } from '#src/targets'

// The reader attributes partial failures to the requested refs. It never receives record text or raw URLs.
type Reader = (
  provider: RequestProvider,
  targets: readonly TargetRef[],
  options: BaseOptions,
) => Promise<readonly Outcome[]>

function isForge(provider: RequestProvider): provider is GitHubProvider {
  return (
    'forge' in provider &&
    provider.forge === 'github' &&
    'threads' in provider &&
    'instance' in provider
  )
}

export function createGitHubSync<O extends SyncOptions>(options: O, read?: Reader): ClientFor<O>
export function createGitHubSync(options: SyncOptions, read?: Reader): GitHubSync {
  if (read !== undefined && typeof read !== 'function')
    throw new TypeError('Supply a batch reader.')
  if ((options.token !== undefined) === (options.provider !== undefined))
    throw new TypeError('Supply either a token or a provider.')
  if (options.token !== undefined && !options.token.trim())
    throw new TypeError('Supply a nonempty token.')
  const provider =
    options.token === undefined
      ? options.provider
      : github({
          ...(options.backoffOnLimit ? recordsLimits : {}),
          auth: { type: 'token', token: options.token },
          readOnly: true,
        })
  if (
    typeof provider?.request !== 'function' ||
    ('forge' in provider && provider.forge !== 'github')
  )
    throw new TypeError('Expected a GitHub request provider.')
  const forge = isForge(provider) ? provider : undefined
  const resolve = targetResolver(provider.instance)

  const enqueue = createBatcher(
    (signal) => (read ? undefined : recheckAccess(provider, signal)),
    async (refs, signal, limit) => {
      try {
        const request = () => readStatus(provider, refs, { signal }, limit, options.onBudget)
        const outcomes = read
          ? await read(provider, refs, { signal })
          : options.backoffOnLimit
            ? await withRecordsLimits(request)
            : await request()
        return new Map(outcomes.map((result) => [threadKey(result.ref), result]))
      } catch (cause) {
        const error = describeFailure(cause)
        return new Map<string, Outcome>(
          refs.map((ref) => [threadKey(ref), { ref, ok: false, error }]),
        )
      }
    },
    options.backoffOnLimit,
    options.graphQLCooldown,
  )

  async function fetch(input: GitHubTarget, options?: FetchOptions): Promise<SyncResult>
  async function fetch(
    input: readonly GitHubTarget[],
    options?: FetchOptions,
  ): Promise<SyncResult[]>
  async function fetch(
    input: GitHubTarget | readonly GitHubTarget[],
    options: FetchOptions = {},
  ): Promise<SyncResult | SyncResult[]> {
    const { signal } = options
    signal?.throwIfAborted()
    const inputs: readonly GitHubTarget[] = Array.isArray(input) ? input : [input]
    const unique = new Map<string, TargetRef>()
    const entries = inputs.map((input) => {
      const ref = resolve(input)
      if (ref) unique.set(threadKey(ref), ref)
      return { input, ref }
    })
    const byKey = await enqueue(unique, signal, options.canDispatch).catch((cause) => {
      signal?.throwIfAborted()
      const error = describeFailure(cause)
      return new Map<string, Outcome>(
        [...unique].map(([key, ref]) => [key, { ref, ok: false, error }]),
      )
    })
    signal?.throwIfAborted()
    const results = entries.map(({ input, ref }): SyncResult => {
      if (!ref)
        return {
          input,
          ref,
          ok: false,
          error: {
            code: 'invalid_target',
            message: 'Expected a pull request or issue on the connected GitHub host.',
          },
        }
      const outcome = byKey.get(threadKey(ref))
      if (!outcome)
        return {
          input,
          ref,
          ok: false,
          error: { code: 'provider_error', message: 'Missing result for this target.' },
        }
      return { ...outcome, input }
    })
    return Array.isArray(input) ? results : results[0]
  }
  return { forge, fetch }
}

function describeFailure(error: unknown): SyncError {
  if (error instanceof RateLimitedError)
    return {
      code: 'rate_limited',
      message: 'GitHub rate limit reached.',
      retryAt: error.resetAt,
      ...(error instanceof VerificationLimit ? { rateLimitResource: 'core' as const } : {}),
    }
  if (error instanceof ForgeTimeoutError)
    return { code: 'timeout', message: 'GitHub request timed out.' }
  if (error instanceof ForgeNetworkError)
    return { code: 'network_error', message: 'Could not reach GitHub.' }
  if (error instanceof ForgeApiError) {
    if (error.status === 401)
      return { code: 'unauthorized', message: 'GitHub authentication failed.' }
    if (error.status === 403) return { code: 'forbidden', message: 'GitHub denied access.' }
    if (error.status === 404)
      return { code: 'not_found', message: 'Target missing or inaccessible.' }
  }
  return { code: 'provider_error', message: 'GitHub request failed.' }
}
