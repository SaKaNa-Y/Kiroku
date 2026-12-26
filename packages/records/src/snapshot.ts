import { targetResolver, type TargetRef } from '@kiroku/github-sync'
import { visit } from 'jsonc-parser'

export type SnapshotEntry = {
  state: 'open' | 'closed' | 'merged'
  observedAt: string
  isDraft?: boolean
  closedAt?: string
  mergedAt?: string
  mergeCommit?: string
}

type Snapshot =
  | { kind: 'valid'; targets: Map<string, SnapshotEntry> }
  | { kind: 'damaged' | 'unsupported' }

const resolve = targetResolver()

export function targetUrl({ instance, repo, kind, number }: TargetRef): string {
  const path = kind === 'issue' ? 'issues' : 'pull'
  return `https://${instance}/${repo.owner}/${repo.name}/${path}/${number}`.toLowerCase()
}

function object(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function timestamp(value: unknown) {
  if (typeof value !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?Z$/.test(value))
    return false
  const date = new Date(value)
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 19) === value.slice(0, 19)
}

export function validEntry(url: string, value: unknown): value is SnapshotEntry {
  const ref = resolve(url)
  if (!ref || targetUrl(ref) !== url || !object(value) || !timestamp(value.observedAt)) return false
  const pull = ref.kind === 'pull_request'
  const fields = Object.keys(value).filter((key) => key !== 'state' && key !== 'observedAt')
  switch (value.state) {
    case 'open':
      return pull ? fields.length === 1 && typeof value.isDraft === 'boolean' : fields.length === 0
    case 'closed':
      return fields.length === 1 && timestamp(value.closedAt)
    case 'merged':
      return (
        pull &&
        timestamp(value.mergedAt) &&
        fields.every((key) => key === 'mergedAt' || key === 'mergeCommit') &&
        (!Object.hasOwn(value, 'mergeCommit') ||
          (typeof value.mergeCommit === 'string' && /^[a-f0-9]{40}$/.test(value.mergeCommit)))
      )
    default:
      return false
  }
}

// Strict JSON alone loses duplicate keys and can round fractional versions to 1.
function parseSnapshot(text: string): unknown {
  const data: unknown = JSON.parse(text)
  const objects: Set<string>[] = []
  let valid = true
  visit(text, {
    onObjectBegin() {
      objects.push(new Set())
    },
    onObjectProperty(name) {
      const keys = objects.at(-1)!
      if (keys.has(name)) valid = false
      keys.add(name)
    },
    onObjectEnd() {
      objects.pop()
    },
    onLiteralValue(value, offset, length, _line, _column, location) {
      if (typeof value !== 'number') return
      const path = location()
      if (
        path.length === 1 &&
        path[0] === 'schemaVersion' &&
        !/^\d+$/.test(text.slice(offset, offset + length))
      )
        valid = false
    },
  })
  return valid ? data : null
}

export function readSnapshot(text: string | null): Snapshot {
  const targets = new Map<string, SnapshotEntry>()
  if (text === null) return { kind: 'valid', targets }
  let data: unknown
  try {
    data = parseSnapshot(text)
  } catch {
    return { kind: 'damaged' }
  }
  if (
    !object(data) ||
    typeof data.schemaVersion !== 'number' ||
    !Number.isSafeInteger(data.schemaVersion) ||
    data.schemaVersion < 1
  )
    return { kind: 'damaged' }
  if (data.schemaVersion > 1) return { kind: 'unsupported' }
  if (Object.keys(data).length !== 2 || !object(data.targets)) return { kind: 'damaged' }
  for (const [url, value] of Object.entries(data.targets)) {
    if (!validEntry(url, value)) return { kind: 'damaged' }
    targets.set(url, value)
  }
  return { kind: 'valid', targets }
}

export function serializeSnapshot(targets: ReadonlyMap<string, SnapshotEntry>): string | null {
  if (!targets.size) return null
  const sorted: Record<string, SnapshotEntry> = {}
  for (const url of [...targets.keys()].sort()) {
    const entry = targets.get(url)
    if (!validEntry(url, entry)) throw new TypeError('Invalid GitHub snapshot entry.')
    const { state, observedAt, isDraft, closedAt, mergedAt, mergeCommit } = entry
    sorted[url] = { state, observedAt, isDraft, closedAt, mergedAt, mergeCommit }
  }
  return JSON.stringify({ schemaVersion: 1, targets: sorted }, null, 2) + '\n'
}
