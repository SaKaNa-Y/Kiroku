import { inspectSnapshotBatch } from '#src/git-recovery'
import type { GitHost } from '#src/git-store'

/** A profile stores sessions independently from the working copy and its disposable caches. */
export interface SyncStorage<Row extends { connection: string }> {
  all(): Row[]
  put(row: Row): void
  remove(connection: string): void
}

export type PendingWrite = Parameters<typeof inspectSnapshotBatch>[2]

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

/** Use a host-scoped key for one-off writes. No timer or session is persisted. */
export function journalWrites(
  host: GitHost,
  storage: SyncStorage<PendingWrite & { connection: string }>,
  connection: string,
): GitHost {
  return {
    ...host,
    async apply(head, commit, changes, branch, verified) {
      if (storage.all().some((row) => row.connection === connection))
        throw new Error('Unresolved sync session')
      storage.put({ connection, head, branch, commit, changes })
      await host.apply(head, commit, changes, branch, verified)
    },
    async complete(changes, verified, commit) {
      await host.complete(changes, verified, commit)
      if (changes.length) storage.remove(connection)
    },
  }
}
