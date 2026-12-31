import { expect, it } from 'vitest'
import { resolveInventory } from '@kiroku/records'
import { parseRecord } from '@kiroku/records'
import { progressFor } from './progress'
import { hasConflict, hasReviewHold, projectReading } from './reading'

const group = '### `patch` `for=save`'
const pass = '  - `passed` `covers=file`'
const check = '- **Check** [run](report.md)'
function read(body: string[], delivery = '') {
  const text = [
    '# Save a file',
    '## Current summary',
    '- **ID** `5b668870-d75b-49b9-b3be-447fdb9d5148`',
    '- **Assessment** `confirmed` Save fails.',
    delivery,
    '## Undated',
    '- **Decision** `selected` `id=save` Support Save.',
    '  - **Case** `file` The file is saved.',
    ...body,
  ].join('\n')
  const input = parseRecord({ recordRef: 'save', number: '123', directory: 'findings', text })
  const [record] = resolveInventory('editor', [{ projectId: 'desktop', records: [input] }])
    .projects[0].records
  return { record, reading: projectReading(record) }
}

it('selects an unchecked delivery revision and normalizes pinned GitHub revisions by repository and full SHA', () => {
  const sha = 'a'.repeat(40)
  const root = 'https://github.com/Org/Editor/'
  const { reading } = read(
    [
      group + ' [A](' + root + 'commit/' + sha + ')',
      check,
      pass,
      group + ' [B](' + root.toLowerCase() + 'pull/9/commits/' + sha + '?diff=split)',
      check,
      pass,
      group + ' [C](https://github.com/org/other/commit/' + sha + ')',
      check,
      pass,
      group,
      '- **Check** [link](' + root + 'commit/' + sha + ')',
      pass,
    ],
    '- **Delivery** `fix` `ours` [Target](' + root + 'commit/' + 'b'.repeat(40) + ')',
  )
  expect(reading.builds).toHaveLength(3)
  expect(reading.currentBuild).toBe(reading.builds[0].id)
  expect(reading.cases[0].attempts.map((entry) => entry.build)).toEqual([
    reading.builds[1].id,
    reading.builds[1].id,
    reading.builds[2].id,
    undefined,
  ])
})

it('reads optional local identifiers only on their own check, without selecting the current task', () => {
  const { reading, record } = read([
    group,
    '- **Check** `build=preview-b` [run](#run)',
    pass + ' `conditions=small` Saved.',
    check + ' `build=preview-b`',
    pass,
    group,
    '- **Check** `build=preview-b-2` [retry](#run)',
    pass,
  ])
  expect(record.diagnostics).toEqual([])
  expect(reading.currentBuild).toBeUndefined()
  expect(reading.cases[0].attempts.map((entry) => entry.build)).toEqual([
    'local:preview-b',
    undefined,
    'local:preview-b-2',
  ])
  expect(reading.cases[0].attempts[0].text).toBe('run Saved.')
})

it.each(['`build=unknown`', '`build=latest`', '`build=1`', '`build=a` `build=a`'])(
  'preserves the observation without attributing %s to a build',
  (attrs) => {
    const { reading, record } = read([group, '- **Check** ' + attrs + ' [run](#run)', pass])
    expect(record.diagnostics.length).toBeGreaterThan(0)
    expect(reading.builds).toEqual([])
    expect(reading.cases[0].attempts[0].status).toBe('passed')
  },
)

it('does not pool repeated report links, conflicting group targets or arbitrary local headings', () => {
  const local = '- **Check** [Editor build A](#editor-build-a)'
  const { reading } = read([
    group,
    local,
    pass,
    local,
    pass,
    '- **Check** [Report](#report)',
    pass,
    group,
    '- **Check** `build=a` [run](#run)',
    pass,
    '- **Check** `build=b` [run](#run)',
    pass,
    '## Editor build A',
    '## Report',
  ])
  expect(reading.builds).toEqual([])
  expect(reading.cases[0].attempts).toHaveLength(5)
})

