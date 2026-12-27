import { test } from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { mkdtemp, rm } from 'node:fs/promises'
import { SQLiteSyncStorage } from '@kiroku/records/sync/sqlite'

test('recover readable neighbors without replacing a damaged pending write', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'kiroku-storage-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const file = join(dir, 'tasks.sqlite')
  const create = () =>
    new SQLiteSyncStorage(file, (data) => {
      assert.ok(
        data &&
          typeof data === 'object' &&
          'connection' in data &&
          typeof data.connection === 'string',
      )
      return { connection: data.connection }
    })
  const original = create()
  for (const connection of ['a', 'b', 'c']) original.put({ connection })
  original.close()
  const db = new DatabaseSync(file)
  db.prepare('UPDATE sessions SET data=? WHERE connection=?').run('{', 'b')
  db.close()
  const restored = create()
  try {
    // A new writer may never have read the damaged row.
    assert.throws(() => restored.put({ connection: 'b' }), /Unresolved/)
    assert.throws(() => restored.remove('b'), /Unresolved/)
    assert.deepEqual(
      restored
        .all()
        .map((row) => row.connection)
        .sort(),
      ['a', 'c'],
    )
    assert.throws(() => restored.put({ connection: 'b' }), /Unresolved/)
    assert.throws(() => restored.remove('b'), /Unresolved/)
    restored.remove('a')
  } finally {
    restored.close()
  }
  const check = new DatabaseSync(file, { readOnly: true })
  assert.equal(check.prepare('SELECT data FROM sessions WHERE connection=?').get('b')?.data, '{')
  check.close()
})
