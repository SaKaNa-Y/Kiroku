import assert from 'node:assert/strict'
import test from 'node:test'
import { parseRecord, resolveInventory } from '@kiroku/records'
import { evaluateRecord, type EligibilityEvidence } from '@kiroku/records/eligibility'
import type { SnapshotEntry } from '@kiroku/records/sync'

const day = '2026-01-01T00:00:00Z'
const merged: SnapshotEntry = { state: 'merged', mergedAt: day, observedAt: day }
const pr = 'https://github.com/example/calendar/pull/101'
const extra = 'https://github.com/example/calendar/pull/102'
const fix = '- **Delivery** `fix` `ours` [Display](' + pr + '#issuecomment-7)'
const wait = '- **Next action** `after-merge` Repeat [steps](#steps).'
const decision = [
  '- **Decision** `selected` `id=display` Show the date.',
  '  - **Case** `day` Show the day.',
]
const group = '### `integrated` `for=display`'
const check = '- **Check** `build=b` [Run](test.md)'
const pass = '  - `passed` `covers=day`'
const target = { build: 'local:b', phase: 'integrated' } as const
const requirement = { decisionId: 'display', caseId: 'day' }
const evidence: EligibilityEvidence = { target, verified: new Map([[pr, merged]]) }
function parse(body: string[], summary: string[] = [], number = '001') {
  return parseRecord({
    recordRef: number,
    directory: 'findings',
    number,
    text: [
      '# Display the date',
      '## Current summary',
      '- **ID** `' + crypto.randomUUID() + '`',
      '- **Assessment** `confirmed` Missing date.',
      ...summary,
      '## 2026-01-01',
      ...body,
    ].join('\n'),
  })
}
function record(body: string[], summary: string[] = []) {
  return resolveInventory('calendar', [{ projectId: 'app', records: [parse(body, summary)] }])
    .projects[0].records[0]
}
test('evaluate each merge instruction separately, including ambiguous fixes and combined builds', () => {
  const item = record(decision, [
    fix,
    '- **Delivery** `reference` `ours` [Other](' + extra + ')',
    wait,
    '- **Next action** `after-merge` Use a build containing [formatter](' + extra + ').',
    '- **Next action** `now` Prepare the fixture.',
  ])
  assert.deepEqual(item.diagnostics, [])
  const original = structuredClone(item)
  const statuses = (e: EligibilityEvidence) => evaluateRecord(item, e).actions.map((a) => a.status)
  assert.deepEqual(statuses(evidence), ['due', 'unknown', 'due'])
  const verified = new Map<string, SnapshotEntry>([
    [pr, merged],
    [extra, { state: 'closed', observedAt: day, closedAt: day }],
  ])
  assert.deepEqual(statuses({ verified }), ['due', 'waiting', 'due'])
  verified.set(extra, merged)
  assert.deepEqual(statuses({ verified }), ['due', 'unknown', 'due'])
  const line = item.nextActions[1].at.line
  const builds = new Map([[line, { build: target.build, contains: new Set([pr]) }]])
  assert.deepEqual(statuses({ verified, builds }), ['due', 'unknown', 'due'])
  builds.get(line)!.contains.add(extra)
  assert.deepEqual(statuses({ verified, builds }), ['due', 'due', 'due'])
  assert.deepEqual(statuses({ verified, builds, held: true }), ['held', 'held', 'held'])
  const evaluated = evaluateRecord(item, { target, verified, builds })
  assert.equal(evaluated.eligible, false)
  assert.equal(evaluated.cases[0].status, 'missing')
  assert.deepEqual(item, original)
  const ambiguous = record(decision, [
    fix,
    '- **Delivery** `fix` `ours` [Other](' + extra + ')',
    wait,
  ])
  assert.equal(evaluateRecord(ambiguous, { verified }).actions[0].status, 'unknown')
})
test('require complete delivery, resolved work and target-specific evidence before eligibility', () => {
  const body = [...decision, group, check, pass]
  const item = record(body, [fix, wait])
  const completedActions = new Set([item.nextActions[0].at.line])
  const complete = { ...evidence, completedActions }
  assert.equal(evaluateRecord(item, complete).eligible, true)
  assert.deepEqual(evaluateRecord(item, evidence).blockers, ['action'])
  for (const verified of [new Map(), new Map([[pr, { ...merged, observedAt: 'bad' }]])]) {
    assert.deepEqual(evaluateRecord(item, { ...complete, verified }).blockers, [
      'delivery',
      'action',
    ])
  }
  for (const input of [
    { target: undefined },
    { target: { ...target, phase: 'release' as const } },
    { target: { ...target, build: 'local:c' } },
  ]) {
    assert.equal(evaluateRecord(item, { ...complete, ...input }).eligible, false)
  }
  for (const entry of [
    record([]),
    record([decision[0]]),
    record([...body, '- **Decision** `pending` `id=other` `scope=more` Add a month?']),
    record(body, ['- **Work** `for=display` Keep editing.']),
    record(body, ['- **Delivery** `fix` `ours` [Patch](patch.md)']),
    { ...item, directory: 'archive' as const },
  ]) {
    assert.equal(evaluateRecord(entry, complete).eligible, false)
  }
})
test('do not pool equal case IDs across decisions or carry an unrecognized requirement forward', () => {
  const separate = [
    '- **Decision** `selected` `id=second` `scope=header` Print the date.',
    decision[1],
  ]
  const body = [...decision, ...separate, group, check, pass]
  const one = evaluateRecord(record(body), evidence)
  assert.equal(one.eligible, false)
  assert.deepEqual(
    one.cases.map((c) => c.status),
    ['passed', 'missing'],
  )
  const all = record([...body, '### `integrated` `for=second`', check, pass])
  assert.equal(evaluateRecord(all, evidence).eligible, true)
  assert.equal(
    evaluateRecord(all, {
      ...evidence,
      requirements: [{ ...requirement, decisionId: 'retired', retest: {} }],
    }).eligible,
    false,
  )
  const broken = record([
    ...body,
    '- **Decision** `selected` `id=third` `scope=header` `replaces=missing` Header.',
  ])
  assert.ok(evaluateRecord(broken, evidence).blockers.includes('invalid'))
})
test('compare only identified conditions and retain holds across passing retries', () => {
  const failed = '  - `failed` `covers=day` `conditions=compact`'
  const hold =
    '    - **Disposition** `review=hold` `unexpected` `by=owner` `on=2026-01-01` [Reason](note.md)'
  for (const [retry, status] of [
    ['compact', 'conflict'],
    ['wide', 'unknown'],
    ['', 'unknown'],
  ]) {
    const item = record(
      [
        ...decision,
        group,
        check,
        failed,
        hold,
        check,
        pass + (retry ? ' `conditions=' + retry + '`' : ''),
      ],
      [wait, fix],
    )
    assert.deepEqual(item.diagnostics, [])
    const result = evaluateRecord(item, evidence)
    assert.equal(result.cases[0].status, status)
    // The review hold does not prevent the reader from repeating the steps.
    assert.equal(result.actions[0].status, 'due')
    const heldActions = new Set([item.nextActions[0].at.line])
    assert.equal(evaluateRecord(item, { ...evidence, heldActions }).actions[0].status, 'held')
    assert.ok(result.blockers.includes('hold'))
    assert.equal(result.eligible, false)
  }
  const previous = record([
    ...decision,
    group,
    check.replace('build=b', 'build=a'),
    failed,
    hold,
    group,
    check,
    pass,
  ])
  assert.equal(evaluateRecord(previous, evidence).eligible, true)
})
test('shared diagnostics add no case passes and a local tool hold still blocks resolution', () => {
  const owner = parse(
    ['### `integrated`', check, '  - `passed` `tool=render` `share=preview`'],
    [],
    '002',
  )
  const consumer = parse([...decision, '- **Shared result** `preview` `for=display`'])
  const [item] = resolveInventory('calendar', [{ projectId: 'app', records: [consumer, owner] }])
    .projects[0].records
  assert.deepEqual(item.diagnostics, [])
  assert.equal(item.sharedResults[0].owner?.recordRef, '002')
  assert.equal(evaluateRecord(item, evidence).cases[0].status, 'missing')
  const local = record([
    ...decision,
    group,
    check,
    pass,
    '  - `blocked` `tool=printer`',
    '    - **Disposition** `integration=hold` `missing` `by=owner` `on=2026-01-01` [Reason](note.md)',
  ])
  assert.deepEqual(evaluateRecord(local, evidence).blockers, ['hold'])
})
test('require scoped explicit reuse or a fresh applicable execution for each retest', () => {
  const source = [
    ...decision,
    group,
    check.replace('build=b', 'build=a'),
    pass + ' `id=original`',
    group,
  ]
  const reuse = ['- **Reuse** `build=b`', '  - `covers=day` `from=original`']
  const explanation = [
    '  - **Change** Only the title changed.',
    '  - **Reason** The date and runtime are identical.',
  ]
  const body = [...source, ...reuse, ...explanation]
  const item = record(body)
  assert.deepEqual(item.diagnostics, [])
  assert.equal(evaluateRecord(item, evidence).cases[0].status, 'reused')
  assert.equal(evaluateRecord(item, evidence).eligible, true)
  const required = {
    ...evidence,
    requirements: [{ ...requirement, retest: { freshResultId: 'latest-run' } }],
  }
  assert.equal(evaluateRecord(item, required).cases[0].status, 'retest')
  assert.equal(
    evaluateRecord(item, { ...evidence, requirements: [{ ...requirement, pending: true }] })
      .eligible,
    false,
  )
  const direct = record([...body, check, pass + ' `id=latest-run`'])
  assert.deepEqual(
    evaluateRecord(direct, required).cases.map((c) => c.status),
    ['passed'],
  )
  assert.equal(evaluateRecord(direct, required).eligible, true)
  for (const status of ['failed', 'blocked', 'skipped', 'untested']) {
    const attempt = record([...body, check, pass.replace('passed', status) + ' `id=latest-run`'])
    assert.equal(evaluateRecord(attempt, required).eligible, false)
  }
  for (const unsupported of [
    record([...decision, group, ...reuse, ...explanation]),
    record([...source, ...reuse, '  - [Compare](diff.md)']),
    record([...body, group, '- **Reuse** `build=c`', '  - `covers=day` `from=b`', ...explanation]),
  ]) {
    const build = unsupported.reuses.at(-1)!.build
    assert.equal(
      evaluateRecord(unsupported, { ...evidence, target: { ...target, build: 'local:' + build } })
        .eligible,
      false,
    )
  }
})

