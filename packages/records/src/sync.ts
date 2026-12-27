import { SyncBaseChanged } from '#src/git-transaction'
import { targetResolver, targetUrl, type SyncResult } from '@kiroku/github-sync'
import { validProjectPath } from '#src/declaration'
import type { readCollection } from '#src/collection'
import { collectTargets } from '#src/targets'
import { readSnapshot, serializeSnapshot, type SnapshotEntry } from '#src/snapshot'
import {
  mergeConflict,
  nextEntry,
  sameFacts,
  observation,
  type Observation,
  type Visibility,
} from '#src/observations'

import { snapshotName } from '#src/snapshot-files'
export { renderOverviews, canReplaceOverview } from '#src/overviews'
export { readSnapshotFiles, stageSnapshots, type SnapshotTransaction } from '#src/snapshot-files'
export { runSync, type SyncCommit, type RoundOptions, type RoundResult } from '#src/sync-round'
export {
  journalWrites,
  reconcileWrite,
  type JournalEntry,
  type PendingWrite,
  type SyncStorage,
} from '#src/sync-storage'
export { acquireSyncLock } from '#src/sync-lock'
export { SyncBusyError } from '#src/git-transaction'
export { readSnapshot, validEntry, type SnapshotEntry } from '#src/snapshot'

type Collection = Pick<
  Awaited<ReturnType<typeof readCollection>>,
  'inventory' | 'report' | 'projects'
>

export interface SnapshotState extends Collection {
  /** Changes on any input, working copy, grant, account or destination change. */
  revision: string
  /** Stable only within this working copy, account, destination and authorization scope. */
  scope: string
  read: boolean
  firstSave: boolean
  destination: 'public' | 'private' | 'no-remote' | 'unknown'
  /** Project IDs with write permission. Omit blocked paths and pending edits. */
  writable: ReadonlySet<string>
  /** Explicit source repository grants (https://github.com/owner/name) for this scope. */
  privateSources: ReadonlySet<string>
  /** One entry per readable project. Null means verified absent. */
  files: ReadonlyMap<string, string | null>
  /** Local evidence for this scope only. Verify the exact saved observation. */
  verified(projectId: string, url: string, entry: Readonly<SnapshotEntry>): Visibility | undefined
}

export interface SnapshotChange {
  projectId: string
  path: string
  before: string | null
  after: string | null
  targets: string[]
}

export interface SnapshotStore {
  /** Include derived files in the first confirmation and its comparison key. */
  overviews?(revision: string, changes: readonly SnapshotChange[]): Promise<SnapshotChange[]>
  /** Load a fresh complete scan, safe project paths and current permissions together. */
  load(): Promise<SnapshotState>
  /** Atomically reject stale revisions, including revoked grants and concurrent edits.
   * Save only these files as a batch. Keep verification evidence and first-save
   * completion local to the working copy. An empty batch can only update local evidence. */
  save(
    revision: string,
    changes: SnapshotChange[],
    verified: ReadonlyMap<string, Observation>,
  ): Promise<boolean>
}

interface Problem {
  projectId?: string
  url?: string
  reason: string
}

export interface SnapshotPreview {
  changes: SnapshotChange[]
  problems: Problem[]
}

export interface SnapshotOptions {
  background?: boolean
  /** Keep verified results of a blocked save within the same authorized baseline. */
  retry?: {
    read(state: SnapshotState): ReadonlyMap<string, Observation>
    remember(state: SnapshotState, verified: ReadonlyMap<string, Observation>): void
  }
  /** Explicit one-shot requests for missing merge revisions on active PRs. */
  completeMerge?: ReadonlySet<string>
  /** Explicit repair only. The host must preserve the exact bytes outside Records or reject. */
  rebuild?: { projectId: string; backup(revision: string, projectId: string): Promise<void> }
  client: {
    fetch(targets: readonly string[], options: { signal?: AbortSignal }): Promise<SyncResult[]>
  }
  store: SnapshotStore
  confirm(preview: SnapshotPreview): Promise<boolean>
  signal?: AbortSignal
}

const resolve = targetResolver()
function permitted(state: SnapshotState, url: string, visibility: Visibility) {
  if (visibility === 'public') return true
  return (
    (visibility === 'private' || visibility === 'internal') &&
    (state.destination === 'private' || state.destination === 'no-remote') &&
    state.privateSources.has(url.split('/').slice(0, 5).join('/'))
  )
}

