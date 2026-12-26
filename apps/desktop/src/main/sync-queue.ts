import { DatabaseSync } from 'node:sqlite'
import { join } from 'node:path'
import { syncGrants, type SyncState } from '../shared/sync'
import type { SnapshotChange, SnapshotEntry } from '@kiroku/records/sync'

export interface SavedSession {
  connection: string
  identity: string
  account: string
  path: string
  sourceId: string
  destinationKey?: string
  proof?: string
  wasPrivate?: boolean
  state: SyncState
  confirmed: boolean
  generation: string
  observations: Record<
    string,
    {
      entry: SnapshotEntry
      visibility: 'private' | 'internal' | 'public'
      retained?: [string, SnapshotEntry][]
    }
  >
  unsaved?: { baseline: string; results: SavedSession['observations'] }
  archivePlan?: {
    id: string
    plan: import('@kiroku/records/archive').ArchivePlan
    commit: string
    branch: string
  }
  archiveDue?: { branch: string; revision: string; targets: string[] }
  pending?: {
    id?: string
    publicResults?: SavedSession['observations']
    head: string
    branch: string
    commit?: string
    changes: readonly SnapshotChange[]
  }
  next?: number
  attempts: number
  manual: boolean
}

// Keep the queue out of the disposable reader cache and out of Records.
export class SyncQueue {
  private db?: DatabaseSync
  constructor(private readonly profile: string) {}
  private open() {
    if (this.db) return this.db
    const db = new DatabaseSync(join(this.profile, 'sync.sqlite'), { allowExtension: false })
    db.exec(
      'CREATE TABLE IF NOT EXISTS sessions (connection TEXT PRIMARY KEY, data TEXT NOT NULL) STRICT',
    )
    this.db = db
    return db
  }
  all() {
    return this.open()
      .prepare('SELECT data FROM sessions')
      .all()
      .map((row) => {
        const saved: SavedSession = JSON.parse(String(row.data))
        saved.state.grants = syncGrants.parse(saved.state.grants)
        return saved
      })
  }
  put(saved: SavedSession) {
    const data = JSON.stringify({ ...saved, state: { ...saved.state, preview: undefined } })
    this.open()
      .prepare('INSERT OR REPLACE INTO sessions(connection,data) VALUES (?,?)')
      .run(saved.connection, data)
  }
  remove(connection: string) {
    this.open().prepare('DELETE FROM sessions WHERE connection=?').run(connection)
  }
}
