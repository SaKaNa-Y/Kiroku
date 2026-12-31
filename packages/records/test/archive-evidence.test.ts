import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import test from 'node:test'
import { parseRecord, resolveInventory } from '@kiroku/records'
import { planArchive } from '@kiroku/records/archive'
import {
  affectedUses,
  archiveGap,
  archivedUses,
  compareArchive,
  type ReuseBasis,
} from '@kiroku/records/archive-evidence'
import type { EligibilityEvidence } from '@kiroku/records/eligibility'

const record = 'bd59cc33-9dab-429e-aa2e-97c6c7d9b2d1'
const delivery = 'https://github.com/example/calendar/pull/42'
const at = '2026-01-01T00:00:00Z'
const mergeCommit = 'b'.repeat(40)
const tested = 'commit:example/calendar@' + 'a'.repeat(40)
const corrected = 'c'.repeat(40)
const target = 'local:b'
const basis: ReuseBasis = {
  target,
  merge: { delivery, mergeCommit },
  conditions: [{ kind: 'tree', source: 'record', assessment: 'met', evidence: 'compare' }],
}
function read(text: string, directory: 'archive' | 'findings' = 'archive') {
  const item = parseRecord({ text, number: '001', recordRef: 'current', directory })
  return resolveInventory('calendar', [{ projectId: 'app', records: [item] }]).projects[0]
    .records[0]
}
async function move(details?: ReuseBasis, direct = false, declaration?: ReuseBasis) {
  const text = [
    '# Display dates',
    '## Current summary',
    '- **ID** `' + record + '`',
    '- **Assessment** `confirmed` Date is clipped.',
    '- **Delivery** `fix` `ours` [Display](' + delivery + ')',
    '## 2026-01-01',
    '- **Decision** `selected` `id=display` Show the date.',
    '  - **Case** `day` Show the day.',
    '  - **Case** `month` Show the month.',
    '### `integrated` `for=display` [Tested](https://github.com/example/calendar/commit/' +
      'a'.repeat(40) +
      ')',
    '- **Check** Display both parts.',
    '  - `passed` `covers=day,month` `id=original`',
    '### `integrated` `for=display`',
    ...['day', 'month'].flatMap((id) => [
      '- **Reuse** `build=b`',
      '  - `covers=' + id + '` `from=original`',
      '  - **Change** Only a comment changed. [Target](' +
        delivery +
        '/commits/' +
        mergeCommit +
        ')',
      '  - **Reason** The date layout is identical. [Comparison](#compare)' +
        (declaration && id === 'day' ? ' [Reuse evidence](#reuse-evidence)' : ''),
    ]),
    '- **Check** `build=b` [Run](#compare)',
    '  - `passed` `covers=' + (direct ? 'day,month' : 'month') + '`',
    '## Compare',
    'Run the date tests.',
    ...(declaration
      ? [
          '## Reuse evidence',
          '```json',
          JSON.stringify({
            record,
            reused: [
              {
                decisionId: 'display',
                caseId: 'day',
                from: 'original',
                phase: 'integrated',
                tested,
                ...declaration,
              },
            ],
          }),
          '```',
        ]
      : []),
    '',
  ].join('\r\n')
  const active = read(text, 'findings')
  const evidence: EligibilityEvidence = {
    verified: new Map([[delivery, { state: 'merged', mergeCommit, observedAt: at, mergedAt: at }]]),
    target: { build: target, phase: 'integrated' },
    reuseBasis: details && new Map([[active.reuses[0].at.line, details]]),
  }
  const plan = await planArchive({
    sourceId: 'calendar',
    revision: 'd'.repeat(40),
    authorized: true,
    on: '2026-01-02',
    trigger: 'owner-confirmation',
    requests: [
      {
        reason: 'The dates fit.',
        digest: createHash('sha256').update(text).digest('hex'),
        uuid: record,
        evidence,
      },
    ],
    files: new Map([
      [
        'records.json',
        JSON.stringify({
          type: 'records',
          schemaVersion: 1,
          id: 'calendar',
          projects: [{ id: 'app', path: 'app' }],
        }),
      ],
      ['app/findings/001-date/record.md', text],
    ]),
  })
  return plan.changes.find((c) => c.path === 'app/archive/001-date/record.md')!.after
}

