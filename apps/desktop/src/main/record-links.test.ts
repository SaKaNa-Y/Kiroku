import { expect, it } from 'vitest'
import { parseRecord, resolveInventory } from '@kiroku/records'
import { projectOutline } from '../shared/records/outline'
import { recordLinks } from './record-links'

function input(recordRef: string, rows: string[]) {
  return parseRecord({
    recordRef,
    number: '008',
    directory: 'findings',
    text: [
      '# Transfer',
      '## Current summary',
      '- **Assessment** `confirmed` Test a route.',
      ...rows,
    ].join('\n'),
  })
}

it('groups all explicit roles by record identity and keeps each merge requirement', () => {
  const url = 'https://github.com/demo/Transit/pull/81'
  const first = input('planner-8', [
    '- **Delivery** `fix` `ours` [Change](' + url + ')',
    '- **Delivery** `reference` `external` [Source](' + url + ')',
    '- **Next action** `after-merge` Retest with [other](https://github.com/demo/transit/pull/86).',
  ])
  const second = input('map-8', ['- **Delivery** `reproduction` `ours` [Repro](' + url + ')'])
  const mention = input('mentioned', ['See [earlier work](' + url + ')'])
  const { recordLinks: links } = recordLinks(
    resolveInventory('sample', [
      { projectId: 'planner', records: [first] },
      { projectId: 'map', records: [second, mention] },
    ]),
  )
  expect(
    links
      .filter((link) => link.target === 81)
      .map((link) => [link.projectId, link.number, link.roles.map((r) => r.role)]),
  ).toEqual([
    ['planner', '008', ['fix', 'reference', 'wait']],
    ['map', '008', ['reproduction']],
  ])
  expect(links.find((link) => link.target === 86)?.roles).toEqual([{ role: 'wait', line: 6 }])
})

it('reports missing, ambiguous and inaccessible targets without guessing a merge condition', () => {
  const fix = '- **Delivery** `fix` `ours` [Change](https://github.com/demo/transit/pull/81)'
  const wait = '- **Next action** `after-merge` Check the result.'
  const records = [
    input('local-only', [wait]),
    input('missing', [fix.replace('`fix`', '`reference`'), wait]),
    input('ambiguous', [fix, fix.replace('81', '82'), wait]),
    input('other', [
      fix,
      wait + ' Also wait for [station](https://git.example.org/demo/trains/pull/18).',
    ]),
  ]
  const { recordLinks: links, unresolvedTargets } = recordLinks(
    resolveInventory('sample', [{ projectId: 'planner', records }]),
  )
  expect(unresolvedTargets).toEqual([
    { recordRef: 'missing', line: 5, reason: 'missing-fix' },
    { recordRef: 'ambiguous', line: 6, reason: 'ambiguous-fixes' },
    { recordRef: 'other', line: 5, reason: 'unavailable-target' },
  ])
  expect(
    links
      .filter((link) => link.roles.some((item) => item.role === 'wait'))
      .map((link) => [link.recordRef, link.target]),
  ).toEqual([['other', 81]])
})

it.each(['/files', '/changes', '#issuecomment-71', '/checks?check_run_id=42'])(
  'resolves the delivery tab %s without turning a second citation into the same action',
  (suffix) => {
    const url = 'https://github.com/demo/Transit/pull/81' + suffix
    const entry = input('planner-8', [
      '- **Delivery** `fix` `ours` [Change](' +
        url +
        ') and [other](https://github.com/demo/transit/issues/82).',
    ])
    const { recordLinks: links } = recordLinks(
      resolveInventory('sample', [{ projectId: 'planner', records: [entry] }]),
    )
    expect(projectOutline(entry, links).connections.map((link) => [link.url, link.target])).toEqual(
      [
        [url, 'https://github.com/demo/transit/pull/81'],
        ['https://github.com/demo/transit/issues/82', undefined],
      ],
    )
  },
)
