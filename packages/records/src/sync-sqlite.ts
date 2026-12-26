import { DatabaseSync } from 'node:sqlite'
import type { SyncStorage } from '#src/sync-storage'

/** Use one database per host profile. The parser validates the host's schema on restore. */
export class SQLiteSyncStorage<Row extends { connection: string }> implements SyncStorage<Row> {
  private db?: DatabaseSync
  private readonly path: string
  private readonly parse: (data: unknown) => Row
  private readonly unreadable = new Set<string>()

  constructor(path: string, parse: (data: unknown) => Row) {
    this.path = path
    this.parse = parse
  }
  private open() {
    if (this.db) return this.db
    const db = new DatabaseSync(this.path, { allowExtension: false })
    try {
      db.exec(
        'CREATE TABLE IF NOT EXISTS sessions (connection TEXT PRIMARY KEY, data TEXT NOT NULL) STRICT',
      )
      this.db = db
      return db
    } catch (error) {
      db.close()
      throw error
    }
  }
  all() {
    const rows: Row[] = []
    for (const row of this.open().prepare('SELECT connection,data FROM sessions').all()) {
      try {
        const saved = this.parse(JSON.parse(String(row.data)))
        if (saved.connection !== row.connection) throw new Error('Connection mismatch')
        rows.push(saved)
      } catch {
        this.unreadable.add(String(row.connection))
        console.warn('A saved sync session could not be restored.')
      }
    }
    return rows
  }
  private writable(id: string) {
    if (this.unreadable.has(id)) throw new Error('Unresolved sync session')
    return this.open()
  }
  put(row: Row) {
    this.writable(row.connection)
      .prepare('INSERT OR REPLACE INTO sessions(connection,data) VALUES (?,?)')
      .run(row.connection, JSON.stringify(row))
  }
  remove(connection: string) {
    this.writable(connection).prepare('DELETE FROM sessions WHERE connection=?').run(connection)
  }
  close() {
    this.db?.close()
    this.db = undefined
  }
}
