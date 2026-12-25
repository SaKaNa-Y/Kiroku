import type { RecordFacts, RecordInput } from '../shared/records/facts'
import { createHash } from 'node:crypto'
import { lstatSync, mkdirSync, readdirSync, rmdirSync, unlinkSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { decodeFacts } from './cached-facts'
import { parseRecord } from '../shared/records/parser'

// Bump when a parser change affects the facts for an unchanged primary file.
const parserVersion = 1
const schema = `CREATE TABLE record_parse_cache (
  project_id TEXT NOT NULL,
  record_path TEXT NOT NULL,
  content_hash BLOB NOT NULL CHECK(length(content_hash) = 32),
  parser_version INTEGER NOT NULL CHECK(parser_version > 0),
  facts_json TEXT NOT NULL,
  checksum TEXT NOT NULL,
  PRIMARY KEY (project_id, record_path)
) STRICT`

export type CacheLocation = { profile: string; key: string }
export type FileKey = { projectId: string; path: string; digest: string }
export type CacheEntry = FileKey & { facts?: RecordFacts }
export type CacheWrite = { location: CacheLocation; rows: CacheEntry[] }
type WriteResult = 'saved' | 'skip' | 'rebuild'

// Detect accidental changes to otherwise valid facts, including swapped rows.
function checksum(key: string, file: FileKey, json: string) {
  return createHash('sha256')
    .update(JSON.stringify([key, file.projectId, file.path, file.digest, parserVersion]))
    .update(json)
    .digest('hex')
}

function directory({ profile, key }: CacheLocation, create: boolean) {
  if (!/^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/.test(key))
    throw new Error('Invalid cache key')
  const parent = join(profile, 'records-cache')
  const dir = join(parent, key)
  for (const path of [parent, dir]) {
    if (create) mkdirSync(path, { recursive: true, mode: 0o700 })
    const stat = lstatSync(path, { throwIfNoEntry: false })
    if (!stat) return
    if (!stat.isDirectory()) throw new Error('Unsafe cache directory')
  }
  return dir
}

// Do not traverse a redirected directory or delete unrelated files.
export function removeCache(location: CacheLocation) {
  const dir = directory(location, false)
  if (!dir) return
  let hasOtherFiles = false
  for (const name of readdirSync(dir)) {
    if (!/^parse\.sqlite(?:-journal|-wal|-shm)?$/.test(name)) {
      hasOtherFiles = true
      continue
    }
    unlinkSync(join(dir, name))
  }
  if (!hasOtherFiles) rmdirSync(dir)
}

class Incompatible extends Error {}
function database<T>(location: CacheLocation, write: boolean, run: (db: DatabaseSync) => T) {
  const dir = directory(location, write)
  if (!dir) return
  const path = join(dir, 'parse.sqlite')
  const stat = lstatSync(path, { throwIfNoEntry: false })
  if (!stat && !write) return
  for (const name of readdirSync(dir)) {
    const item = lstatSync(join(dir, name))
    if (!item.isFile() || item.nlink !== 1) throw new Error('Unsafe cache file')
  }
  const db = new DatabaseSync(path, { readOnly: !write })
  try {
    db.exec('PRAGMA trusted_schema = OFF')
    if (!stat) db.exec(`${schema}; PRAGMA user_version = 1`)
    if (
      db.prepare('PRAGMA user_version').get()?.user_version !== 1 ||
      db.prepare("SELECT sql FROM sqlite_schema WHERE name = 'record_parse_cache'").get()?.sql !==
        schema
    )
      throw new Incompatible()
    return run(db)
  } finally {
    db.close()
  }
}

export function parseBatch(batch: RecordInput[], location?: CacheLocation, files?: FileKey[]) {
  let cached: (RecordFacts | undefined)[] | undefined
  if (location && files) {
    try {
      cached = database(location, false, (db) => {
        const lookup = db.prepare(
          'SELECT facts_json, checksum FROM record_parse_cache WHERE project_id=? AND record_path=? AND content_hash=? AND parser_version=?',
        )
        return files.map(({ projectId, path, digest }, i) => {
          const row = lookup.get(projectId, path, Buffer.from(digest, 'hex'), parserVersion)
          const json = row?.facts_json
          return typeof json === 'string' &&
            row?.checksum === checksum(location.key, files[i], json)
            ? decodeFacts(json, batch[i])
            : undefined
        })
      })
    } catch {
      // Source imports still work when a cache is busy, broken or unreadable.
    }
  }
  return {
    facts: batch.map((input, i) => cached?.[i] ?? parseRecord(input)),
    hits: batch.map((_, i) => !!cached?.[i]),
  }
}

export function saveCache({ location, rows }: CacheWrite): WriteResult {
  try {
    database(location, true, (db) => {
      db.exec('BEGIN IMMEDIATE')
      try {
        const existing = db.prepare('SELECT project_id,record_path FROM record_parse_cache').all()
        const keep = new Set<string>()
        const upsert = db.prepare(`INSERT OR REPLACE INTO record_parse_cache VALUES (?,?,?,?,?,?)`)
        for (const { projectId, path, digest, facts } of rows) {
          keep.add(JSON.stringify([projectId, path]))
          if (!facts) continue
          const { recordRef: _id, directory: _directory, number: _number, ...local } = facts
          const json = JSON.stringify(local)
          upsert.run(
            projectId,
            path,
            Buffer.from(digest, 'hex'),
            parserVersion,
            json,
            checksum(location.key, { projectId, path, digest }, json),
          )
        }
        const prune = db.prepare(
          'DELETE FROM record_parse_cache WHERE project_id=? AND record_path=?',
        )
        for (const row of existing) {
          if (!keep.has(JSON.stringify([row.project_id, row.record_path])))
            prune.run(row.project_id, row.record_path)
        }
        db.exec('COMMIT')
      } catch (error) {
        db.exec('ROLLBACK')
        throw error
      }
    })
    return 'saved'
  } catch (error) {
    const code = Number((error as { errcode?: number }).errcode) & 255
    // SQLITE_CORRUPT and SQLITE_NOTADB. Busy and I/O errors are retryable.
    return error instanceof Incompatible || code === 11 || code === 26 ? 'rebuild' : 'skip'
  }
}