function projectsOf(
  state: SnapshotState,
  problems: Problem[],
  rebuild?: string,
  background = false,
) {
  const paths = new Map(state.projects.map((p) => [p.projectId, p.path]))
  return state.inventory.projects.flatMap((project) => {
    const { projectId, records } = project
    if (rebuild !== undefined && projectId !== rebuild) return []
    const path = paths.get(projectId)
    const before = state.files.get(projectId)
    if (before === undefined || !path || !validProjectPath(path)) {
      problems.push({ projectId, reason: 'unreadable' })
      return []
    }
    const file = readSnapshot(rebuild === undefined ? before : null)
    if (file.kind !== 'valid') {
      problems.push({ projectId, reason: file.kind })
      return []
    }
    const select = (includeArchives: boolean) =>
      collectTargets(
        { sourceId: state.inventory.sourceId, projects: [project] },
        resolve,
        includeArchives,
      )
    const all = select(true)
    const active = select(false)
    const uncertain =
      all.unresolved.length > 0 ||
      records.some((r) => r.diagnostics.length) ||
      state.report.diagnostics.some((d) => !d.projectId || d.projectId === projectId)
    if (rebuild !== undefined) {
      problems.push({ projectId, reason: 'history-may-be-lost' })
      const selected = new Set(
        active.targets
          .filter((t) => !background || t.waits.length > 0)
          .map((t) => targetUrl(t.ref)),
      )
      for (const { ref } of all.targets)
        if (!selected.has(targetUrl(ref)))
          problems.push({ projectId, url: targetUrl(ref), reason: 'archive-only' })
    }
    if (uncertain) problems.push({ projectId, reason: 'cleanup-paused' })
    return [
      {
        projectId,
        before,
        path: path + '/' + snapshotName,
        uncertain,
        entries: file.targets,
        active: new Set(
          active.targets
            .filter((t) => !background || t.waits.length > 0)
            .map((t) => targetUrl(t.ref)),
        ),
        retained: new Set(all.targets.map((t) => targetUrl(t.ref))),
      },
    ]
  })
}
type Project = ReturnType<typeof projectsOf>[number]

function mergeSources(state: SnapshotState, projects: Project[], url: string) {
  const sources: Observation[] = []
  for (const p of projects) {
    // A verified snapshot can supply a moved reference before this round removes it.
    const entry = p.entries.get(url)
    if (entry?.state !== 'merged') continue
    const visibility = state.verified(p.projectId, url, entry)
    if (visibility) sources.push({ entry, visibility })
  }
  return sources
}

async function plan(
  state: SnapshotState,
  options: SnapshotOptions,
  results: Map<string, SyncResult>,
) {
  const problems: Problem[] = []
  const projects = projectsOf(state, problems, options.rebuild?.projectId, options.background)
  const active = new Set(projects.flatMap((p) => [...p.active]))
  const updates = new Map<string, Observation>()
  const conflicts = new Map<string, ReturnType<typeof mergeConflict>>()
  const lookups: string[] = []
  const pending = options.retry?.read(state)
  for (const url of active) {
    const sources = mergeSources(state, projects, url)
    const conflict = mergeConflict(sources)
    if (conflict.disputed) conflicts.set(url, conflict)
    const source = sources.find((s) => s.entry.mergeCommit) ?? sources[0]
    const complete = source && !source.entry.mergeCommit && options.completeMerge?.has(url)
    if (
      source &&
      !complete &&
      !conflict.disputed &&
      sources.every((s) => s.visibility === source.visibility)
    ) {
      updates.set(url, source)
    } else if (!results.has(url) && !pending?.has(url)) lookups.push(url)
  }
  if (lookups.length) {
    const batch = await options.client.fetch(lookups, { signal: options.signal })
    if (batch.length !== lookups.length) throw new Error('Incomplete GitHub batch.')
    batch.forEach((result, i) => results.set(lookups[i], result))
  }
  const verified = new Map<string, Observation>()
  for (const url of active) {
    if (updates.has(url)) continue
    const result = results.get(url)
    const value = result ? observation(url, result) : pending?.get(url)
    const conflict = conflicts.get(url)
    if (
      !value ||
      (conflict &&
        (value.entry.state !== 'merged' || (conflict.needsCommit && !value.entry.mergeCommit)))
    ) {
      if (conflict) problems.push({ url, reason: 'merge-conflict' })
      if (result && !result.ok) problems.push({ url, reason: result.error.code })
      else if (!conflict) problems.push({ url, reason: 'unverified' })
      continue
    }
    verified.set(url, { entry: value.entry, visibility: value.visibility })
    updates.set(url, value)
  }
  const changes: SnapshotChange[] = []
  for (const p of projects) {
    const { projectId, entries, path, before } = p
    const targets: string[] = []
    if (!p.uncertain) {
      for (const url of entries.keys()) {
        // Removing a disputed source would let the next round reuse the remaining claim.
        if (conflicts.has(url) && !verified.has(url)) continue
        if (!p.retained.has(url)) {
          entries.delete(url)
          targets.push(url)
        }
      }
    }
    for (const url of p.retained) {
      const update = updates.get(url)
      if (!update) continue
      const previous = entries.get(url)
      if (
        !p.active.has(url) &&
        !(
          conflicts.has(url) &&
          previous?.state === 'merged' &&
          state.verified(projectId, url, previous)
        )
      )
        continue
      if (!permitted(state, url, update.visibility)) {
        problems.push({ projectId, url, reason: 'local-only' })
        continue
      }
      // Only a new reference can reuse a complete observation matching the rechecked date.
      // Corrections and local verification use the actual response.
      const source = previous ? undefined : conflicts.get(url)?.reusableSource(update)
      const next = nextEntry(previous, source?.entry ?? update.entry)
      const confirmed = verified.get(url)
      if (
        confirmed &&
        previous === next &&
        next.state === 'merged' &&
        sameFacts(next, confirmed.entry)
      ) {
        confirmed.retained ??= []
        confirmed.retained.push([projectId, next])
      }
      if (previous !== next) {
        entries.set(url, next)
        targets.push(url)
      }
    }
    // An explicit rebuild can recover a project with no remaining references.
    // A failed lookup or incomplete scan must never turn into an empty replacement.
    const emptyRepair = options.rebuild && !p.uncertain && !p.retained.size
    if (!targets.length && !emptyRepair) continue
    if (!state.writable.has(projectId)) {
      problems.push({ projectId, reason: 'write-blocked' })
      continue
    }
    changes.push({
      projectId,
      path,
      before,
      after: serializeSnapshot(entries),
      targets: targets.sort(),
    })
  }
  return { changes, problems, verified }
}

