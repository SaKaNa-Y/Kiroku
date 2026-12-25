import type { SyncResult, RequestProvider } from '@kiroku/github-sync'

export function checkResult(result: SyncResult) {
  if (!result.ok) return result.error.retryAt
  const number: string = result.ref.number
  const title: string = result.data.title
  // @ts-expect-error A successful issue cannot be merged.
  const invalid: SyncResult = {
    ok: true,
    input: result.input,
    ref: { ...result.ref, kind: 'issue' },
    data: { ...result.data, state: 'merged', isDraft: false },
  }
  return { number, title, invalid }
}

export async function checkProvider(provider: RequestProvider) {
  const response = await provider.request('GET', '/user')
  // @ts-expect-error Headers must retain its type.
  response.headers.missingMethod()
}
