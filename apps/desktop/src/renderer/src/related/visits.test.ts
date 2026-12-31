import { it, expect } from 'vitest'
import { arrive, dropRecord, initialVisits } from './visits'
it('retraces record and stack visits without discarding their distinct positions', () => {
  const first = arrive(initialVisits, 'I_27')
  const second = arrive(first, 'P_81', {
    to: 'link',
    from: { top: 43, anchor: 'C_7' },
  })
  const third = arrive(second, 'P_81', { to: 'link', from: { top: 55 }, record: 'planner-ID' })
  expect(third.items[2].record).toBe('planner-ID')
  const back = arrive(third, 'P_81', { to: 1, from: { top: 64 } })
  expect(back.items[1]).toMatchObject({ position: { top: 55 } })
  expect(back.items[1].record).toBeUndefined()
  const forward = arrive(back, 'P_81', { to: 2, from: { top: 56 } })
  expect(forward.items[2]).toMatchObject({ record: 'planner-ID', position: { top: 64 } })
  expect(forward.items[0].position?.anchor).toBe('C_7')
  const fallback = dropRecord(forward, 'planner-ID')
  expect(fallback.index).toBe(1)
  expect(fallback.items).toHaveLength(2)
  expect(fallback.items[1].position).toEqual({ top: 56 })
  expect(dropRecord(back, 'planner-ID')).toBe(back)
})
it('preserves repeat visits and each manual reading preference when going back and taking a new path', () => {
  const first = arrive(initialVisits, 'P_81')
  const from = { top: 20, anchor: 'first', reply: { id: 'first', level: 'closed' as const } }
  const second = arrive(first, 'P_86', { to: 'link', from })
  const third = arrive(second, 'P_81', { to: 'link', from: { top: 400 } })
  const repeated = arrive(third, 'I_27', { to: 'link', from: { top: 2, anchor: 'last' } })
  expect(repeated.items.map((x) => x.id)).toEqual(['P_81', 'P_86', 'P_81', 'I_27'])
  const returned = arrive(repeated, 'P_81', { to: 0, from: { top: 0 } })
  expect(returned.items[0].position).toEqual(from)
  expect(returned.items[2].position?.anchor).toBe('last')
  const rerouted = arrive(returned, 'P_92', { to: 'link', from })
  expect(rerouted.items.map((x) => x.id)).toEqual(['P_81', 'P_92'])
  expect(arrive(rerouted, 'P_92')).toBe(rerouted)
  expect(arrive(rerouted, 'I_27').items).toEqual([{ id: 'I_27' }])
})