test('link only counted reuse and resolve it after the archive move, CRLF and unrelated line edits', async () => {
  const text = await move(basis)
  assert.match(text, /The dates fit\. \[Archive evidence\]\(#archive-evidence\)\r\n/)
  const archived = read('\r\n' + text)
  assert.deepEqual(archived.diagnostics, [])
  const uses = affectedUses(archived, delivery, mergeCommit)
  assert.deepEqual(
    uses.map((u) => [u.decisionId, u.caseId, u.from, u.tested]),
    [['display', 'day', 'original', tested]],
  )
  assert.equal(uses[0].line, archived.reuses[0].at.line)
  assert.equal(uses[0].resultLine, archived.checks[0].results[0].at.line)
  assert.deepEqual(affectedUses(archived, delivery, corrected), [])
  assert.equal(await move(basis, true).then((t) => t.includes('#archive-evidence')), false)
  const local = read(await move())
  assert.equal(archivedUses(local)?.length, 1)
  assert.deepEqual(affectedUses(local, delivery, mergeCommit), [])
  for (const changed of [
    text.replace('id=original', 'id=other'),
    text.replace('"caseId": "day"', '"caseId": "missing"'),
    text.replace('"record":', '"record":"other","record":'),
    text.replace('#archive-evidence', '#other'),
    text + '\n## Archive evidence',
    text.replace('a'.repeat(40), 'f'.repeat(40)),
  ])
    assert.deepEqual(affectedUses(read(changed), delivery, mergeCommit), [])
  const legacy = read(
    text.split('## Archive evidence')[0].replace(' [Archive evidence](#archive-evidence)', ''),
  )
  assert.equal(archiveGap(legacy, delivery, mergeCommit), true)
  assert.equal(archiveGap(read(await move(basis, true)), delivery, mergeCommit), false)
  assert.equal(archiveGap(legacy, delivery, corrected), false)
})
test('preserve local builds without guessing a merge for planner callers that omit reuseBasis', async () => {
  const local = archivedUses(read(await move()))!
  assert.equal(local[0].target, target)
  assert.equal(local[0].merge, undefined)
  const linked = read(await move(undefined, false, basis))
  assert.equal(affectedUses(linked, delivery, mergeCommit).length, 1)
  assert.deepEqual(archivedUses(linked)?.[0].conditions, basis.conditions)
  await assert.rejects(move(undefined, false, { ...basis, target: 'local:c' }))
  await assert.rejects(
    move(undefined, false, { ...basis, merge: { delivery, mergeCommit: corrected } }),
  )
})

test('reject stale mappings, unverified merges and nonportable fields without broadening eligibility', async () => {
  await assert.rejects(move({ ...basis, target: 'local:c' }))
  await assert.rejects(move({ ...basis, merge: { delivery, mergeCommit: corrected } }))
  await assert.rejects(move({ ...basis, merge: { delivery: delivery + '1', mergeCommit } }))
  await assert.rejects(move(Object.assign({ permission: true }, basis)))
  await assert.rejects(
    move({ ...basis, conditions: [{ ...basis.conditions![0], evidence: 'missing' }] }),
  )
})
test('compare with the actual tested tree under the original conditions, keeping current policy separate', async () => {
  const text = await move(basis)
  function compare(
    archive: string,
    extras: object = {},
    tree: 'same' | 'changed' | 'unknown' = 'same',
  ) {
    const cases = [
      { decisionId: 'display', caseId: 'day', from: 'original', tested, corrected, ...extras },
    ]
    const r = read(
      archive +
        '\n## Revision comparison\n\n```json\n' +
        JSON.stringify({ record, cases }) +
        '\n```',
    )
    return compareArchive(
      r,
      affectedUses(r, delivery, mergeCommit),
      corrected,
      new Map([[tested, tree]]),
    )[0]
  }
  for (const incomplete of [
    text.replace('## Compare', '## Deleted'),
    text.replace('Run the date tests.', ''),
    text + '\n## Compare!',
    text.replace('"evidence": "compare"', '"evidence": "nonexistent"'),
    text.replace('"evidence": "compare"', '"evidence": "archive-evidence"'),
    text.replace(/,\s*"evidence": "compare"/, ''),
    text.replace('"assessment": "met"', '"assessment": "pending"'),
  ]) {
    const comparison = compare(incomplete, { current: ['tree'] })
    assert.equal(comparison.caseId, 'day')
    assert.equal(comparison.status, 'unknown')
    assert.equal(comparison.current?.status, 'match')
  }
  const changed = compare(text, { current: ['tree', 'runtime'], runtime: 'changed' })
  assert.equal(changed.status, 'match')
  assert.equal(changed.current?.status, 'review')
  assert.equal(compare(text, { current: ['tree'] }).current, undefined)
  assert.equal(compare(text, { retest: true }).status, 'review')
  assert.equal(compare(text, {}, 'changed').status, 'review')
  assert.equal(compare(text, {}, 'unknown').status, 'unknown')
  const strict = await move({
    ...basis,
    conditions: [
      ...basis.conditions!,
      { kind: 'dependencies', source: 'case', assessment: 'met', evidence: 'compare' },
    ],
  })
  assert.equal(compare(strict).status, 'unknown')
  assert.equal(compare(strict, { dependencies: 'same' }).status, 'match')
  assert.equal(compare(strict, { current: ['tree'], dependencies: 'changed' }).status, 'review')
  const missing = await move({ ...basis, conditions: undefined })
  assert.equal(compare(missing, { current: ['tree'] }).status, 'unknown')
})
