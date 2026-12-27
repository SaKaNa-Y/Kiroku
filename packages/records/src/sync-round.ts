import { planNextSync } from '#src/sync-retry'
import { createHash } from 'node:crypto'
import { gitSnapshotStore, type GitHost } from '#src/git-store'
import { SyncBusyError } from '#src/git-transaction'
import type { Observation } from '#src/observations'
import { syncSnapshots, type SnapshotOptions, type SnapshotState } from '#src/sync'

export interface SyncCommit {
  type: 'status' | 'archive'
  sha: string
}
interface RetryCache {
  baseline: string
  results: Record<string, Observation>
}
export interface RoundOptions extends Omit<SnapshotOptions, 'store' | 'retry'> {
  attempts?: number
  retryDelays?: readonly number[]
  host: GitHost
  cache?: { read(): RetryCache | undefined; write(cache: RetryCache | undefined): void }
  /** Hosts with a separate filesystem boundary can supply their store here. */
  store?: typeof gitSnapshotStore
  archive?: (signal?: AbortSignal) => Promise<string | undefined>
  verified?(commit: SyncCommit): void
}

function baseline(state: SnapshotState, sourceId: string) {
  const hash = createHash('sha256').update(JSON.stringify([state.scope, sourceId]))
  for (const item of state.files) hash.update(JSON.stringify(item))
  return hash.digest('hex')
}

export type RoundResult = Awaited<ReturnType<typeof runSync>>

/** Run one authorized round without a timer. The host owns grants and journals each write. */
export async function runSync(options: RoundOptions) {
  const { host, cache, archive, store = gitSnapshotStore } = options
  const signal =
    host.caller && options.signal
      ? AbortSignal.any([host.caller, options.signal])
      : (host.caller ?? options.signal)
  let retryAt: number | undefined
  // A busy writer or a changed snapshot can hide errors from the preceding reads.
  const readFailures = new Set<string>()
  const withReadFailures = (problems: readonly { reason: string }[]) => [
    ...problems,
    ...Array.from(readFailures, (reason) => ({ reason })),
  ]
  const guidance = (problems: readonly { reason: string }[]) =>
    planNextSync(problems, {
      attempts: options.attempts ?? 0,
      manual: true,
      retryAt,
      retryDelays: options.retryDelays,
    }).retry
  const commits: SyncCommit[] = []
  const record = (type: SyncCommit['type'], sha: string) => {
    const commit = { type, sha }
    commits.push(commit)
    options.verified?.(commit)
  }
  const cancelled = () => ({ status: 'cancelled', scope: 'sync', commits, problems: [] }) as const
  try {
    signal?.throwIfAborted()
    if ((await host.recover?.(signal)) === 'blocked')
      return { status: 'blocked', commits, problems: [{ reason: 'conflict' }] } as const
    signal?.throwIfAborted()
    const result = await syncSnapshots({
      ...options,
      signal,
      client: {
        async fetch(targets, request) {
          const results = await options.client.fetch(targets, request)
          for (const item of results) {
            if (item.ok) continue
            readFailures.add(item.error.code)
            if (item.error.retryAt) retryAt = Math.max(retryAt ?? 0, item.error.retryAt.getTime())
          }
          return results
        },
      },
      store: store({
        root: host.root,
        sourceId: host.sourceId,
        waitMs: host.waitMs,
        caller: signal,
        signal: host.signal,
        access: () => host.access(),
        check: (...args) => host.check(...args),
        beforeWrite: host.beforeWrite?.bind(host),
        apply: (...args) => host.apply(...args),
        async complete(changes, verified, sha) {
          if (sha) record('status', sha)
          await host.complete(changes, verified, sha)
        },
      }),
      retry: cache && {
        read(state) {
          const saved = cache.read()
          return new Map(
            saved && saved.baseline === baseline(state, host.sourceId)
              ? Object.entries(saved.results)
              : [],
          )
        },
        remember(state, verified) {
          cache.write({
            baseline: baseline(state, host.sourceId),
            results: Object.fromEntries(verified),
          })
        },
      },
    })
    if (result.status === 'stale')
      return { ...result, commits, retry: guidance(withReadFailures(result.problems)), retryAt }
    if (result.status === 'blocked')
      return { ...result, commits, retry: guidance(result.problems), retryAt }
    cache?.write(undefined)
    if (result.status === 'cancelled') return { ...cancelled(), problems: result.problems }
    if (archive) {
      signal?.throwIfAborted()
      const sha = await archive(signal)
      if (sha) record('archive', sha)
    }
    return { ...result, commits, retry: guidance(result.problems), retryAt }
  } catch (error) {
    if (error instanceof SyncBusyError) {
      const problems = withReadFailures([{ reason: 'sync-busy' }])
      return {
        status: 'busy',
        retryable: true,
        retry: guidance(problems),
        retryAt,
        commits,
        problems,
      } as const
    }
    if (
      signal?.aborted &&
      (error === signal.reason ||
        (error instanceof Error && error.name === 'AbortError' && error.cause === signal.reason))
    )
      return cancelled()
    return { status: 'failed', commits, problems: [{ reason: 'sync-failed' }], error } as const
  }
}
