import assert from 'node:assert/strict'
import test from 'node:test'
import { readBlobs } from '#src/git-blobs'
import { gitOutputLimit } from '#src/git-transaction'

const oid = 'a'.repeat(40)
const other = 'b'.repeat(40)

async function collect<T>(values: AsyncIterable<T>) {
  const items: T[] = []
  for await (const value of values) items.push(value)
  return items
}

test('batch reads preserve path order, empty files and repeated binary contents', async () => {
  const objects = [
    { oid, path: 'first' },
    { oid: other, path: 'empty' },
    { oid, path: 'last' },
  ]
  const data = Buffer.from([0, 10, 255])
  const calls: string[][] = []
  const result = readBlobs(async (args, input) => {
    calls.push(args)
    assert.equal(input, [oid, other, oid, ''].join('\n'))
    const header = Buffer.from(oid + ' blob 3\n')
    const empty = Buffer.from(other + ' blob 0\n')
    const lf = Buffer.from('\n')
    return args[1] === '--batch-check'
      ? Buffer.concat([header, empty, header])
      : Buffer.concat([header, data, lf, empty, lf, header, data, lf])
  }, objects)
  assert.deepEqual(await collect(result), [
    [objects[0], data],
    [objects[1], Buffer.alloc(0)],
    [objects[2], data],
  ])
  assert.deepEqual(calls, [
    ['cat-file', '--batch-check'],
    ['cat-file', '--batch'],
  ])
})

test('reject missing, inconsistent or incomplete Git replies without retrying individual reads', async () => {
  const header = oid + ' blob 1\n'
  const valid = header + 'x\n'
  for (const [info, batch] of [
    [oid + ' missing\n', valid],
    [other + ' blob 1\n', valid],
    [oid + ' tree 1\n', valid],
    [oid + ' blob +1\n', valid],
    [header.slice(0, -1), valid],
    [header + header, valid],
    [header, other + ' blob 1\nx\n'],
    [header, oid + ' blob 2\nx\n'],
    [header, header + 'x!'],
    [header, valid.slice(0, -1)],
    [header, valid + 'x'],
  ]) {
    const result = readBlobs(
      async ([, mode]) => {
        assert.notEqual(mode, 'blob')
        return Buffer.from(mode === '--batch-check' ? info : batch)
      },
      [{ oid }],
    )
    await assert.rejects(collect(result), /conflict/)
  }
})

test('include framing in the output budget and read oversized batches one object at a time', async () => {
  const id = 'f'.repeat(64)
  const calls: string[][] = []
  const result = readBlobs(
    async (args) => {
      calls.push(args)
      if (args[1] === '--batch-check') return Buffer.from(id + ' blob ' + gitOutputLimit + '\n')
      return Buffer.alloc(gitOutputLimit)
    },
    [{ oid: id }],
  )
  const [[, data]] = await collect(result)
  assert.equal(data.length, gitOutputLimit)
  assert.deepEqual(calls, [
    ['cat-file', '--batch-check'],
    ['cat-file', 'blob', id],
  ])
})
