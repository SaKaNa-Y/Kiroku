import { expect, it } from 'vitest'
import { resolveInventory } from './inventory'
import { parseRecord } from './parser'
import { hasReviewHold, projectReading } from './reading'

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