/** Run once per authorized collection. The store owns filesystem access and serialization. */
export async function syncSnapshots(options: SnapshotOptions) {
  const { store, signal } = options
  const initial = await store.load()
  const baseline = new Map(initial.files)
  const repair = options.rebuild
  if (repair) {
    const { projectId } = repair
    const original = initial.files.get(projectId)
    if (
      !initial.read ||
      !initial.writable.has(projectId) ||
      original === undefined ||
      original === null ||
      readSnapshot(original).kind !== 'damaged'
    )
      return {
        status: 'blocked',
        problems: [{ projectId, reason: 'rebuild-unavailable' }],
      } as const
    signal?.throwIfAborted()
    await repair.backup(initial.revision, projectId)
  }
  const results = new Map<string, SyncResult>()
  let confirmed: string | undefined
  let state = repair ? await store.load() : initial
  for (let attempt = 0; attempt < 4; attempt++) {
    signal?.throwIfAborted()
    if (
      (repair && state.revision !== initial.revision) ||
      !state.read ||
      state.scope !== initial.scope ||
      state.inventory.sourceId !== initial.inventory.sourceId
    )
      return { status: 'blocked', problems: [{ reason: 'access-changed' }] } as const
    // Do not replay earlier observations over another writer's snapshot.
    // Revision-only changes can still reuse the original lookup and confirmation.
    if (
      state.revision !== initial.revision &&
      [...state.files].some(([id, text]) => (baseline.get(id) ?? null) !== text)
    )
      return { status: 'stale', problems: [{ reason: 'snapshot-changed' }] } as const
    const { changes, problems, verified } = await plan(state, options, results)
    signal?.throwIfAborted()
    const fresh = await store.load()
    signal?.throwIfAborted()
    if (fresh.revision !== state.revision) {
      state = fresh
      continue
    }
    changes.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))
    if (changes.length && verified.size) options.retry?.remember(state, verified)
    const preview =
      changes.length && store.overviews
        ? [...changes, ...(await store.overviews(state.revision, changes))]
        : changes
    const key = JSON.stringify(
      preview.map(({ projectId, path, after, targets }) => [projectId, path, after, targets]),
    )
    if ((state.firstSave || repair) && changes.length && confirmed !== key) {
      if (!(await options.confirm(structuredClone({ changes: preview, problems }))))
        return { status: 'cancelled', problems } as const
      confirmed = key
    }
    const current = (state.firstSave || repair) && changes.length ? await store.load() : fresh
    signal?.throwIfAborted()
    if (current.revision !== state.revision) {
      state = current
      continue
    }
    if (!changes.length && !verified.size) return { status: 'unchanged', problems } as const
    try {
      if (!(await store.save(current.revision, changes, verified)))
        return { status: 'stale', problems } as const
    } catch (error) {
      if (!(error instanceof SyncBaseChanged)) throw error
      state = await store.load()
      continue
    }
    return { status: changes.length ? 'saved' : 'unchanged', problems, changes } as const
  }
  return { status: 'stale', problems: [{ reason: 'concurrent-edits' }] } as const
}

/** Call only for an explicit repository move from GitHub. No lookup or alias is created. */
export function repositoryMoveReport(inventory: Collection['inventory'], from: string, to: string) {
  function repository(value: string) {
    const ref = resolve(value + '/pull/1')
    if (!ref || targetUrl(ref) !== value.toLowerCase() + '/pull/1')
      throw new TypeError('Expected a GitHub repository URL.')
    return value.toLowerCase()
  }
  const source = repository(from)
  const destination = repository(to)
  const matches = new Set<string>()
  for (const target of collectTargets(inventory, resolve, true).targets) {
    if (!targetUrl(target.ref).startsWith(source + '/')) continue
    for (const origin of [...target.deliveries, ...target.waits]) matches.add(origin.recordRef)
  }
  const active: string[] = []
  const archived: string[] = []
  for (const { records } of inventory.projects) {
    for (const { recordRef, directory } of records) {
      if (matches.has(recordRef)) (directory === 'archive' ? archived : active).push(recordRef)
    }
  }
  return { source, destination, active, archived }
}

export {
  SyncScheduler,
  type RoundRequest,
  type ScheduledRound,
  type SchedulerHost,
} from '#src/scheduler'
export { planNextSync, defaultRetryDelays } from '#src/sync-retry'
