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
  GitHubSync,
  GitHubTarget,
  RequestProvider,
  SyncOptions,
  SyncResult,
  TargetResult,
  TargetRef,
  SyncError,
} from '#src/index'
import { targetResolver } from '#src/targets'

type Outcome = TargetResult & { ref: TargetRef }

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

/** The private contract stage injects the batch reader. */
export function createGitHubSync<O extends SyncOptions>(options: O, read: Reader): ClientFor<O>
export function createGitHubSync(options: SyncOptions, read: Reader): GitHubSync {
  if (typeof read !== 'function') throw new TypeError('Supply a batch reader.')
  if ((options.token !== undefined) === (options.provider !== undefined))
    throw new TypeError('Supply either a token or a provider.')
  if (options.token !== undefined && !options.token.trim())
    throw new TypeError('Supply a nonempty token.')
  const provider =
    options.token === undefined
      ? options.provider
      : github({ auth: { type: 'token', token: options.token }, readOnly: true })
  if (
    typeof provider?.request !== 'function' ||
    ('forge' in provider && provider.forge !== 'github')
  )
    throw new TypeError('Expected a GitHub request provider.')
  const forge = isForge(provider) ? provider : undefined
  const resolve = targetResolver(provider.instance)

  async function fetch(input: GitHubTarget, options?: BaseOptions): Promise<SyncResult>
  async function fetch(input: readonly GitHubTarget[], options?: BaseOptions): Promise<SyncResult[]>
  async function fetch(
    input: GitHubTarget | readonly GitHubTarget[],
    options: BaseOptions = {},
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
    const outcomes = unique.size
      ? await readBatch(provider, [...unique.values()], read, signal)
      : []
    signal?.throwIfAborted()
    const byKey = new Map(outcomes.map((item) => [threadKey(item.ref), item]))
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
    return { code: 'rate_limited', message: 'GitHub rate limit reached.', retryAt: error.resetAt }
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

async function readBatch(
  provider: RequestProvider,
  targets: TargetRef[],
  read: Reader,
  signal?: AbortSignal,
): Promise<readonly Outcome[]> {
  // Stop waiting even if a custom provider ignores the signal.
  let abort: (() => void) | undefined
  try {
    if (!signal) return await read(provider, targets, {})
    return await new Promise<readonly Outcome[]>((resolve, reject) => {
      abort = () => reject(signal.reason)
      signal.addEventListener('abort', abort, { once: true })
      read(provider, targets, { signal }).then(resolve, reject)
    })
  } catch (cause) {
    signal?.throwIfAborted()
    const error = describeFailure(cause)
    return targets.map((ref) => ({ ok: false, ref, error }))
  } finally {
    if (abort) signal?.removeEventListener('abort', abort)
  }
}
