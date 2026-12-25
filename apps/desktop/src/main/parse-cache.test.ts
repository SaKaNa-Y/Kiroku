import { randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { cp, mkdir, mkdtemp, readFile, rename, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { expect, it, onTestFinished, vi } from 'vitest'
import type { RecordInput } from '../shared/records/facts'
import type { CacheLocation, FileKey, CacheWrite } from './sqlite-cache'
import { type ActiveCollection, importCollection } from './collection'
import { decodeFacts } from './cached-facts'
import { ParseCache } from './parse-cache'
import { authorizeRoot } from './source'
import { parseBatch, removeCache, saveCache } from './sqlite-cache'

async function setup(name = 'records') {
  const profile = await mkdtemp(join(tmpdir(), 'kiroku-cache-'))
  onTestFinished(() => rm(profile, { recursive: true, force: true }))
  const folder = join(profile, 'fixture')
  await cp(resolve(import.meta.dirname, '../../../../examples/records', name), folder, {
    recursive: true,
  })
  const root = await authorizeRoot(folder)
  let key: string | undefined
  const retired: string[] = []
  const worker = {
    async parseFiles(batch: RecordInput[], files: FileKey[], location?: CacheLocation) {
      const result = parseBatch(batch, location, files)
      hits.push(...result.hits)
      return { id: 1, ...result }
    },
    save: vi.fn(async (write: CacheWrite) => saveCache(write)),
    async remove(location: CacheLocation) {
      removeCache(location)
    },
  }
  const bindings = {
    async cacheKey() {
      return key
    },
    async rotateCacheKey(old: string) {
      if (old !== key) return
      retired.push(old)
      key = randomUUID()
      return key
    },
    async cleanup(remove: (key: string) => Promise<void>) {
      while (retired.length) {
        await remove(retired[0])
        retired.shift()
      }
    },
  }
  const onRebuild = vi.fn()
  const hits: boolean[] = []
  const scan = async () => {
    hits.length = 0
    return importCollection(
      root,
      async () => {
        throw new Error('Unexpected fallback')
      },
      new AbortController().signal,
      () => {},
      undefined,
      new ParseCache(profile, worker, bindings, onRebuild),
    )
  }
  const accepted = async () => {
    const result = await scan()
    key ??= randomUUID()
    await result.publishCache?.(() => true)
    return result
  }
  const location = () => ({ profile, key: key! })
  const dbPath = () => join(profile, 'records-cache', key!, 'parse.sqlite')
  function sql(query: string) {
    const db = new DatabaseSync(dbPath())
    try {
      return db.prepare(query).all()
    } finally {
      db.close()
    }
  }
  return { onRebuild, folder, scan, accepted, worker, hits, sql, location, dbPath }
}

function stable(value: ActiveCollection) {
  return JSON.parse(
    JSON.stringify(value.inventory, (key, item) =>
      key === 'recordRef' ? value.files.get(item)?.path : item,
    ),
  )
}

it('reuses file facts with fresh references and resolves shared owners against the current inventory', async () => {
  const { folder, scan, accepted, worker, hits, sql } = await setup()
  const discarded = await scan()
  await discarded.publishCache?.(() => false)
  expect(worker.save).not.toHaveBeenCalled()
  const cold = await accepted()
  expect(hits).toEqual(Array(8).fill(false))
  const encoded = JSON.stringify(sql('SELECT facts_json FROM record_parse_cache'))
  expect(encoded).not.toContain('recordRef')
  expect(encoded).not.toContain('resolvedCases\\":[{')
  const warm = await accepted()
  expect(hits).toEqual(Array(8).fill(true))
  expect(warm.view.report).toEqual(cold.view.report)
  expect(warm.view.viewId).not.toBe(cold.view.viewId)
  expect(stable(warm)).toEqual(stable(cold))
  sql(
    "UPDATE record_parse_cache SET facts_json=json_set(facts_json,'$.links[0].url','../../archive/007-last-day/record.md') WHERE record_path LIKE 'findings/002-%'",
  )
  expect(stable(await accepted())).toEqual(stable(cold))
  expect(hits.filter(Boolean)).toHaveLength(7)
  const records = warm.inventory.projects[0].records
  for (const record of records) expect(cold.files.has(record.recordRef)).toBe(false)
  const print = records.find((row) => row.number === '004')!
  const owner = records.find((row) => row.number === '007')!
  expect(print.sharedResults[0].owner?.recordRef).toBe(owner.recordRef)
  const file = join(folder, warm.files.get(owner.recordRef)!.path)
  await writeFile(file, (await readFile(file, 'utf8')).replaceAll('print-layout', 'other-layout'))
  const updated = await accepted()
  expect(hits.filter(Boolean)).toHaveLength(7)
  const next = updated.inventory.projects[0].records.find((row) => row.number === '004')!
  expect(next.sharedResults[0].owner).toBeUndefined()
  expect(next.diagnostics.some((d) => d.code === 'missing-owner')).toBe(true)
  await rename(file, file + '.old')
  const candidate = await scan()
  await candidate.publishCache?.(() => false)
  expect(sql('SELECT * FROM record_parse_cache')).toHaveLength(8)
  await accepted()
  expect(sql('SELECT * FROM record_parse_cache')).toHaveLength(7)
  await rename(folder, folder + '.moved')
  await expect(scan()).rejects.toThrow()
  expect(hits).toEqual([])
})

it('validates cached facts independently of the row checksum', async () => {
  const { accepted, sql, folder } = await setup('invalid/duplicate-id')
  const collection = await accepted()
  const [recordRef, file] = [...collection.files].find(([, file]) =>
    file.path.includes('/findings/'),
  )!
  const input: RecordInput = {
    recordRef,
    directory: 'findings',
    number: '001',
    text: await readFile(join(folder, file.path), 'utf8'),
  }
  const [{ facts_json }] = sql(
    "SELECT facts_json FROM record_parse_cache WHERE record_path LIKE 'findings/%'",
  )
  const json = String(facts_json)
  const facts = JSON.parse(json)
  expect(decodeFacts(json, input)?.uuid).toBe('9f9e9042-5798-40d8-bf52-f301d94afb26')
  expect(decodeFacts('{', input)).toBeUndefined()
  expect(decodeFacts(JSON.stringify({ ...facts, links: null }), input)).toBeUndefined()
  expect(decodeFacts(JSON.stringify({ ...facts, ids: [] }), input)).toBeUndefined()
  facts.ids[0].at.end = input.text.length + 1
  expect(decodeFacts(JSON.stringify(facts), input)).toBeUndefined()
})

it('repairs one malformed row or stale revision and retains duplicate record IDs as separate rows', async () => {
  const { accepted, hits, sql } = await setup('invalid/duplicate-id')
  const original = await accepted()
  expect(sql('SELECT * FROM record_parse_cache')).toHaveLength(2)
  for (const change of [
    'parser_version=99',
    "facts_json='{'",
    "facts_json=json_remove(facts_json,'$.uuid')",
    "facts_json=json_set(facts_json,'$.ids[0].at.end',999999)",
    "facts_json=json_set(facts_json,'$.links',null)",
    "facts_json=json_set(facts_json,'$.ids',json('[]'))",
  ]) {
    sql('UPDATE record_parse_cache SET ' + change + " WHERE record_path LIKE 'findings/%'")
    expect((await accepted()).view.report).toEqual(original.view.report)
    expect(hits.filter(Boolean)).toHaveLength(1)
  }
  await accepted()
  expect(hits).toEqual([true, true])
})

it('rotates damaged or incompatible databases and keeps busy ones intact', async () => {
  const { accepted, dbPath, sql, hits } = await setup()
  const original = await accepted()
  const locked = dbPath()
  const lock = new DatabaseSync(locked)
  try {
    lock.exec('BEGIN EXCLUSIVE')
    expect((await accepted()).view.report).toEqual(original.view.report)
    expect(dbPath()).toBe(locked)
  } finally {
    lock.close()
  }
  for (const damage of ['version', 'corruption']) {
    const before = dbPath()
    if (damage === 'version') sql('PRAGMA user_version=42')
    else await writeFile(before, 'not a database')
    expect((await accepted()).view.report).toEqual(original.view.report)
    expect(dbPath()).not.toBe(before)
    expect(existsSync(before)).toBe(false)
    const rebuilt = await accepted()
    expect(rebuilt.view.report).toEqual(original.view.report)
    expect(stable(rebuilt)).toEqual(stable(original))
    expect(hits).toEqual(Array(8).fill(true))
  }
})

it('reports a rebuild after failed cleanup and keeps the new cache usable', async () => {
  const { accepted, dbPath, worker, onRebuild, hits } = await setup()
  await accepted()
  expect(onRebuild).not.toHaveBeenCalled()
  const old = dbPath()
  await writeFile(old, 'broken')
  const remove = vi.spyOn(worker, 'remove').mockRejectedValueOnce(new Error('busy'))
  await accepted()
  expect(onRebuild).toHaveBeenCalledAfter(remove)
  expect(existsSync(old)).toBe(true)
  expect(dbPath()).not.toBe(old)
  await accepted()
  expect(hits).toEqual(Array(8).fill(true))
})

it('removes only the retired directory and refuses a redirected path', async () => {
  const { location, accepted, dbPath } = await setup()
  await accepted()
  const active = location()
  expect(() => removeCache({ ...active, key: '..' })).toThrow()
  const retired = { profile: active.profile, key: randomUUID() }
  const dir = join(retired.profile, 'records-cache', retired.key)
  await symlink(join(active.profile, 'records-cache', active.key), dir)
  expect(() => removeCache(retired)).toThrow()
  expect(existsSync(dbPath())).toBe(true)
  await rm(dir)
  await mkdir(dir)
  await writeFile(join(dir, 'parse.sqlite-journal'), 'journal')
  removeCache(retired)
  expect(existsSync(dir)).toBe(false)
  expect(existsSync(dbPath())).toBe(true)
})

it('removes the retired database and journals while preserving unrelated files', async () => {
  const { accepted, location, dbPath } = await setup()
  await accepted()
  const path = dbPath()
  const extra = join(path, '..', '.DS_Store')
  await writeFile(extra, 'keep')
  for (const suffix of ['-wal', '-shm', '-journal']) await writeFile(path + suffix, 'old')
  removeCache(location())
  for (const suffix of ['', '-wal', '-shm', '-journal'])
    expect(existsSync(path + suffix)).toBe(false)
  expect(await readFile(extra, 'utf8')).toBe('keep')
})

it('rolls back the complete write if one row cannot be stored', async () => {
  const { accepted, worker, sql, location } = await setup()
  await accepted()
  const rows = worker.save.mock.calls[0][0].rows
  const snapshot = sql('SELECT * FROM record_parse_cache')
  expect(
    saveCache({
      location: location(),
      rows: [
        { ...rows[0], path: 'moved/record.md' },
        { ...rows[1], digest: '11' },
      ],
    }),
  ).toBe('skip')
  expect(sql('SELECT * FROM record_parse_cache')).toEqual(snapshot)
})
