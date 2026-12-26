import { expect, it } from 'vitest'
import { parseRecord } from '@kiroku/records'
import { projectOutline, actionGroups, actionPreview } from './outline'

it('keeps duplicate destinations attached to the purpose of each occurrence', () => {
  const text = [
    '# Map',
    '## Current summary',
    '- **Assessment** `proposed` [Sample](trip.md#page)',
    '- **Delivery** `fix` `ours` [Label](#label) in the [sample](trip.md#page).',
    '## Undated',
    '### `patch` `for=label`',
    '- **Check** [Check](trip.md#page)',
    '  - `failed` `covers=label`',
    '    - **Disposition** `review=hold` `label` `by=reader` `on=2001-03-13` [Reason](trip.md#page)',
  ].join('\n')
  const facts = parseRecord({ text, number: '004', directory: 'improvements', recordRef: 'sample' })
  const outline = projectOutline(facts)
  expect(
    facts.links
      .filter((link) => link.url === 'trip.md#page')
      .map((link) => outline.purposes[link.at.start]),
  ).toEqual(['background', 'implementation', 'verification', 'reviewEvidence'])
})

it('keeps independent previews in author order, includes a later target and omits invalid steps', () => {
  const actions = Array.from({ length: 11 }, (_, i) => ({
    text: String(i),
    line: i,
    when: i % 2 ? 'after-merge' : 'now',
  }))
  const { now, waiting } = actionGroups(
    [...actions, { text: 'not confirmed', line: 11, when: undefined }],
    false,
  )
  expect(now.map((step) => step.line)).toEqual([0, 2, 4, 6, 8, 10])
  expect(actionPreview(now, 10).map((step) => step.line)).toEqual([0, 2, 4, 10])
  expect(actionPreview(waiting, 10).map((step) => step.line)).toEqual([1, 3, 5, 7])
  expect(actionPreview(now.slice(0, 4))).toEqual(now.slice(0, 4))
  expect(actionGroups(actions, true)).toEqual({ now: [], waiting: [] })
})

it('keeps local delivery targets separate from evidence on a continuation line', () => {
  const text = [
    '# Print',
    '## Current summary',
    '- **Delivery** `fix` `ours` [Header](#header) uses',
    '  [an example](sample.md).',
    '## Header',
    'A local change.',
  ].join('\n')
  const facts = parseRecord({ text, number: '004', directory: 'improvements', recordRef: 'print' })
  const outline = projectOutline(facts)
  expect(outline.localTargets).toEqual([{ fragment: 'header', line: 3, label: 'Header' }])
  expect(outline.owners[text.indexOf('[an example]')]).toBe(3)
})

it('groups an introductory link and nested options under the sections that display them', () => {
  const text = [
    '# Map',
    '[Intro](intro.md)',
    '## Current summary',
    '- **Options**',
    '  - [Sample](sample.md)',
    '## Undated',
    '[Report](report.md)',
  ].join('\n')
  const facts = parseRecord({
    text,
    number: '005',
    directory: 'improvements',
    recordRef: 'options',
  })
  const outline = projectOutline(facts)
  expect(facts.links.map((link) => outline.purposes[link.at.start])).toEqual([
    'background',
    'decisions',
    'history',
  ])
})
