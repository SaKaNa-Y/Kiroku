import { expect, it } from 'vitest'
import type { RecordSummary } from '../../shared/bridge'
import { defaults, listRows } from './recordList'
const active: RecordSummary = {
  recordRef: 'a',
  number: '010',
  type: 'finding',
  assessment: 'confirmed',
  lifecycle: 'active',
  reviewHold: true,
  decisionPending: false,
  conflict: true,
}
const archived: RecordSummary = {
  ...active,
  recordRef: 'b',
  number: '002',
  type: 'improvement',
  lifecycle: 'archived',
  archiveOutcome: 'partial',
}
const items = [archived, active]
it('suspends archive outcomes during active browsing and restores them for all', () => {
  const state = { ...defaults('records'), outcome: ['partial'] }
  expect(listRows(items, state)).toEqual([active])
  expect(listRows(items, { ...state, lifecycle: 'all' })).toEqual([archived])
  expect(listRows(items, { ...state, lifecycle: 'all', outcome: [] })).toEqual([active, archived])
})
it('combines filters without duplicating matches', () => {
  const state = { ...defaults('findings'), indicators: ['reviewHold', 'conflict'] }
  const held = { ...active, recordRef: 'c', number: '009', conflict: false }
  const conflicting = { ...active, recordRef: 'd', number: '008', reviewHold: false }
  expect(listRows([...items, held, conflicting], state)).toEqual([active, held, conflicting])
  expect(listRows(items, { ...state, assessment: ['proposed'] })).toEqual([])
  expect(listRows(items, defaults('archive'))).toEqual([archived])
})