it('excludes superseded cases, invalid coverage and dispositions on passes', () => {
  const { record, reading } = read([
    group,
    check,
    pass,
    '  - `failed` `covers=file`',
    '    - **Disposition** `review=hold` `reset` `by=reviewer` `on=2001-03-13` [note](#note)',
    '- **Decision** `selected` `id=new` `replaces=save` Replace the behavior.',
    '  - **Case** `file` New expectation.',
    '### `patch` `for=new`',
    check,
    pass + ' `tool=test`',
    pass,
    '    - **Disposition** `review=hold` `reset` `by=reviewer` `on=2001-03-13` [note](#note)',
  ])
  expect(hasReviewHold(record)).toBe(false)
  expect(reading.cases).toMatchObject([
    { text: 'New expectation.', attempts: [{ dispositions: [] }] },
  ])
})

it('keeps the delivery target when a tool cites it again and scopes the hold to the original build', () => {
  const target = '[Editor build C](#editor-build-c)'
  const { record, reading } = read(
    [
      '### `baseline` `for=save`',
      '- **Check** [Original build](#original-build)',
      '  - `failed` `covers=file`',
      '    - **Disposition** `review=hold` `reset` `by=reviewer` `on=2001-03-13` [note](#note)',
      '- **Check** [Original build](#original-build)',
      '  - `passed` `tool=margin`',
      group,
      '- **Check** ' + target,
      pass,
      '- **Check** ' + target,
      '  - `passed` `tool=lint`',
      '## Original build',
      '## Editor build C',
    ],
    '- **Delivery** `fix` `ours` ' + target,
  )
  expect(record.diagnostics).toEqual([])
  expect(reading.currentBuild).toBe('section:#editor-build-c')
  expect(reading.cases[0].attempts[1].build).toBe(reading.currentBuild)
  expect(reading.cases[0].attempts[0].build).toBe('section:#original-build')
  expect(reading.cases[0].attempts[0].reviewHold).toBe(true)
  expect(reading.cases[0].reviewHold).toBe(false)
  expect(hasReviewHold(record)).toBe(false)
})

const preview = '[Editor preview A](#editor-preview-a)'
const delivery = '- **Delivery** `fix` `ours` ' + preview
const other = '[Editor preview B](#editor-preview-b)'
const headings = ['## Editor preview A', '## Editor preview B', '## Run log']

it('keeps the hold on the build when the failed run also links its log', () => {
  const { record, reading } = read(
    [
      group,
      '- **Check** ' + preview + ' with [log](#run-log)',
      '  - `failed` `covers=file`',
      '    - **Disposition** `review=hold` `reset` `by=reviewer` `on=2001-03-13` [log](#run-log)',
      '- **Check** ' + preview,
      pass,
      ...headings,
    ],
    delivery,
  )
  expect(record.diagnostics).toEqual([])
  expect(hasReviewHold(record)).toBe(true)
  expect(reading.cases[0].reviewHold).toBe(true)
  expect(reading.cases[0].attempts.map((a) => a.build)).toEqual([
    'section:#editor-preview-a',
    'section:#editor-preview-a',
  ])
})

it.each([false, true])('leaves competing builds unidentified (repeated link: %s)', (repeat) => {
  const { reading } = read(
    [
      group,
      '- **Check** ' + preview + ' and ' + other,
      pass,
      ...(repeat ? [group, '- **Check** ' + other, pass] : []),
      ...headings,
    ],
    delivery,
  )
  expect(reading.cases[0].attempts[0].build).toBeUndefined()
})

it.each([
  ['Retest on ' + other, 'section:#editor-preview-b'],
  ['Retest the save operation.', undefined],
  ['Compare ' + preview + ' and ' + other, undefined],
] as const)('keeps the earlier delivery separate from the instruction %s', (task, target) => {
  const { reading } = read(
    [group, '- **Check** ' + preview, pass, ...headings],
    delivery + '\n- **Next action** `now` ' + task,
  )
  expect(reading.currentBuild).toBe(target)
  expect(reading.cases[0].attempts[0].build).toBe('section:#editor-preview-a')
  expect(reading.builds.map((b) => b.id)).toContain('section:#editor-preview-a')
})

it('suppresses the disputed decision but preserves other scopes', () => {
  const { record, reading } = read([
    group,
    check,
    pass,
    '- **Decision** `selected` `id=first` `replaces=save` First.',
    '- **Decision** `selected` `id=second` `replaces=save` Second.',
    '- **Decision** `selected` `id=open` `scope=opening` Open.',
    '  - **Case** `opened` The file opens.',
  ])
  expect(record.diagnostics.map((d) => d.code)).toEqual([
    'competing-replacements',
    'competing-replacements',
  ])
  expect(reading.cases.map((c) => c.id)).toEqual(['opened'])
})

