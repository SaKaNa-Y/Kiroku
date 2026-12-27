import { randomUUID } from 'node:crypto'
import { inspectSnapshotBatch } from '#src/git-recovery'
import type { GitHost } from '#src/git-store'

/** A profile stores sessions independently from the working copy and its disposable caches. */
export interface SyncStorage<Row extends { connection: string }> {
  all(): Row[]
  put(row: Row): void
  remove(connection: string): void
  /** Persist before returning. Reject an occupied key. The callback atomically removes only this write. */
  insert(row: Row): () => boolean
}

export type PendingWrite = Parameters<typeof inspectSnapshotBatch>[2]
export type JournalEntry = PendingWrite & { connection: string; writeId: string }

/** Match a durable plan against both Git and working files. Never replay an uncertain write. */
export async function reconcileWrite(
  host: Pick<GitHost, 'root' | 'sourceId' | 'check'>,
  pending: PendingWrite,
  authorize: () => Promise<void>,
): Promise<'completed' | 'retry' | 'blocked'> {
  try {
    const plan = structuredClone(pending)
    await authorize()
    const { committed, advanced, inputs, verify } = await inspectSnapshotBatch(
      host.root,
      host.sourceId,
      plan,
    )
    let applied = committed || (!advanced && plan.commit === undefined)
    try {
      await host.check(inputs, plan.changes, applied)
    } catch {
      if (advanced || plan.commit !== undefined) return 'blocked'
      await host.check(inputs, plan.changes, false)
      applied = false
    }
    await verify()
    await authorize()
    return applied ? 'completed' : 'retry'
  } catch {
    return 'blocked'
  }
}

/**
 * Use a host-scoped key for one-off writes. No timer or session is persisted.
 * Like gitSnapshotStore, custom stores must pass the same changes array to apply and complete.
 */
export function journalWrites(
  host: GitHost,
  storage: SyncStorage<JournalEntry>,
  connection: string,
): GitHost {
  const receipts = new WeakMap<PendingWrite['changes'], () => boolean>()
  return {
    root: host.root,
    sourceId: host.sourceId,
    caller: host.caller,
    signal: host.signal,
    waitMs: host.waitMs,
    access: () => host.access(),
    check: (...args) => host.check(...args),
    beforeWrite: host.beforeWrite?.bind(host),
    async apply(head, commit, changes, branch, verified) {
      // A later write can have the same paths and content, even without a Git commit.
      const clear = storage.insert({
        connection,
        writeId: randomUUID(),
        head,
        branch,
        commit,
        changes,
      })
      receipts.set(changes, clear)
      await host.apply(head, commit, changes, branch, verified)
    },
    async complete(changes, verified, commit) {
      const clear = receipts.get(changes)
      receipts.delete(changes)
      await host.complete(changes, verified, commit)
      clear?.()
    },
  }
}
