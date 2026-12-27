import { reconcileWrite } from '@kiroku/records/sync'
import { verifyRoot } from './source'
import { checkSyncFiles } from './sync-files'
import type { SavedSession } from './sync-queue'

// Only classify the durable plan. A retry must start a fresh authorized sync.
export async function reconcile(
  session: SavedSession,
  authorize: () => Promise<void>,
): Promise<'completed' | 'retry' | 'blocked'> {
  const {
    pending,
    state: { grants },
  } = session
  if (!pending || !grants.read || !grants.write || grants.commit !== (pending.commit !== undefined))
    return 'blocked'
  return reconcileWrite(
    {
      root: session.path,
      sourceId: session.sourceId,
      check: (...args) => checkSyncFiles(session, ...args),
    },
    pending,
    async () => {
      await authorize()
      await verifyRoot(session)
    },
  )
}
