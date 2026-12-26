import type {
  EvidenceCitation,
  EvidenceError,
  EvidencePreview,
  EvidenceTarget,
  HeadingLocation,
  Result,
} from '../shared/bridge'
import type { Citation } from '@kiroku/records'
import type { SourceRoot } from './source'
import { randomUUID } from 'node:crypto'
import { posix } from 'node:path'
import { inspectImage } from './image'
import { validProjectPath } from '@kiroku/records'
import { readBoundedFile } from './source'

export function destination(owner: string, url: string) {
  const hash = url.indexOf('#')
  const raw = hash === -1 ? url : url.slice(0, hash)
  if (!raw || raw.startsWith('/') || raw.includes('?') || /^[a-z][a-z0-9+.-]*:/i.test(raw)) return
  try {
    const segments = raw.split('/')
    const parts = segments.map((part) => decodeURIComponent(part))
    if (
      parts.some(
        (part, index) =>
          !part ||
          /[\\/#?:\p{Cc}]/u.test(part) ||
          ((part === '.' || part === '..') && part !== segments[index]),
      )
    )
      return
    const path = posix.join(posix.dirname(owner), parts.join('/'))
    if (!validProjectPath(path) || parts.at(-1) === '.' || parts.at(-1) === '..') return
    return {
      path,
      localPath: path.startsWith(posix.dirname(owner) + '/')
        ? posix.relative(posix.dirname(owner), path)
        : undefined,
      name: posix.basename(path),
      fragment: hash === -1 ? undefined : decodeURIComponent(url.slice(hash + 1)),
    }
  } catch {
    return
  }
}

export function evidenceDirectory(owner: string, links: Citation[]): EvidenceCitation[] {
  const files = new Map<string, string>()
  return links.flatMap(({ at, label, url }) => {
    const target = destination(owner, url)
    if (!target) return []
    const fileId = files.get(target.path) ?? randomUUID()
    files.set(target.path, fileId)
    const { start, end, line } = at
    return [{ ...target, citationId: randomUUID(), fileId, label, start, end, line }]
  })
}

export function selectCitation(citations: EvidenceCitation[], target: EvidenceTarget) {
  if (target.kind === 'citation')
    return citations.find((item) => item.citationId === target.citationId)
  return citations.find(
    (item) =>
      item.fileId === target.fileId &&
      (target.atCitationId === undefined || target.atCitationId === item.citationId),
  )
}

export type Locate = (text: string, fragment: string) => Promise<HeadingLocation | undefined>

function dense(text: string) {
  let separators = 0
  for (const line of text.split('\n')) {
    const count = line.split('|').length - 1
    if (count > 1) separators += count
    if (separators > 4096) return true
  }
  return false
}

function decode(bytes: Buffer, range?: 'head' | 'tail') {
  // Only the cut edges can contain partial code points. Streaming mode leaves
  // an incomplete final sequence pending while still rejecting malformed UTF-8.
  let start = 0
  if (range === 'tail') while (start < 3 && (bytes[start] & 0xc0) === 0x80) start++
  const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: range === 'tail' })
  const text = decoder.decode(bytes.subarray(start), { stream: range === 'head' })
  if (text.includes('\0')) throw new Error('Binary content')
  return text
}

const unsupported =
  /\.(?:pdf|gif|apng|avif|heic|ico|tiff?|bmp|zip|tar|gz|tgz|xz|bz2|7z|rar|zst|mp[34]|m4[av]|mov|webm|mkv|avi|wav|ogg|flac|dmg|pkg|exe|wasm|bin)$/i

export async function previewEvidence(
  root: SourceRoot,
  citation: EvidenceCitation,
  target: EvidenceTarget,
  locate: Locate,
): Promise<Result<EvidencePreview, EvidenceError>> {
  const { path, name, fileId, fragment } = citation
  const image = /\.(?:png|jpe?g|webp)$/i.test(name)
  const details = unsupported.test(name)
  const file = await readBoundedFile(
    root,
    path,
    image ? 8 * 1024 * 1024 : details ? 0 : 256 * 1024,
    image || details ? 'details' : 'excerpt',
  )
  if (!file) return { status: 'error', error: { code: 'STALE_VIEW' } }
  const meta = { name, fileId, size: file.size }
  if (details) return { status: 'ok', data: { ...meta, kind: 'details', reason: 'unsupported' } }
  if (image && file.bytes)
    return { status: 'ok', data: { ...meta, ...inspectImage(name, file.bytes) } }
  let text: string
  try {
    if (file.excerpt) {
      const head = decode(file.excerpt.head, 'head')
      const tail = decode(file.excerpt.tail, 'tail')
      return { status: 'ok', data: { ...meta, kind: 'excerpt', head, tail } }
    }
    if (!file.bytes)
      return { status: 'ok', data: { ...meta, kind: 'details', reason: 'too-large' } }
    text = decode(file.bytes)
  } catch {
    return { status: 'ok', data: { ...meta, kind: 'details', reason: 'invalid-encoding' } }
  }
  if (!/\.(md|markdown)$/i.test(name) || file.size > 64 * 1024 || dense(text))
    return { status: 'ok', data: { ...meta, kind: 'source', text } }
  if (fragment && (target.kind === 'citation' || target.atCitationId)) {
    const heading = await locate(text, fragment)
    if (!heading && target.kind === 'citation')
      return { status: 'error', error: { code: 'PASSAGE_NOT_FOUND' } }
    return { status: 'ok', data: { ...meta, kind: 'markdown', text, heading } }
  }
  return { status: 'ok', data: { ...meta, kind: 'markdown', text } }
}
