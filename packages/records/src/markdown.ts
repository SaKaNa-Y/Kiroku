import type { Heading, ListItem, Nodes, Paragraph } from 'mdast'
import { definitions } from 'mdast-util-definitions'
import { toString } from 'mdast-util-to-string'
import remarkParse from 'remark-parse'
import { unified } from 'unified'
import type { Citation, Field, Location } from '#src/facts'

const markdown = unified().use(remarkParse)

export interface Item {
  hasProse: boolean
  label?: string
  field: Field
  children: Item[]
  paragraphs: Item[]
}

type Block =
  | { type: 'heading'; depth: number; text: string; field: Field }
  | ({ type: 'item' | 'paragraph' } & Item)

function labelOf(node: Paragraph) {
  const first = node.children[0]
  if (first?.type !== 'strong' || first.children.length !== 1) return
  const label = first.children[0]
  if (label.type === 'text') return label.value
}

function hasProse(node: Nodes): boolean {
  if (node.type === 'link' || node.type === 'linkReference') return false
  if (node.type === 'text') {
    // The renderer also turns bare URLs into links.
    const prose = node.value.replace(/\b(?:https?:\/\/|www\.)\S+/gi, '')
    return /[\p{L}\p{N}]/u.test(prose)
  }
  return 'children' in node && node.children.some(hasProse)
}

function content(node: Paragraph | Heading, skip: number) {
  const values: string[] = []
  for (; skip < node.children.length; skip++) {
    const part = node.children[skip]
    if (part.type === 'text' && !part.value.trim()) continue
    if (part.type !== 'inlineCode') break
    values.push(part.value)
  }
  return { values, description: toString(node.children.slice(skip), { includeHtml: false }).trim() }
}

// A short reference can repeat a long definition many times. Bound expanded
// preview work before the parser worker sends any links across the bridge.
export function displayLinks(text: string, preview: boolean) {
  const { links } = readMarkdown(text, !preview)
  const limit = preview ? 256 * 1024 : Math.max(256 * 1024, text.length * 4)
  const remaining = { image: limit, link: limit }
  const actions: Citation[] = []
  for (const {
    url,
    label,
    at: { line, start, end },
  } of links) {
    // A heading may be shared by thousands of references. Only send offsets.
    const kind = text[start] === '!' ? 'image' : 'link'
    if (kind === 'image' && /^https?:/i.test(url)) continue
    const cost = url.length + label.length + 64
    if (cost > remaining[kind]) {
      if (preview) return null
      continue
    }
    remaining[kind] -= cost
    actions.push({ url, label, at: { line, start, end } })
  }
  return actions
}

export function readMarkdown(text: string, includeImages = false) {
  const root = markdown.parse(text)
  const definition = definitions(root)
  // remark skips an initial byte order mark when it assigns source offsets.
  const offset = text.startsWith('\uFEFF') ? 1 : 0
  const blocks: Block[] = []
  const links: Citation[] = []
  const byParagraph = new Map<Paragraph | Heading, Citation[]>()
  let section: string | undefined

  function at(node: Nodes): Location {
    const { start, end } = node.position!
    return { line: start.line, start: start.offset! + offset, end: end.offset! + offset, section }
  }

  function collect(node: Nodes, owner?: Paragraph | Heading) {
    if (node.type === 'paragraph' || node.type === 'heading') owner = node
    if (includeImages && (node.type === 'image' || node.type === 'imageReference')) {
      const url = node.type === 'image' ? node.url : definition(node.identifier)?.url
      if (url !== undefined) links.push({ at: at(node), url, label: node.alt || '' })
    } else if (node.type === 'link' || node.type === 'linkReference') {
      const url = node.type === 'link' ? node.url : definition(node.identifier)?.url
      if (url === undefined) return
      const citation = { at: at(node), url, label: toString(node) }
      links.push(citation)
      if (owner) {
        const citations = byParagraph.get(owner) ?? []
        citations.push(citation)
        byParagraph.set(owner, citations)
      }
    } else if ('children' in node) {
      for (const child of node.children) collect(child, owner)
    }
  }

  function item(paragraph: Paragraph, listItem?: ListItem): Item {
    const label = labelOf(paragraph)
    const range = at(listItem ?? paragraph)
    if (label !== 'Options') range.end = at(paragraph).end
    const field = {
      at: range,
      ...content(paragraph, label ? 1 : 0),
      links: byParagraph.get(paragraph) ?? [],
    }
    const children: Item[] = []
    const paragraphs: Item[] = []
    for (const child of listItem?.children ?? []) {
      if (child.type === 'paragraph' && child !== paragraph && labelOf(child)) {
        paragraphs.push(item(child))
      } else if (child.type === 'list') {
        for (const entry of child.children) {
          const first = entry.children[0]
          if (first?.type === 'paragraph') children.push(item(first, entry))
        }
      }
    }
    return {
      label,
      field,
      children,
      paragraphs,
      hasProse:
        (label === 'Change' || label === 'Reason') && paragraph.children.slice(1).some(hasProse),
    }
  }

  for (const node of root.children) {
    if (node.type === 'heading' && node.depth <= 2) section = toString(node)
    collect(node)
    if (node.type === 'heading') {
      const field = { at: at(node), ...content(node, 0), links: byParagraph.get(node) ?? [] }
      blocks.push({ type: 'heading', depth: node.depth, text: toString(node), field })
    } else if (node.type === 'list') {
      for (const entry of node.children) {
        const first = entry.children[0]
        if (first?.type === 'paragraph') blocks.push({ type: 'item', ...item(first, entry) })
      }
    } else if (node.type === 'paragraph' && labelOf(node)) {
      blocks.push({ type: 'paragraph', ...item(node) })
    }
  }
  // A missing, empty or ambiguous section cannot support a comparison.
  function sections() {
    const unique = new Map<string, number | null>()
    for (const [index, heading] of root.children.entries()) {
      if (heading.type !== 'heading') continue
      const slug = toString(heading)
        .toLowerCase()
        .replace(/[^\p{L}\p{M}\p{N}_ -]/gu, '')
        .replaceAll(' ', '-')
      unique.set(slug, heading.depth === 2 && !unique.has(slug) ? index : null)
    }
    const evidence: string[] = []
    const metadata = new Set([
      'current-summary',
      'archive-evidence',
      'reuse-evidence',
      'revision-comparison',
    ])
    for (const [slug, index] of unique) {
      if (index == null || metadata.has(slug)) continue
      const block = root.children[index + 1]
      if (
        block &&
        (block.type === 'paragraph' || block.type === 'list' || block.type === 'code') &&
        toString(block, { includeHtml: false }).trim()
      )
        evidence.push(slug)
    }
    function data(title: string) {
      const index = unique.get(title.toLowerCase().replaceAll(' ', '-'))
      if (index == null || toString(root.children[index]) !== title) return
      const block = root.children[index + 1]
      if (block?.type === 'code' && block.lang === 'json') return block.value
    }
    return { evidence, data }
  }
  return { blocks, links, sections }
}