test('a linked comparison needs an open local Markdown report from the current view', () => {
  for (const link of ['report.md#header', 'report.log', 'https://example.org/report.md']) {
    const item = record([
      ...decision,
      group,
      check.replace('build=b', 'build=a'),
      pass + ' `id=original`',
      group,
      '- **Reuse** `build=b`',
      '  - `covers=day` `from=original`',
      '  - [Compare](' + link + ')',
    ])
    assert.equal(evaluateRecord(item, evidence).eligible, false)
    const comparisons = new Map([[item.reuses[0].at.line, link]])
    assert.equal(
      evaluateRecord(item, { ...evidence, comparisons }).eligible,
      link === 'report.md#header',
    )
  }
})

test('distinguish a full commit from a PR head, another repository, or an unpinned Check', () => {
  const sha = 'b'.repeat(40)
  const build = 'commit:example/calendar@' + sha
  const pinned =
    group + ' [commit](https://github.com/example/calendar/pull/101/commits/' + sha + ')'
  const item = record([...decision, pinned, '- **Check** Export dates.', pass])
  const compare = (id: string) =>
    evaluateRecord(item, { verified: new Map(), target: { ...target, build: id } })
  assert.deepEqual(item.diagnostics, [])
  assert.equal(compare(build).eligible, true)
  assert.equal(compare(build.replace('calendar', 'other')).eligible, false)
  assert.equal(compare(build.slice(0, -1)).eligible, false)
  const unresolved = record([
    ...decision,
    group,
    '- **Check** [Run](run.md)',
    '  - `failed` `covers=day`',
    check,
    pass,
  ])
  assert.equal(evaluateRecord(unresolved, evidence).cases[0].status, 'unknown')
})

test('respect stops and distinguish record pauses from limits on product commits', () => {
  for (const [choice, expected] of [
    ['`stopped` `id=stop` Stop work.', 'held'],
    ['`paused` `id=pause` Pause work.', 'held'],
    ['`paused` `id=limit` `scope=product-commit` Keep edits local.', 'due'],
  ]) {
    const item = record(['- **Decision** ' + choice], [fix, wait])
    assert.deepEqual(item.diagnostics, [])
    const result = evaluateRecord(item, evidence)
    assert.equal(result.actions[0].status, expected)
    assert.equal(result.eligible, false)
  }
})
