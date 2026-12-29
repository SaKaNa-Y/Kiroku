import { expect, it } from 'vitest'
import { parseRecord, resolveInventory } from '@kiroku/records'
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
  const links = recordLinks(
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
