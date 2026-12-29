import { it, expect } from 'vitest'
import { arrive, initialVisits } from './visits'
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
