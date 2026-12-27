import assert from 'node:assert/strict'
import test from 'node:test'
import { targetResolver, targetUrl } from '@kiroku/github-sync'
import { readSnapshot, serializeSnapshot, validEntry, type SnapshotEntry } from '#src/snapshot'

const pr = 'https://github.com/example/calendar/pull/8'
const issue = 'https://github.com/example/calendar/issues/3'
const observedAt = '2026-05-01T12:00:00.000Z'
const event = '2026-04-30T10:15:00Z'
const open = { state: 'open', observedAt } as const
const merged = { state: 'merged', observedAt, mergedAt: event } as const

test('read missing files as empty and remove the file after the last target', () => {
  assert.deepEqual(readSnapshot(null), { kind: 'valid', targets: new Map() })
  assert.equal(serializeSnapshot(new Map()), null)
  assert.deepEqual(readSnapshot('{"schemaVersion":2,"future":[]}'), { kind: 'unsupported' })
})

test('preserve applicable facts and produce stable bytes independent of insertion order', () => {
  const resolve = targetResolver()
  assert.equal(targetUrl(resolve(pr.replace('example', 'Example') + '/files')!), pr)
  assert.equal(targetUrl(resolve(issue)!), issue)
  const targets = new Map<string, SnapshotEntry>([
    [pr, { isDraft: false, ...open }],
    [issue, open],
  ])
  const text = serializeSnapshot(targets)
  assert.equal(
    text,
    `{
  "schemaVersion": 1,
  "targets": {
    "${issue}": {
      "state": "open",
      "observedAt": "${observedAt}"
    },
    "${pr}": {
      "state": "open",
      "observedAt": "${observedAt}",
      "isDraft": false
    }
  }
}
`,
  )
  assert.deepEqual(readSnapshot(text), { kind: 'valid', targets })
  assert.equal(serializeSnapshot(new Map([...targets].reverse())), text)
  const closed = { state: 'closed', observedAt, closedAt: event } as const
  targets.set(issue, closed)
  for (const entry of [
    closed,
    { ...open, isDraft: true },
    merged,
    { ...merged, mergeCommit: 'a'.repeat(40) },
  ]) {
    targets.set(pr, entry)
    assert.deepEqual(readSnapshot(serializeSnapshot(targets)), { kind: 'valid', targets })
  }
})

test('reject malformed snapshots without returning partial results', () => {
  const entry = JSON.stringify(open)
  for (const text of [
    '',
    'null',
    '[]',
    '{}',
    '{"schemaVersion":1,"targets":[]}',
    '{"schemaVersion":1,"targets":{},}',
    '{"schemaVersion":1,"targets":{},"other":0}',
    '{"schemaVersion":-1,"targets":{}}',
    '{"schemaVersion":1e0,"targets":{}}',
    '{"schemaVersion":1.00000000000000001,"targets":{}}',
    '{"schemaVersion":2,"schemaVersion":1,"targets":{}}',
    `{"schemaVersion":1,"targets":{"${issue}":${entry},"${issue}":${entry}}}`,
    `{"schemaVersion":1,"targets":{"${issue}":{"state":"closed","st\\u0061te":"open","observedAt":"${observedAt}"}}}`,
    JSON.stringify({ schemaVersion: 1, targets: { [issue]: open, [pr]: open } }),
  ])
    assert.deepEqual(readSnapshot(text), { kind: 'damaged' }, text)
})

test('allow only canonical GitHub.com keys and exact lifecycle fields', () => {
  for (const url of [
    issue.replace('example', 'Example'),
    issue.replace('github.com', 'host.example'),
    issue + '#comment',
    issue + '/',
    issue + '?x',
    issue + '000000000',
    issue.replace('/3', '/03'),
    issue.replace('/3', '/0'),
    '__proto__',
  ])
    assert.equal(validEntry(url, open), false, url)

  assert.equal(validEntry(issue, merged), false)
  assert.equal(validEntry(issue, { ...open, isDraft: false }), false)
  for (const entry of [
    open,
    { ...open, isDraft: 1 },
    { ...open, isDraft: true, title: 'private' },
    { ...merged, observedAt: '2026-02-30T00:00:00Z' },
    { ...merged, mergedAt: 'yesterday' },
    { ...merged, mergeCommit: null },
    { ...merged, mergeCommit: 'abcdef' },
    { ...merged, closedAt: event },
    { state: 'merged', observedAt },
    { state: 'closed', observedAt },
    { state: 'closed', observedAt, closedAt: event, isDraft: false },
  ])
    assert.equal(validEntry(pr, entry), false, JSON.stringify(entry))
  assert.throws(() => serializeSnapshot(new Map([[pr, open]])), TypeError)
})
