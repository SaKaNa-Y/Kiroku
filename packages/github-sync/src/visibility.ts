import { statusProvider, verificationFailure, withRecordsLimits } from '#src/gh'
import type { RequestProvider } from '#src/index'

export async function repositoryVisibility(
  provider: RequestProvider,
  repo: string,
  signal?: AbortSignal,
  onLimit?: (retryAt: number) => void,
) {
  if (!/^[a-z0-9_-]+\/(?!\.{1,2}$)[a-z0-9_.-]+$/.test(repo)) return
  const request = () =>
    statusProvider(provider).request('GET', '/repos/' + repo, {
      signal: AbortSignal.any([AbortSignal.timeout(15000), ...(signal ? [signal] : [])]),
    })
  const response = onLimit
    ? await withRecordsLimits(request).catch((error) => {
        const failure = verificationFailure(error)
        if (failure.status !== 'rate-limited') throw error
        onLimit(failure.retryAt)
      })
    : await request()
  if (!response) return
  const { status, data, rateLimit } = response
  if (rateLimit?.remaining === 0 && rateLimit.resetAt) onLimit?.(rateLimit.resetAt.getTime())
  if (
    status !== 200 ||
    !data ||
    typeof data !== 'object' ||
    !('id' in data) ||
    typeof data.id !== 'number' ||
    !Number.isSafeInteger(data.id) ||
    data.id < 1 ||
    !('full_name' in data) ||
    typeof data.full_name !== 'string' ||
    data.full_name.toLowerCase() !== repo ||
    !('visibility' in data) ||
    (data.visibility !== 'public' && data.visibility !== 'private') ||
    !('private' in data) ||
    data.private !== (data.visibility === 'private')
  )
    return
  return { id: data.id, visibility: data.visibility } as const
}
