import { expect, it } from 'vitest'
import type { HomeItem, HomeView, Sort } from './homeItems'
import { homeRows, visibleSteps, defaults, overviewRows } from './homeItems'
const labels = {
  decisionPending: 'Decision pending',
  reviewHold: 'Review on hold',
  conflict: 'Conflict',
}

function item(id: string, level: string, date: string, chosen = true): HomeItem {
  return {
    project: { projectId: id, path: id, label: id, recordCount: 1 },
    record: {
      recordRef: id,
      number: '001',
      title: 'Calendar',
      type: 'finding',
      assessment: 'confirmed',
      decisionPending: true,
      reviewHold: true,
      lifecycle: 'active',
      work: {
        date,
        now: ['Fix the header', 'Trace scroll', 'Log scroll'],
        waiting: ['Publish'],
        verification: '',
        progress: '',
        delivery: '',
        deliveryLinks: [],
        attention: [],
        stepIds: {},
        lines: { actions: [3, 4, 5], attention: [], waiting: [6] },
        priority: level ? { level, chosen } : undefined,
      },
    },
  }
}
const rows = [
  item('A', 'P1', '2025-01-01'),
  item('B', 'P1', '2025-01-07', false),
  item('C', 'P1', '2025-01-03'),
  item('D', 'P0', '2025-01-02', false),
  item('E', '', '2025-01-05'),
  item('F', 'High', '2025-01-06'),
]
function order(view: HomeView, sort: Sort = defaults[view]) {
  return homeRows(rows, view, sort, [], '', '', labels)
    .map((i) => i.project.label)
    .join('')
}
it('reverses only the comparable levels and preserves status, date and unknown groups', () => {
  expect(order('actions')).toBe('DCABFE')
  expect(order('actions', { field: 'priority', reverse: true })).toBe('CABDFE')
  expect(order('attention')).toBe('BFECDA')
})
it('filters projects and reasons without admitting archived rows or searching the other view', () => {
  const archived = item('Z', 'P0', '2025-01-09')
  archived.record.lifecycle = 'archived'
  const all = [...rows, archived]
  expect(
    homeRows(all, 'attention', defaults.attention, [], 'reviewHold', 'scroll', labels),
  ).toEqual([])
  expect(homeRows(all, 'attention', defaults.attention, [], 'conflict', '', labels)).toEqual([])
  expect(homeRows(all, 'actions', defaults.actions, [], '', 'publish', labels)).toEqual([])
  expect(homeRows(all, 'actions', defaults.actions, ['B', 'D', 'Z'], '', 'scroll', labels)).toEqual(
    [rows[3], rows[1]],
  )
})
it('returns all matching steps in source order and supports expansion during a search', () => {
  const lines = ['one', 'Update scroll', 'Update scroll'].map((text, i) => ({ text, line: i + 5 }))
  expect(visibleSteps(lines, '', false)).toEqual([lines[0]])
  expect(visibleSteps(lines, 'scroll', false)).toEqual(lines.slice(1))
  expect(visibleSteps(lines, 'scroll', true)).toEqual(lines)
})

it('keeps chosen custom priorities first for the same label in either direction', () => {
  const chosen = item('Calendar', 'High', '2025-01-01')
  const suggested = item('Calendar', 'High', '2025-01-02', false)
  suggested.record.recordRef = 'second'
  for (const reverse of [false, true]) {
    for (const view of ['actions', 'attention'] as const) {
      expect(
        homeRows([suggested, chosen], view, { field: 'priority', reverse }, [], '', '', labels),
      ).toEqual([chosen, suggested])
    }
  }
})
it('keeps Overview limits and order independent of Home choices', () => {
  const items = Array.from({ length: 32 }, (_, i) =>
    item(String(i), i ? 'P2' : 'P1', i ? '2025-02-01' : '2025-01-01'),
  )
  for (const group of ['actions', 'attention', 'waiting'] as const) {
    const limit = group === 'actions' ? 10 : 5
    const result = overviewRows(items, group, false)
    expect(result.total).toBe(32)
    expect(result.rows).toHaveLength(limit)
    expect(result.remaining).toBe(32 - limit)
    expect(result.rows[0]).toBe(items[group === 'actions' ? 0 : 1])
    expect(overviewRows(items, group, true).rows).toHaveLength(32)
    expect(overviewRows(items.slice(0, limit), group, false).remaining).toBe(0)
  }
})