const runA = '- **Check** `build=a` [First](first.md)'
const result = pass + ' `id=original`'
const taskB = '- **Next action** `now` `build=b` Check Save on build B.'
const declareB = ['- **Reuse** `build=b`', '  - `covers=file` `from=original`']
const explanation = [
  '  - **Change** Only the header color changed.',
  '  - **Reason** The save operation uses the same code and inputs.',
]

it('keeps earlier attempts and reuse on their original decision when the case ID is reused', () => {
  const { reading, record } = read(
    [
      group,
      runA,
      result,
      group,
      ...declareB,
      ...explanation,
      group,
      '- **Check** `build=c` [Retry](retry.md)',
      '  - `failed` `covers=file`',
      '- **Decision** `selected` `id=new` `replaces=save` Replace the behavior.',
      '  - **Case** `file` New expectation.',
    ],
    taskB,
  )
  expect(record.diagnostics).toEqual([])
  expect(reading.previous?.cases).toMatchObject([
    {
      decisionId: 'save',
      id: 'file',
      attempts: [
        { status: 'passed', build: 'local:a' },
        { status: 'failed', build: 'local:c' },
      ],
      reuses: [{ target: 'local:b' }],
    },
  ])
  expect(reading.previous?.builds.map((build) => build.id)).toEqual([
    'local:a',
    'local:c',
    'local:b',
  ])
  expect(reading.builds.map((build) => build.id)).toEqual(['local:b'])
  expect(reading.cases).toMatchObject([{ decisionId: 'new', id: 'file', attempts: [], reuses: [] }])
  expect(progressFor(reading.cases, 'local:b')).toEqual({
    passed: 0,
    reused: 0,
    failed: 0,
    conflict: 0,
  })
})

it('reports a conflict only for matching explicit targets, phases and conditions', () => {
  const fail = '  - `failed` `covers=file`'
  const options = ['', 'a', 'b']
  for (const build of options)
    for (const retry of options)
      for (const first of options)
        for (const second of options) {
          const run = (name: string) =>
            '- **Check** ' + (name ? '`build=' + name + '` ' : '') + '[log](run.md)'
          const conditions = (name: string) => (name ? ' `conditions=' + name + '`' : '')
          const { record, reading } = read([
            group,
            run(build),
            fail + conditions(first),
            group,
            run(retry),
            pass + conditions(second),
          ])
          expect(reading.currentBuild).toBeUndefined()
          expect(hasConflict(record)).toBe(
            Boolean(build && build === retry && first && first === second),
          )
        }
  const { record } = read([
    group,
    runA,
    fail + ' `conditions=same`',
    '### `integrated` `for=save`',
    runA,
    pass + ' `conditions=same`',
  ])
  expect(hasConflict(record)).toBe(false)
})

it('credits explicit reuse once, leaving the source in its original build', () => {
  const body = [group, runA, result, group, ...declareB, ...explanation]
  const { record, reading } = read(body, taskB)
  expect(record.diagnostics).toEqual([])
  expect(reading.currentBuild).toBe('local:b')
  expect(reading.cases[0].attempts).toHaveLength(1)
  expect(reading.cases[0].reuses[0].sourceLine).toBe(reading.cases[0].attempts[0].line)
  expect(progressFor(reading.cases, 'local:b')).toEqual({
    passed: 0,
    reused: 1,
    failed: 0,
    conflict: 0,
  })
  expect(progressFor(reading.cases, 'local:a')).toEqual({
    passed: 1,
    reused: 0,
    failed: 0,
    conflict: 0,
  })
  const rerun = read([...body, '- **Check** `build=b` [Rerun](rerun.md)', pass], taskB)
  expect(progressFor(rerun.reading.cases, 'local:b')).toEqual({
    passed: 1,
    reused: 0,
    failed: 0,
    conflict: 0,
  })
})

