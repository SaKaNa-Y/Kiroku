import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import test from 'node:test'
import { planArchive, type ArchiveInput } from '@kiroku/records/archive'

const a = 'calendar/findings/001-day'
const b = 'calendar/improvements/002-month'
const archived = 'calendar/archive/001-day'
const manifest = JSON.stringify({
  id: 'example',
  type: 'records',
  schemaVersion: 1,
  projects: [{ id: 'calendar', path: 'calendar' }],
})

function fixture() {
  const files = new Map<string, string | null>([
    ['records.json', manifest],
    ['calendar/ABOUT.md', '[Day](findings/001-day/record.md#day)'],
  ])
  const requests = [a, b].map((directory, i) => {
    const uuid = crypto.randomUUID()
    const text = [
      '# Calendar',
      '## Current summary',
      '- **ID** `' + uuid + '`',
      '- **Assessment** `confirmed` Date is clipped.',
      '## 2026-01-01',
      '- **Decision** `selected` `id=display` Show the date.',
      '  - **Case** `day` Show the day.',
      '### `integrated` `for=display`',
      '- **Check** `build=b` [Run](test.md)',
      '  - `passed` `covers=day`',
      '',
      i
        ? '[Day](../../findings/001-day/record.md#day)'
        : '[Month](../../improvements/002-month/record.md)',
      '',
      '### Day',
      '![Proof](proof%20one.png)',
      '',
    ].join('\r\n')
    files.set(directory + '/record.md', text)
    files.set(directory + '/proof one.png', null)
    files.set(directory + '/test.md', 'Test passed.')
    return {
      uuid,
      digest: createHash('sha256').update(text).digest('hex'),
      reason: 'All dates fit.',
      evidence: { verified: new Map(), target: { build: 'local:b', phase: 'integrated' as const } },
    }
  })
  const input: ArchiveInput = {
    sourceId: 'example',
    revision: 'a'.repeat(40),
    files,
    trigger: 'status-commit',
    authorized: true,
    on: '2026-02-01',
    requests,
  }
  return { input, files, requests }
}

test('group two moves, preserve attachments and cross-links, and regenerate both levels', async () => {
  const { input, files, requests } = fixture()
  files.set(
    'notes.md',
    '[Day][item]\n\n[item]: <' +
      a +
      '/record.md#day> "View"\n\n`[Old](' +
      a +
      '/record.md)`\n\n![Proof](' +
      a +
      '/proof%20one.png?raw=true)',
  )
  const original = structuredClone(input)
  const { changes, moves } = await planArchive(input)
  assert.deepEqual(input, original)
  assert.deepEqual(
    moves.map((m) => m.kind),
    ['finding', 'improvement'],
  )
  assert.deepEqual(
    moves.map((m) => m.uuid),
    requests.map((r) => r.uuid),
  )
  const after = new Map(changes.map((c) => [c.path, c.after]))
  const record = after.get(archived + '/record.md')!
  assert.ok(
    record.includes('\r\n- **Archive** `finding` `resolved` `on=2026-02-01` All dates fit.\r\n'),
  )
  assert.ok(record.includes('[Month](../002-month/record.md)'))
  assert.ok(record.includes('![Proof](proof%20one.png)'))
  assert.equal(after.get('calendar/ABOUT.md'), '[Day](archive/001-day/record.md#day)')
  assert.equal(
    after.get('notes.md'),
    '[Day][item]\n\n[item]: <' +
      archived +
      '/record.md#day> "View"\n\n`[Old](' +
      a +
      '/record.md)`\n\n![Proof](' +
      archived +
      '/proof%20one.png?raw=true)',
  )
  assert.ok(after.get('calendar/README.md')!.includes('(archive/001-day/record.md) · resolved'))
  assert.ok(after.get('README.md')!.includes('| 0 | 0 | 0 | 2 |'))
  for (const { from, to } of moves)
    for (const [path, text] of files)
      if (path.startsWith(from + '/')) {
        files.delete(path)
        files.set(to + path.slice(from.length), text)
      }
  for (const { path, before, after } of changes) {
    assert.equal(files.get(path) ?? null, before)
    files.set(path, after)
  }
  assert.equal(files.get(archived + '/proof one.png'), null)
  await assert.rejects(planArchive(input), /not eligible/)
})

