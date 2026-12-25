import { createHash } from 'node:crypto'
import type { Citation } from '../shared/records/facts'
import type { WebLink, WebRequest } from '../shared/bridge'

export function webDestination(raw: string) {
  if (!/^https?:\/\/[^/\\?#]/i.test(raw) || /[\\\p{Cc}]/u.test(raw)) return
  try {
    const target = new URL(raw)
    if (target.username || target.password || /^https?:\/\/[^/?#]*@/i.test(raw)) return
    return target.href
  } catch {
    return
  }
}

// Confirmation repeats the same scoped read. A different revision or occurrence
// cannot satisfy an old request, even if it now contains a different valid URL.
export function webDirectory(
  scope: Omit<WebRequest, 'linkId'>,
  text: string,
  links: Citation[],
): WebLink[] {
  const revision = createHash('sha256').update(text).digest('hex')
  return links.flatMap(({ at: { start, end }, url }) => {
    const href = webDestination(url)
    if (!href || text[start] === '!') return []
    const linkId = createHash('sha256')
      .update(
        JSON.stringify([scope.viewId, scope.recordRef, scope.fileId, revision, start, end, href]),
      )
      .digest('hex')
    return [{ start, end, href, request: { ...scope, linkId } }]
  })
}
