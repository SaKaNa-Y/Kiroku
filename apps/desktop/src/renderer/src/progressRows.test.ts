import type { RecordSummary } from '../../shared/bridge'
import { compareRows, defaultState, matchesFilters, unavailablePins } from './progressRows'
import { expect, it } from 'vitest'

const base: RecordSummary = {
  number: '004',
  type: 'improvement',
  lifecycle: 'active',
  uuid: 'a',
  recordRef: 'r',
  assessment: 'proposed',
  decisionPending: true,
  reviewHold: false,
}

it('combines choices within fields and requires all selected fields', () => {
  const filters = {
    type: ['improvement', 'finding'],
    assessment: ['proposed'],
    indicators: ['conflict', 'decisionPending'],
    pinned: true,
  }
  expect(matchesFilters(base, filters, true)).toBe(true)
  expect(matchesFilters(base, filters, false)).toBe(false)
  expect(matchesFilters({ ...base, assessment: 'confirmed' }, filters, true)).toBe(false)
  expect(matchesFilters({ ...base, decisionPending: false }, filters, true)).toBe(false)
})

it('uses numeric record order and puts unknown dates last in both directions', () => {
  const other = {
    ...base,
    number: '10',
    work: {
      priority: undefined,
      attention: [],
      stepIds: {},
      lines: { actions: [], attention: [], waiting: [] },
      date: '2001-03-17',
      progress: '',
      verification: '',
      delivery: '',
      deliveryLinks: [],
      now: [],
      waiting: [],
    },
  }
  expect(compareRows(base, other, defaultState)).toBeGreaterThan(0)
  for (const descending of [true, false])
    expect(compareRows(base, other, { ...defaultState, sort: 'date', descending })).toBeGreaterThan(
      0,
    )
})

it('keeps a pin on archive or move and refuses to bind to a replacement', () => {
  const pin = { uuid: 'a', projectId: 'p', number: '004' }
  const pins = new Map([['a', pin]])
  expect(unavailablePins(pins, [{ ...base, lifecycle: 'archived', number: '102' }])).toEqual([])
  expect(unavailablePins(pins, [{ ...base, uuid: 'b' }])).toEqual([pin])
  expect(unavailablePins(pins, [{ ...base, uuid: undefined, duplicateUuid: 'a' }])).toEqual([pin])
})
