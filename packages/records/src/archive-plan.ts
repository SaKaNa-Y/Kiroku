import { createHash } from 'node:crypto'
import { posix } from 'node:path'
import type { Nodes } from 'mdast'
import remarkParse from 'remark-parse'
import { unified } from 'unified'
import { readCollection, type CollectionSource } from '#src/collection'
import { validProjectPath } from '#src/declaration'
import { archiveLink, archivedUses, archiveUses } from '#src/archive-evidence'
import { evaluateRecord, type EligibilityEvidence } from '#src/eligibility'
import type { RecordKind } from '#src/facts'
import { isDay } from '#src/fields'
import { canReplaceOverview, renderOverviews } from '#src/overviews'
import { readSnapshotFiles } from '#src/snapshot-files'

const triggers = ['status-commit', 'evidence-saved', 'owner-confirmation', 'hold-released'] as const
type Files = ReadonlyMap<string, string | null>

export interface ArchiveInput {
  sourceId: string
  revision: string
  /** Complete immutable committed tree of regular files. Supply exact UTF-8 text
   * for Markdown, manifest and snapshots. Null denotes an opaque attachment. */
  files: Files
  trigger: (typeof triggers)[number]
  /** Separate archive grant for this collection and working copy. */
  authorized: boolean
  on: string
  requests: readonly {
    uuid: string
    digest: string
    reason: string
    evidence: EligibilityEvidence
  }[]
}

interface Move {
  from: string
  to: string
  uuid: string
  kind: RecordKind
  outcome: 'resolved'
  reason: string
  on: string
}

export interface ArchivePlan {
  sourceId: string
  revision: string
  moves: Move[]
  /** Apply after directory moves. Null before means the file must be absent. */
  changes: { path: string; before: string | null; after: string }[]
}

function key(path: string) {
  return path.normalize('NFC').toLowerCase()
}

// Reuse the normal collection reader for both the baseline and the projected tree.
function tree(files: Files) {
  type Entry = Awaited<ReturnType<CollectionSource['listDirectory']>>[number]
  const directories = new Map<string, Entry[]>([['', []]])
  const paths = new Map<string, string>()
  for (const path of files.keys()) {
    if (!validProjectPath(path) || /[\p{Cc}]/u.test(path)) throw new Error('Unsafe archive path.')
    let parent = ''
    for (const name of path.split('/')) {
      const identity = parent ? parent + '/' + name : name
      const kind = identity === path ? 'file' : 'directory'
      const alias = key(identity)
      if (paths.has(alias)) {
        if (paths.get(alias) !== identity || !directories.has(identity) || kind === 'file')
          throw new Error('Archive path collision.')
      } else {
        paths.set(alias, identity)
        directories.get(parent)!.push({ name, identity, kind })
        if (kind === 'directory') directories.set(identity, [])
      }
      parent = identity
    }
  }
  const source: CollectionSource = {
    label: 'archive',
    async directoryChain(path) {
      if (!directories.has(path)) throw new Error('Missing project.')
      return path.split('/').map((_, i, parts) => parts.slice(0, i + 1).join('/'))
    },
    async listDirectory(path) {
      const entries = directories.get(path)
      if (!entries) throw new Error('Missing directory.')
      return entries
    },
    async readSourceFile(path) {
      const text = files.get(path)
      if (typeof text !== 'string') throw new Error('Missing text.')
      return {
        text,
        identity: path,
        size: Buffer.byteLength(text),
        digest: createHash('sha256').update(text).digest('hex'),
      }
    },
  }
  return { source, paths }
}