test('accept saved evidence independently and repair the remaining active record', async () => {
  const { input, requests } = fixture()
  const plan = await planArchive({ ...input, trigger: 'evidence-saved', requests: [requests[0]] })
  assert.equal(plan.moves.length, 1)
  assert.ok(
    plan.changes
      .find((c) => c.path === b + '/record.md')
      ?.after.includes('../../archive/001-day/record.md#day'),
  )
})

test('require a qualifying event, current evidence, separate authority and exact identity', async () => {
  const { input, requests } = fixture()
  for (const trigger of ['refresh', 'comment', 'policy-change'])
    await assert.rejects(planArchive({ ...input, trigger: trigger as ArchiveInput['trigger'] }))
  for (const change of [
    { authorized: false },
    { on: '2026-02-29' },
    { sourceId: 'other' },
    { requests: [] },
    { requests: [requests[0], requests[0]] },
  ])
    await assert.rejects(planArchive({ ...input, ...change }))
  const request = requests[0]
  for (const change of [
    { digest: 'changed' },
    { uuid: crypto.randomUUID() },
    { reason: ' ' },
    { reason: 'OK\n- **Work** More' },
    { evidence: { ...request.evidence, held: true } },
    { evidence: { ...request.evidence, target: undefined } },
  ])
    await assert.rejects(planArchive({ ...input, requests: [{ ...request, ...change }] }))
})

test('reject unsafe destinations, missing link targets, unowned overviews and invalid snapshots', async () => {
  for (const [path, text] of [
    [archived + '/attachment.png', null],
    ['calendar/Archive/001-DAY', 'collision'],
    ['README.md', 'Handwritten'],
    ['calendar/README.md', 'Handwritten'],
    ['calendar/github-status.json', '{'],
    ['notes.md', '[Broken](' + a + '/missing)'],
    ['notes.md', null],
    ['notes.md', '[All](calendar/findings/)'],
    ['notes.md', '[All](calendar/Findings/001-day/record.md)'],
    ['README.md/index.txt', 'occupied'],
    ['calendar/README.MD', 'wrong case'],
    ['calendar/about.md', 'alias'],
    ['../outside', 'unsafe'],
  ] as const) {
    const { input, files } = fixture()
    files.set(path, text)
    await assert.rejects(planArchive(input), path)
  }
})

test('relocate only Markdown destinations across source spellings and nested owners', async () => {
  const old = a + '/record.md'
  const next = archived + '/record.md'
  const pairs = [
    ['[Day](' + old + ')', '[Day](' + next + ')'],
    ['[Day](<' + old + '>)', '[Day](<' + next + '>)'],
    ['`x` [Day](' + old + '?a=1#b)', '`x` [Day](' + next + '?a=1#b)'],
    ['[Day](' + old + ' "' + old + '")', '[Day](' + next + ' "' + old + '")'],
    ['[day]: ' + old + ' "' + old + '"', '[day]: ' + next + ' "' + old + '"'],
    ['[Day](' + old.replace('-', '\\-') + ')', '[Day](' + next + ')'],
    ['[![Day](' + old + ')](' + old + ')', '[![Day](' + next + ')](' + next + ')'],
    ['[Day](' + old.replace('-', '&#45;') + ')', '[Day](' + next + ')'],
  ]
  for (const suffix of [
    '#foot\\)',
    '#foot&#41;',
    '#foot&#32;bar',
    '?x=1&amp;y=2',
    '&#63;x=1',
    '\\#one',
    '&num;one',
  ]) {
    pairs.push([
      '[Day](' + old.replace('-', '&#45;') + suffix + ')',
      '[Day](' + next + suffix + ')',
    ])
  }
  for (const [before, after] of pairs) {
    const { input, files } = fixture()
    const wrap = (link: string) => '\uFEFF📆\r\n\r\n' + link + '\r\n\r\n`[Day](' + old + ')`\r\n'
    files.set('notes.md', wrap(before))
    const plan = await planArchive(input)
    assert.equal(plan.changes.find((c) => c.path === 'notes.md')?.after, wrap(after), before)
  }
})
