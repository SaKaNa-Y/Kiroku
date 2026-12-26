import { expect, it } from 'vitest'
import { emptyPath, enter, revisit } from './visits'
import type { RecordSummary } from '../../shared/bridge'
function row(id: string): RecordSummary {
  return {
    recordRef: id,
    uuid: id,
    number: id,
    assessment: 'unknown',
    type: 'finding',
    reviewHold: false,
    decisionPending: false,
    lifecycle: 'active',
  }
}
it('keeps discarded forward entries and makes the previous stop reachable', () => {
  const original = enter(enter(emptyPath(), row('2')), row('4'))
  const back = revisit(original, original.visits[0])
  expect(enter(back, row('2'))).toBe(back)
  const branch = enter(back, row('3'))
  expect(branch.path.map((v) => v.record.number)).toEqual(['2', '3'])
  const restored = revisit(branch, original.visits[1])
  expect(restored.visits).toHaveLength(3)
  expect(restored.path[restored.cursor - 1]).toBe(branch.visits[2])
  expect(restored.path[restored.cursor]).toBe(original.visits[1])
})
it('stores independent positions on a repeated visit', () => {
  const first = enter(emptyPath(), row('2'))
  first.visits[0].location = 'Review note'
  const next = enter(enter(first, row('3')), row('2'))
  expect(next.visits.map((v) => v.location)).toEqual(['Review note', '', ''])
})
