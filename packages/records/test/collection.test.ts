import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFile, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import test from 'node:test'
import { declaration, ImportFailure, readCollection, type CollectionSource } from '@kiroku/records'

// Only the checked-in fictional fixtures use paths as stable identities.
function example(name: string): CollectionSource {
  const base = join(import.meta.dirname, '../../../examples/records', name)
  return {
    label: name,
    async directoryChain(path) {
      return [path]
    },
    async listDirectory(path) {
      return (await readdir(join(base, path), { withFileTypes: true })).map((item) => ({
        name: item.name,
        identity: join(path, item.name),
        kind: item.isDirectory() ? 'directory' : item.isFile() ? 'file' : 'other',
      }))
    },
    async readSourceFile(path, signal) {
      const bytes = await readFile(join(base, path), { signal })
      return {
        identity: path,
        text: bytes.toString(),
        digest: createHash('sha256').update(bytes).digest('hex'),
        size: bytes.length,
      }
    },
  }
}

test('resolve the Calendar collection and its shared result offline', async () => {
  const result = await readCollection(example('records'))
  assert.equal(result.sourceId, 'example-workspace')
  assert.equal(result.projects[0].projectId, 'example-calendar')
  assert.deepEqual(result.report.counts, {
    projects: 1,
    findings: 3,
    improvements: 2,
    explorations: 1,
    archive: 2,
  })
  assert.deepEqual(result.report.diagnostics, [])
  const records = result.inventory.projects[0].records
  const shared = records.find((r) => r.number === '004')!.sharedResults[0]
  const owner = records.find((r) => r.recordRef === shared.owner?.recordRef)
  assert.ok(owner)
  assert.ok(owner.checks.some((c) => c.results.some((row) => row.share === shared.name)))
})

test('report both paths for duplicate record IDs', async () => {
  const { report } = await readCollection(example('invalid/duplicate-id'))
  const duplicates = report.diagnostics.filter((d) => d.reason === 'duplicate-id')
  assert.equal(new Set(duplicates.map((d) => d.file)).size, 2)
})

test('accept the same records listed in a different order without retrying', async () => {
  const source = example('records')
  const list = source.listDirectory
  let scans = 0
  source.listDirectory = async (path) => {
    const entries = await list(path)
    if (path !== 'calendar/findings') return entries
    return ++scans % 2 === 0 ? entries.reverse() : entries
  }

  const result = await readCollection(source)
  assert.equal(result.files.size, 8)
  assert.equal(scans, 2)
})

test('report the first invalid key or version at its source line in records.json', () => {
  function diagnostic(text: string) {
    const report = { root: 'selected', diagnostics: [], ignored: [] }
    assert.throws(() => declaration(text, report), ImportFailure)
    return report.diagnostics
  }

  const file = 'records.json'
  assert.deepEqual(diagnostic('{"nested":{"id":1,\r\n"i\\u0064":2}, "schemaVersion":1.0}'), [
    { code: 'DUPLICATE_KEY', file, line: 2 },
  ])
  assert.deepEqual(diagnostic('{\n"schemaVersion":\n1.00000000000000001}'), [
    { code: 'INVALID_DECLARATION', file, field: 'schemaVersion', line: 3 },
  ])
  assert.deepEqual(diagnostic('{"type":"records","schemaVersion":-1}'), [
    {
      code: 'UNSUPPORTED_VERSION',
      file,
      field: 'schemaVersion',
      declaredVersion: -1,
      supportedVersion: 1,
    },
  ])
})
