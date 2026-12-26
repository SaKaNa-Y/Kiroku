import { statusProvider } from '#src/gh'
import type { RequestProvider } from '#src/index'

export async function repositoryVisibility(
  provider: RequestProvider,
  repo: string,
  signal?: AbortSignal,
) {
  if (!/^[a-z0-9_-]+\/(?!\.{1,2}$)[a-z0-9_.-]+$/.test(repo)) return
  const { status, data } = await statusProvider(provider).request('GET', '/repos/' + repo, {
    signal: AbortSignal.any([AbortSignal.timeout(15000), ...(signal ? [signal] : [])]),
  })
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