const parser = unified().use(remarkParse)
type Span = { start: number; end: number }
function destinations(text: string, spans?: Map<Nodes, Span>) {
  let path: Span | undefined
  const reader = spans
    ? parser().data('fromMarkdownExtensions', [
        {
          beforeEnter({ type, start, end }) {
            if (type !== 'resourceDestinationString' && type !== 'definitionDestinationString')
              return
            const owner = this.stack.at(-1)
            if (!owner || !('url' in owner) || spans.has(owner))
              throw new Error('Ambiguous archive link.')
            path = { start: start.offset, end: end.offset }
            spans.set(owner, path)
          },
          afterExit(token) {
            if (!path) return
            const { type, start } = token
            if (type === 'resourceDestinationString' || type === 'definitionDestinationString') {
              path = undefined
              return
            }
            // Preserve the original query and fragment, including encoded delimiters.
            let index = -1
            if (type === 'data') index = this.sliceSerialize(token).search(/[?#]/)
            if (type === 'characterEscape' || type === 'characterReference') {
              const fragment = this.stack.at(-1)
              const tail = fragment?.type === 'fragment' && fragment.children.at(-1)
              if (tail && tail.type === 'text' && /[?#]$/.test(tail.value)) index = 0
            }
            if (index >= 0) {
              path.end = start.offset + index
              path = undefined
            }
          },
        },
      ])
    : parser
  const urls: Extract<Nodes, { type: 'definition' | 'link' | 'image' }>[] = []
  function visit(node: Nodes) {
    if ('url' in node) urls.push(node)
    if ('children' in node) node.children.forEach(visit)
  }
  visit(reader.parse(text))
  return urls
}

function relocate(path: string, moves: Move[]) {
  const move = moves.find(({ from }) => path === from || path.startsWith(from + '/'))
  return move ? move.to + path.slice(move.from.length) : path
}

// Edit only destination spans. Reparse to reject ambiguous positions, escaping
// and nesting that would silently change Markdown structure or link targets.
function repair(
  text: string,
  path: string,
  moves: Move[],
  paths: Map<string, string>,
  removed: Set<string>,
) {
  const output = relocate(path, moves)
  const edits: { start: number; end: number; value: string }[] = []
  const offset = text.startsWith('\uFEFF') ? 1 : 0
  const spans = new Map<Nodes, Span>()
  const expected = destinations(text, spans).map((node) => {
    const { url } = node
    if (!url || /^(?:[a-z][a-z0-9+.-]*:|[/?#])/i.test(url)) return url
    const raw = url.split(/[?#]/, 1)[0]
    const decoded = decodeURIComponent(raw)
    if (/^\/|[\\\p{Cc}]/u.test(decoded)) throw new Error('Unsafe relative destination.')
    const resolve = (file: string) => posix.join(posix.dirname(file), decoded).replace(/\/$/, '')
    const target = resolve(path)
    const original = paths.get(key(target)) ?? target
    const next = relocate(original, moves)
    if (removed.has(original)) throw new Error('Link to a removed category.')
    if (output === path && next === original) return url
    if (original !== target || !paths.has(key(target))) throw new Error('Unresolved archive link.')
    if (resolve(output) === next) return url
    const relative = posix.relative('/' + posix.dirname(output), '/' + next) || '.'
    const value =
      relative
        .split('/')
        .map((part) => encodeURIComponent(part).replaceAll('(', '%28').replaceAll(')', '%29'))
        .join('/') + (raw.endsWith('/') ? '/' : '')
    const span = spans.get(node)
    if (!span) throw new Error('Ambiguous archive link.')
    edits.push({ start: span.start + offset, end: span.end + offset, value })
    return value + url.slice(raw.length)
  })
  if (!edits.length) return text
  for (const { start, end, value } of edits.sort((a, b) => b.start - a.start))
    text = text.slice(0, start) + value + text.slice(end)
  const actual = destinations(text)
  if (actual.length !== expected.length || actual.some(({ url }, i) => url !== expected[i]))
    throw new Error('Archive link validation failed.')
  return text
}

/** Plan one separate archive commit. The host must journal this plan, recheck
 * revision, grants, evidence and working tree (including untracked collisions),
 * stage without clobbering, and verify the committed tree before clearing the
 * journal. On recovery reconcile applied moves first. Never replay a stale plan. */
export async function planArchive(input: ArchiveInput): Promise<ArchivePlan> {
  const { sourceId, revision, files, requests, on } = input
  if (
    input.authorized !== true ||
    !triggers.includes(input.trigger) ||
    !requests.length ||
    !isDay(on) ||
    !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(revision)
  )
    throw new Error('Missing archive authority or invalid event.')
  const baseline = tree(files)
  const collection = await readCollection(baseline.source, { expectedSourceId: sourceId })
  if (collection.report.diagnostics.length)
    throw new Error('Resolve collection diagnostics before archiving.')
  const records = collection.inventory.projects.flatMap((p) => p.records)
  const moves: Move[] = []
  const saved = new Map<string, string>()
  const summaries = new Map<string, string>()
  for (const { uuid, digest, reason, evidence } of requests) {
    const record = records.find((r) => r.uuid === uuid)
    const assessment = record && evaluateRecord(record, evidence)
    if (!record || record.directory === 'archive' || !assessment?.eligible)
      throw new Error('Record is not eligible for archiving.')
    const file = collection.files.get(record.recordRef)!
    if (
      file.digest !== digest ||
      summaries.has(file.path) ||
      !reason.trim() ||
      reason !== reason.trim() ||
      /[\p{Cc}\u2028\u2029]/u.test(reason)
    )
      throw new Error('Stale or invalid archive request.')
    const from = posix.dirname(file.path)
    const to = posix.join(posix.dirname(posix.dirname(from)), 'archive', posix.basename(from))
    if (baseline.paths.has(key(to)) || moves.some((m) => key(m.to) === key(to)))
      throw new Error('Occupied archive destination.')
    const kind = (
      { findings: 'finding', improvements: 'improvement', explorations: 'exploration' } as const
    )[record.directory]
    moves.push({ uuid, from, to, kind, outcome: 'resolved', reason, on })
    const text = files.get(file.path)!
    const at = record.assessment!.at.end
    const line = '- **Archive** `' + kind + '` `resolved` `on=' + on + '` ' + reason
    const eol = text.includes('\r\n') ? '\r\n' : '\n'
    const uses = archiveUses(record, assessment.cases, evidence)
    const json = uses && JSON.stringify(uses, null, 2)
    if (json) saved.set(uuid, json)
    const appendix = json
      ? ['', '', '## Archive evidence', '', '```json', json, '```', '']
          .join('\n')
          .replaceAll('\n', eol)
      : ''
    summaries.set(
      file.path,
      text.slice(0, at) + eol + line + (json ? ' ' + archiveLink : '') + text.slice(at) + appendix,
    )
  }
  // A committed tree loses the category directory when its last item moves.
  const removed = new Set(moves.map((m) => posix.dirname(m.from)))
  for (const path of files.keys()) {
    if (relocate(path, moves) === path) {
      for (const dir of removed) if (path.startsWith(dir + '/')) removed.delete(dir)
    }
  }
  const projected = new Map<string, string | null>()
  const changes: ArchivePlan['changes'] = []
  const views = new Set(['README.md', ...collection.projects.map((p) => p.path + '/README.md')])
  for (const [path, before] of files) {
    const output = relocate(path, moves)
    let after = before
    if (views.has(path)) {
      if (before === null || !canReplaceOverview(path, before))
        throw new Error('Unsafe overview replacement.')
    } else if (/\.(?:md|markdown)$/i.test(path)) {
      if (before === null) throw new Error('Missing Markdown input.')
      after = repair(summaries.get(path) ?? before, path, moves, baseline.paths, removed)
      if (before !== after) changes.push({ path: output, before, after })
    }
    projected.set(output, after)
  }
  const { source } = tree(projected)
  const reopened = await readCollection(source, { expectedSourceId: sourceId })
  const archived = reopened.inventory.projects.flatMap((p) => p.records)
  for (const move of moves) {
    const record = archived.find((r) => r.uuid === move.uuid)
    const archive = record?.archive
    const evidence = saved.get(move.uuid)
    if (
      !record ||
      reopened.files.get(record.recordRef)?.path !== move.to + '/record.md' ||
      archive?.kind !== move.kind ||
      archive.on !== on ||
      archive.outcome !== move.outcome ||
      archive.description !== move.reason + (evidence ? ' Archive evidence' : '') ||
      (evidence &&
        (record.archiveEvidence?.replaceAll('\r\n', '\n') !== evidence || !archivedUses(record)))
    )
      throw new Error('Archive metadata validation failed.')
  }
  const snapshots = await readSnapshotFiles(source, reopened.projects)
  for (const project of reopened.projects) {
    const about = project.path + '/ABOUT.md'
    const found = baseline.paths.get(key(about))
    if (found && (found !== about || !files.has(about)))
      throw new Error('Invalid project introduction.')
  }
  const introductions = new Set(
    reopened.projects.filter((p) => files.has(p.path + '/ABOUT.md')).map((p) => p.projectId),
  )
  for (const [path, after] of renderOverviews(reopened, snapshots, introductions)) {
    const before = files.get(path) ?? null
    if (after !== before) changes.push({ path, before, after })
    projected.set(path, after)
  }
  tree(projected)
  return { sourceId, revision, moves, changes }
}
