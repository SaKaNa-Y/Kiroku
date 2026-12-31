import type { WorkComment } from '@kiroku/github-sync/work'
import type { InboxThread } from '../../../shared/inbox'

// A review comment, push or check can update a PR without appearing in
// its issue comments. Do not acknowledge it on the strength of a title.
export function latestComment(item: InboxThread, url: string, comments: WorkComment[]) {
  if (!item.target || item.target !== url || !item.commentUrl) return
  const prefix = 'https://api.github.com/repos/' + item.repo + '/issues/comments/'
  if (!item.commentUrl.startsWith(prefix)) return
  const id = item.commentUrl.slice(prefix.length)
  const latest = comments.at(-1)
  if (
    !/^[1-9]\d*$/.test(id) ||
    !latest?.id ||
    latest.url !== url + '#issuecomment-' + id ||
    !latest.body.trim()
  )
    return
  if (Date.parse(latest.createdAt) !== Date.parse(item.updatedAt)) return
  return latest.id
}

export function onVisible(passage: HTMLElement, displayed: () => void) {
  let live = true
  function check() {
    if (!live || !passage.isConnected || document.hidden || !document.hasFocus()) return
    const box = passage.getBoundingClientRect()
    const left = Math.max(0, box.left)
    const right = Math.min(innerWidth, box.right)
    const top = Math.max(0, box.top)
    const bottom = Math.min(innerHeight, box.bottom)
    if (right <= left || bottom <= top) return
    const node = document.elementFromPoint((left + right) / 2, (top + bottom) / 2)
    if (!node || !passage.contains(node)) return
    stop()
    displayed()
  }
  const observer = new IntersectionObserver(
    (entries) => {
      if (entries.some((entry) => entry.isIntersecting)) check()
    },
    { threshold: [0, 0.5, 1] },
  )
  function stop() {
    live = false
    observer.disconnect()
    document.removeEventListener('visibilitychange', check)
    window.removeEventListener('focus', check)
    document.removeEventListener('scroll', check, true)
  }
  observer.observe(passage)
  document.addEventListener('visibilitychange', check)
  window.addEventListener('focus', check)
  document.addEventListener('scroll', check, true)
  return stop
}
