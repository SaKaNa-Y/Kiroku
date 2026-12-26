import { acquireSyncLock } from '#src/sync-lock'
import { SyncBusyError } from '#src/git-transaction'
import { isDeepStrictEqual } from 'node:util'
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
  const pending = () => storage.all().find((row) => row.connection === connection)
  let written: (PendingWrite & { connection: string }) | undefined
  return {
    ...host,
    async recover(signal) {
      if (!pending()) return 'ready'
      const release = await acquireSyncLock(host.root, 'write', { waitMs: host.waitMs, signal })
      if (!release) throw new SyncBusyError()
      try {
        const row = pending()
        if (!row) return 'ready'
        const access = await host.access()
        const result = await reconcileWrite(host, row, async () => {
          const fresh = await host.access()
          if (!access.read || !fresh.read || access.scope !== fresh.scope)
            throw new Error('access-changed')
        })
        signal?.throwIfAborted()
        if (result === 'blocked' || !isDeepStrictEqual(row, pending())) return 'blocked'
        storage.remove(connection)
        return 'ready'
      } finally {
        await release()
      }
    },
    async apply(head, commit, changes, branch, verified) {
      if (pending()) throw new Error('Unresolved sync session')
      written = { connection, head, branch, ...(commit === undefined ? {} : { commit }), changes }
      storage.put(written)
      await host.apply(head, commit, changes, branch, verified)
    },
    async complete(changes, verified, commit) {
      await host.complete(changes, verified, commit)
      if (changes.length && written && isDeepStrictEqual(written, pending()))
        storage.remove(connection)
    },
  }
}
