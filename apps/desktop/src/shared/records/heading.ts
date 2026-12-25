import type { HeadingLocation } from '../bridge'
import { toString } from 'mdast-util-to-string'
import remarkGfm from 'remark-gfm'
import remarkParse from 'remark-parse'
import { unified } from 'unified'

const markdown = unified().use(remarkParse).use(remarkGfm)

// Match top-level Markdown headings in document order, including duplicate
// suffixes. Return the source location so display never needs an HTML id.
export function findHeading(text: string, fragment: string): HeadingLocation | undefined {
  const used = new Map<string, number>()
  for (const node of markdown.parse(text).children) {
    if (node.type !== 'heading') continue
    const title = toString(node, { includeHtml: false, includeImageAlt: false })
    const base = title
      .toLowerCase()
      .replace(/[^\p{L}\p{M}\p{N}_ -]/gu, '')
      .replaceAll(' ', '-')
    let slug = base
    let count = used.get(base) ?? 0
    while (used.has(slug)) slug = base + '-' + ++count
    used.set(base, count)
    used.set(slug, 0)
    if (slug === fragment) {
      const { start, end } = node.position!
      return { title, start: start.offset!, end: end.offset!, line: start.line }
    }
  }
}