it('keeps unsupported declarations out of counts while retaining observations', () => {
  const body = [group, runA, result, group, ...declareB, ...explanation]
  for (const input of [
    [group, runA, pass, group, ...declareB, ...explanation],
    [group, runA, result, result, group, ...declareB, ...explanation],
    [group, runA, result, group, ...declareB],
    [group, runA, result, group, ...declareB, '  - Still valid.'],
    [...body, group, '- **Reuse** `build=c`', '  - `covers=file` `from=b`', ...explanation],
  ]) {
    const { reading } = read(input, taskB)
    expect(reading.cases[0].attempts[0].status).toBe('passed')
    expect(
      progressFor(reading.cases, input.length > body.length ? 'local:c' : 'local:b').reused,
    ).toBe(0)
  }
})

it('preserves two independent case counts through reuse, a rerun and a missing basis', () => {
  const setup = [
    ...['one', 'two', 'three', 'four'].map((id) => '  - **Case** `' + id + '` Saved.'),
    group,
    runA,
    '  - `passed` `covers=one,two` `id=both`',
    group,
    '- **Check** `build=b` [B](b.md)',
    '  - `passed` `covers=three,four`',
    '- **Reuse** `build=b`',
    '  - `covers=one` `from=both`',
    ...explanation,
    '- **Reuse** `build=b`',
    '  - `covers=two` `from=both`',
  ]
  const rerun = ['- **Check** `build=b` [Rerun](retry.md)', '  - `passed` `covers=one`']
  function count(body: string[]) {
    const { reading } = read(body, taskB)
    expect(reading.cases).toHaveLength(5)
    return progressFor(reading.cases, 'local:b')
  }
  expect(count([...setup, ...explanation])).toEqual({
    passed: 2,
    reused: 2,
    failed: 0,
    conflict: 0,
  })
  expect(count([...setup, ...explanation, ...rerun])).toEqual({
    passed: 3,
    reused: 1,
    failed: 0,
    conflict: 0,
  })
  expect(count([...setup, ...rerun])).toEqual({ passed: 3, reused: 0, failed: 0, conflict: 0 })
})

it('keeps an inline basis when it includes an optional section link', () => {
  const { reading } = read(
    [
      group,
      runA,
      result,
      group,
      ...declareB,
      explanation[0],
      explanation[1] + ' [Original](#original)',
    ],
    taskB,
  )
  expect(progressFor(reading.cases, 'local:b').reused).toBe(1)
})

it('keeps the immediate build separate from a conditional retest', () => {
  const later =
    '- **Next action** `after-merge` Retest after [merge](https://github.com/org/editor/pull/1).'
  const linked = '- **Next action** `now` Retest on ' + other
  expect(read(headings, [delivery, later, linked].join('\n')).reading.currentBuild).toBe(
    'section:#editor-preview-b',
  )
  expect(read(headings, [delivery, later].join('\n')).reading.currentBuild).toBeUndefined()
  for (const actions of [
    [taskB, later],
    [later, taskB],
  ]) {
    const { reading } = read([group, runA, result], actions.join('\n'))
    expect(reading.currentBuild).toBe('local:b')
    expect(progressFor(reading.cases, 'local:b').passed).toBe(0)
  }
  expect(
    read([group, runA, result], taskB + '\n- **Next action** `now` `build=c` Verify.').reading
      .currentBuild,
  ).toBeUndefined()
})

it('does not use link labels as a change or reason', () => {
  for (const basis of [
    ['  - **Change** [Change](missing.md#change)', '  - **Reason** [Reason](missing.md#reason)'],
    [explanation[0], '  - **Reason** https://example.com/missing'],
    [explanation[0], '  - **Reason** *[Reason](missing.md)*.'],
    ['  - **Change** [Change](missing.md)', explanation[1]],
  ]) {
    const { reading } = read([group, runA, result, group, ...declareB, ...basis], taskB)
    expect(progressFor(reading.cases, 'local:b').reused).toBe(0)
  }
})

it('keeps conflicting ID declarations ambiguous even on a malformed result', () => {
  for (const ids of ['`id=original` `id=other`', '`id=other` `id=original`']) {
    const { reading } = read(
      [
        group,
        runA,
        result,
        group,
        '- **Check** `build=c` [C](c.md)',
        pass + ' ' + ids,
        group,
        ...declareB,
        ...explanation,
      ],
      taskB,
    )
    expect(reading.cases[0].attempts).toHaveLength(2)
    expect(progressFor(reading.cases, 'local:b').reused).toBe(0)
  }
})
