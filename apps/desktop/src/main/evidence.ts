import type {
  EvidenceCitation,
  EvidenceError,
  EvidencePreview,
  EvidenceTarget,
  HeadingLocation,
  Result,
} from '../shared/bridge'
import type { Citation } from '../shared/records/facts'
import type { SourceRoot } from './source'
import { randomUUID } from 'node:crypto'
import { posix } from 'node:path'
import { readBoundedFile, validProjectPath } from './source'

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
    if (!validProjectPath(path) || !/\.(md|markdown)$/i.test(path)) return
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

export async function previewEvidence(
  root: SourceRoot,
  citation: EvidenceCitation,
  target: EvidenceTarget,
  locate: Locate,
): Promise<Result<EvidencePreview, EvidenceError>> {
  const { path, name, fileId, fragment } = citation
  const file = await readBoundedFile(root, path, 256 * 1024)
  if (!file) return { status: 'error', error: { code: 'STALE_VIEW' } }
  const meta = { name, fileId, size: file.size }
  if (!file.bytes) return { status: 'ok', data: { ...meta, kind: 'details', reason: 'too-large' } }
  let text: string
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(file.bytes)
  } catch {
    return { status: 'ok', data: { ...meta, kind: 'details', reason: 'invalid-encoding' } }
  }
  if (text.includes('\0'))
    return { status: 'ok', data: { ...meta, kind: 'details', reason: 'invalid-encoding' } }
  if (file.size > 64 * 1024 || dense(text))
    return { status: 'ok', data: { ...meta, kind: 'source', text } }
  if (fragment && (target.kind === 'citation' || target.atCitationId)) {
    const heading = await locate(text, fragment)
    if (!heading && target.kind === 'citation')
      return { status: 'error', error: { code: 'PASSAGE_NOT_FOUND' } }
    return { status: 'ok', data: { ...meta, kind: 'markdown', text, heading } }
  }
  return { status: 'ok', data: { ...meta, kind: 'markdown', text } }
}
