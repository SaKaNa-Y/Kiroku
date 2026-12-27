import { DatabaseSync } from 'node:sqlite'
import type { SyncStorage } from '#src/sync-storage'

/** Use one database per host profile. The parser validates the host's schema on restore. */
export class SQLiteSyncStorage<Row extends { connection: string }> implements SyncStorage<Row> {
  private db?: DatabaseSync
  private readonly path: string
  private readonly parse: (data: unknown) => Row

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
  private decode(connection: string, data: string) {
    const saved = this.parse(JSON.parse(data))
    if (saved.connection !== connection) throw new Error('Connection mismatch')
    return saved
  }
  all() {
    const rows: Row[] = []
    for (const row of this.open().prepare('SELECT connection,data FROM sessions').all()) {
      try {
        rows.push(this.decode(String(row.connection), String(row.data)))
      } catch {
        console.warn('A saved sync session could not be restored.')
      }
    }
    return rows
  }
  // Hold the SQLite write transaction from validation through replacement or removal.
  private change(connection: string, write: (db: DatabaseSync) => void) {
    const db = this.open()
    db.exec('BEGIN IMMEDIATE')
    try {
      const current = db.prepare('SELECT data FROM sessions WHERE connection=?').get(connection)
      if (current) {
        try {
          this.decode(connection, String(current.data))
        } catch {
          throw new Error('Unresolved sync session')
        }
      }
      write(db)
      db.exec('COMMIT')
    } catch (error) {
      if (db.isTransaction) db.exec('ROLLBACK')
      throw error
    }
  }
  put(row: Row) {
    this.change(row.connection, (db) => {
      db.prepare('INSERT OR REPLACE INTO sessions(connection,data) VALUES (?,?)').run(
        row.connection,
        JSON.stringify(row),
      )
    })
  }
  remove(connection: string) {
    this.change(connection, (db) => {
      db.prepare('DELETE FROM sessions WHERE connection=?').run(connection)
    })
  }
  read(connection: string) {
    const saved = this.open()
      .prepare('SELECT data FROM sessions WHERE connection=?')
      .get(connection)
    if (!saved) return
    const data = String(saved.data)
    return { row: this.decode(connection, data), clear: this.receipt(connection, data) }
  }
  insert(row: Row) {
    const { connection } = row
    const data = JSON.stringify(row)
    const result = this.open()
      .prepare(
        'INSERT INTO sessions(connection,data) VALUES (?,?) ON CONFLICT(connection) DO NOTHING',
      )
      .run(connection, data)
    if (!result.changes) throw new Error('Unresolved sync session')
    return this.receipt(connection, data)
  }
  private receipt(connection: string, data: string) {
    return () =>
      this.open()
        .prepare('DELETE FROM sessions WHERE connection=? AND data=?')
        .run(connection, data).changes === 1
  }
  close() {
    this.db?.close()
    this.db = undefined
  }
}
