// Match within paragraphs, even when a link or syntax highlighting splits a
// phrase across inline elements. Keeping ranges out of React's tree preserves
// pointer actions, code copying and the exact text rendered in the reader.
export function findRanges(article: HTMLElement, terms: string[], originalOnly = false) {
  const matches: Range[] = []
  const query = [...new Set(terms.filter(Boolean))].sort((a, b) => b.length - a.length)
  if (!query.length) return matches
  const expression = new RegExp(
    query.map((term) => term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|'),
    'giu',
  )
  const root = originalOnly ? article.querySelector('.prose') : article
  if (!root) return matches
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
  let block: Element | null = null
  let nodes: { text: Text; from: number; to: number }[] = []
  let content = ''
  function finish() {
    let pos = 0
    for (const match of content.matchAll(expression)) {
      const from = match.index
      const to = from + match[0].length
      while (nodes[pos].to <= from) pos++
      const start = nodes[pos]
      while (nodes[pos].to < to) pos++
      const end = nodes[pos]
      const range = new Range()
      range.setStart(start.text, from - start.from)
      range.setEnd(end.text, to - end.from)
      matches.push(range)
    }
    nodes = []
    content = ''
  }
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const parent = node.parentElement
    // Opening a chapter hides its preview. Target the full text inside instead.
    if (
      !parent ||
      !node.textContent ||
      parent.closest(
        '[hidden], [aria-hidden=true], .code-header, .shortcuts, .record-chapter > summary span:not(.assessment-summary)',
      )
    )
      continue
    const next = parent.closest('p,li,td,th,pre,h1,h2,h3,h4,h5,h6,summary,div,section,header')
    if (next !== block) {
      finish()
      block = next
    }
    const from = content.length
    content += node.textContent
    nodes.push({ text: node as Text, from, to: content.length })
  }
  finish()
  return matches
}

export function revealRange(range: Range) {
  const el = range.startContainer.parentElement
  if (!el) return
  for (
    let parent = el.closest('details');
    parent;
    parent = parent.parentElement?.closest('details') ?? null
  )
    parent.open = true
  el.scrollIntoView({ block: 'center', inline: 'nearest' })
  const root = el.closest('article')
  if (!root) return
  const rect = range.getBoundingClientRect()
  const frame = root.getBoundingClientRect()
  root.scrollTop += rect.top - frame.top - frame.height / 2
  const pre = el.closest('pre')
  if (pre) pre.scrollLeft += rect.left - pre.getBoundingClientRect().left - pre.clientWidth / 2
}
