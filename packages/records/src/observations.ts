import { targetUrl, type SyncData, type SyncResult } from '@kiroku/github-sync'
import { validEntry, type SnapshotEntry } from '#src/snapshot'

export type Visibility = NonNullable<SyncData['visibility']>
export interface Observation {
  entry: SnapshotEntry
  visibility: Visibility
  /** Exact snapshots retained for unchanged merge facts in each project. */
  retained?: [string, SnapshotEntry][]
}

export function observation(url: string, result: SyncResult): Observation | undefined {
  if (!result.ok || targetUrl(result.ref) !== url || result.data.url.toLowerCase() !== url) return
  const { state, checkedAt, visibility, isDraft, mergedAt, closedAt, mergeCommit } = result.data
  if (!visibility) return
  const entry: SnapshotEntry = { state, observedAt: checkedAt.toISOString() }
  if (state === 'merged') {
    entry.mergedAt = mergedAt?.toISOString()
    if (mergeCommit) entry.mergeCommit = mergeCommit
  } else if (state === 'closed') entry.closedAt = closedAt?.toISOString()
  else if (result.ref.kind === 'pull_request') entry.isDraft = isDraft
  if (validEntry(url, entry)) return { entry, visibility }
}

function time(value?: string) {
  return value ? Date.parse(value) : undefined
}

export function sameFacts(a: SnapshotEntry, b: SnapshotEntry) {
  return (
    a.state === b.state &&
    a.isDraft === b.isDraft &&
    a.mergeCommit === b.mergeCommit &&
    time(a.mergedAt) === time(b.mergedAt) &&
    time(a.closedAt) === time(b.closedAt)
  )
}

export function mergeConflict(sources: Observation[]) {
  const times = new Set(sources.map(({ entry }) => time(entry.mergedAt)))
  const commits = new Set(sources.map(({ entry }) => entry.mergeCommit).filter(Boolean))
  return {
    disputed: times.size > 1 || commits.size > 1,
    needsCommit: commits.size > 1,
    reusableSource(current: Observation) {
      if (current.entry.mergeCommit || commits.size !== 1) return
      if (!sources.every((s) => s.visibility === current.visibility)) return
      return sources.find(
        ({ entry }) => entry.mergeCommit && time(entry.mergedAt) === time(current.entry.mergedAt),
      )
    },
  }
}

// A partial response cannot erase a previously confirmed merge revision.
export function nextEntry(previous: SnapshotEntry | undefined, current: SnapshotEntry) {
  if (!previous) return current
  if (
    previous.state === 'merged' &&
    current.state === 'merged' &&
    previous.mergeCommit &&
    !current.mergeCommit
  ) {
    if (time(previous.mergedAt) === time(current.mergedAt)) return previous
    return { ...current, mergeCommit: previous.mergeCommit }
  }
  return sameFacts(previous, current) ? previous : current
}
