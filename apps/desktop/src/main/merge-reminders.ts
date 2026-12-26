import { evaluateRecord } from '@kiroku/records/eligibility'
import type { SyncState } from '../shared/sync'
import type { ActiveCollection } from './collection'
import type { SavedSession } from './sync-queue'

export function mergeReminders(active: ActiveCollection, session: SavedSession) {
  const rows: NonNullable<SyncState['reminders']> = []
  const excluded = new Set(
    session.state.problems?.filter((item) => item.reason !== 'local-only').map((item) => item.url),
  )
  const verified = new Map(
    Object.entries(session.observations)
      .filter(([url]) => !excluded.has(url))
      .map(([url, value]) => [url, value.entry]),
  )
  if (!verified.size) return rows
  for (const { projectId, records } of active.inventory.projects) {
    for (const record of records) {
      if (
        record.directory === 'archive' ||
        record.archive ||
        !record.uuid ||
        record.diagnostics.length ||
        !record.nextActions.some((a) => a.when === 'after-merge')
      )
        continue
      const { actions } = evaluateRecord(record, { verified })
      for (const { line, required, missing, status } of actions) {
        if (!required.length) continue
        const closed = missing.some((url) => verified.get(url)?.state === 'closed')
        if (!closed && status !== 'due') continue
        const action = record.nextActions.find((item) => item.at.line === line)
        rows.push({
          projectId,
          uuid: record.uuid,
          title: record.title ?? record.number,
          line,
          description: action?.description,
          closed,
        })
      }
    }
  }
  return rows
}
