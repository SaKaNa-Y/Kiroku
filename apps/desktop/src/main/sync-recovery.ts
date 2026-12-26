import { inspectSnapshotBatch } from '@kiroku/records/git'
import { verifyRoot } from './source'
import { checkSyncFiles } from './sync-files'
import type { SavedSession } from './sync-queue'

// Only classify the durable plan. A retry must start a fresh authorized sync.
export async function reconcile(
  session: SavedSession,
  authorize: () => Promise<void>,
): Promise<'completed' | 'retry' | 'blocked'> {
  try {
    const {
      path,
      identity,
      sourceId,
      pending,
      state: { grants },
    } = session
    if (
      !pending ||
      !grants.read ||
      !grants.write ||
      grants.commit !== (pending.commit !== undefined)
    )
      return 'blocked'
    const plan = structuredClone(pending)
    const root = { path, identity }
    await authorize()
    await verifyRoot(root)
    const { committed, advanced, inputs, verify } = await inspectSnapshotBatch(path, sourceId, plan)
    // A write-only batch leaves HEAD and the index at their original values.
    // In this case the working files distinguish a full save from a retry.
    let applied = committed || (!advanced && plan.commit === undefined)
    try {
      await checkSyncFiles(root, inputs, plan.changes, applied)
    } catch {
      if (advanced || plan.commit !== undefined) return 'blocked'
      await checkSyncFiles(root, inputs, plan.changes, false)
      applied = false
    }
    await verify()
    await authorize()
    return applied ? 'completed' : 'retry'
  } catch {
    return 'blocked'
  }
}
