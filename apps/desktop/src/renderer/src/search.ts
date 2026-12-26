import type { Nodes } from 'mdast'
import { toString } from 'mdast-util-to-string'
import remarkGfm from 'remark-gfm'
import remarkParse from 'remark-parse'
import { unified } from 'unified'
import type { RecordSummary } from '../../shared/bridge'

type Searchable = RecordSummary & { searchText?: string }
export interface BlockLocation {
  line: number
  cellOffset?: number
}
export interface PassageLocation extends BlockLocation {
  term: string
}
export interface Excerpt extends PassageLocation {
  label: string
  text: string
}
interface Passage extends BlockLocation {
  label: string
  text: string
  summary: boolean
  lower: string
}

const parser = unified().use(remarkParse).use(remarkGfm)
const indexed = new WeakMap<Searchable, Passage[]>()

// Keep the same Markdown block boundaries as the original text in the reader.
// Link labels are searchable, but link targets, definitions and attachments are not.
function passages(record: Searchable) {
  const cached = indexed.get(record)
  if (cached) return cached
  let heading = ''
  let day = ''
  let summary = false
  const blocks: Passage[] = []
  function visit(node: Nodes) {
    if (node.type === 'heading' && node.depth === 1 && !blocks.length && !heading) {
      heading = toString(node)
      if (heading === record.title) return
    }
    if (
      node.type === 'heading' ||
      node.type === 'paragraph' ||
      node.type === 'code' ||
      node.type === 'tableCell'
    ) {
      const text = toString(node, { includeHtml: false }).trim()
      if (!text) return
      if (node.type === 'heading') {
        heading = text
        if (node.depth <= 2) {
          day = text.match(/^\d{4}-\d\d-\d\d/)?.[0] ?? ''
          summary = text === 'Current summary'
        }
      }
      const first = node.type === 'paragraph' && node.children[0]
      const field = first && first.type === 'strong' && toString(first)
      const section = field || heading
      const label = day && !section.startsWith(day) ? day + ' · ' + section : section
      blocks.push({
        label,
        text,
        line: node.position!.start.line,
        cellOffset: node.type === 'tableCell' ? node.position!.start.offset : undefined,
        summary,
        lower: text.toLowerCase(),
      })
    } else if ('children' in node) node.children.forEach(visit)
  }
  visit(parser.parse(record.searchText ?? ''))
  indexed.set(record, blocks)
  return blocks
}

export function searchTerms(query: string) {
  return Array.from(query.toLowerCase().matchAll(/"([^"]*)"?|[^\s"]+/g), (m) =>
    (m[1] ?? m[0]).trim(),
  ).filter(Boolean)
}

function snippet(passage: Passage, terms: string[]): Excerpt {
  const { text, label, line, cellOffset, lower } = passage
  const term = terms.find((term) => lower.includes(term)) ?? ''
  const at = lower.indexOf(term)
  const start = Math.max(0, at - 44)
  const end = Math.min(text.length, start + 145)
  return {
    label,
    line,
    cellOffset,
    term,
    text: (start ? '…' : '') + text.slice(start, end) + (end < text.length ? '…' : ''),
  }
}

function cover(matches: Passage[], missing: string[], terms: string[]) {
  const remaining = [...matches]
  const result: Excerpt[] = []
  for (let i = 0; i < 2 && missing.length && remaining.length; i++) {
    let count = 0
    let best = -1
    let excerpt: Excerpt | undefined
    for (const [index, block] of remaining.entries()) {
      const candidate = snippet(block, missing)
      const visible = candidate.text.toLowerCase()
      const score = missing.filter((term) => visible.includes(term)).length
      if (score > count) {
        excerpt = candidate
        best = index
        count = score
      }
      if (count === missing.length) break
    }
    if (!excerpt) break
    remaining.splice(best, 1)
    result.push(excerpt)
    const visible = excerpt.text.toLowerCase()
    missing = missing.filter((term) => !visible.includes(term))
  }
  return result.concat(remaining.map((block) => snippet(block, terms)))
}

// The incoming order is the reader's current sort, also the tie breaker.
export function searchRecords(records: Searchable[], query: string) {
  const tokens = searchTerms(query)
  const phrase = tokens.join(' ')
  const terms = Array.from(new Set(tokens))
  const hits: { record: RecordSummary; excerpts: Excerpt[]; rank: number }[] = []
  for (const record of records) {
    if (!terms.length) {
      hits.push({ record, excerpts: [], rank: 0 })
      continue
    }
    const title = record.title?.toLowerCase() ?? ''
    const exactNumber =
      /^\d+$/.test(phrase) &&
      record.number.replace(/^0+(?=\d)/, '') === phrase.replace(/^0+(?=\d)/, '')
    const missing = terms.filter((term) => !title.includes(term) && !record.number.includes(term))
    const matches = passages(record).filter((block) =>
      terms.some((term) => block.lower.includes(term)),
    )
    if (
      !exactNumber &&
      !missing.every((term) => matches.some((block) => block.lower.includes(term)))
    )
      continue
    const full = matches.filter((block) => block.lower.includes(phrase))
    let rank: number
    if (exactNumber) rank = 0
    else if (title === phrase) rank = 1
    else if (title.includes(phrase)) rank = 2
    else if (full.length) rank = full.some((block) => block.summary) ? 3 : 4
    else if (terms.some((term) => title.includes(term))) rank = 5
    else rank = matches.some((block) => block.summary) ? 6 : 7
    hits.push({ record, excerpts: cover(matches, missing, terms), rank })
  }
  return hits.sort((a, b) => a.rank - b.rank).map(({ record, excerpts }) => ({ record, excerpts }))
}
