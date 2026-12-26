import type { RecordSummary } from '../../shared/bridge'
import type { Pin } from './progressPins'

export type TableFilters = {
  type: string[]
  assessment: string[]
  indicators: string[]
  pinned: boolean
}

export type TableState = {
  query: string
  sort: 'number' | 'title' | 'date'
  descending: boolean
  filters: TableFilters
}

export const defaultState: TableState = {
  query: '',
  sort: 'number',
  descending: true,
  filters: { type: [], assessment: [], indicators: [], pinned: false },
}

export function indicators(record: RecordSummary) {
  return (['decisionPending', 'reviewHold', 'conflict'] as const).filter((i) => record[i])
}

export function matchesFilters(row: RecordSummary, filters: TableFilters, pinned: boolean) {
  return (
    (!filters.pinned || pinned) &&
    (!filters.type.length || filters.type.includes(row.type)) &&
    (!filters.assessment.length || filters.assessment.includes(row.assessment)) &&
    (!filters.indicators.length || indicators(row).some((i) => filters.indicators.includes(i)))
  )
}

export function compareRows(a: RecordSummary, b: RecordSummary, state: TableState) {
  const direction = state.descending ? -1 : 1
  if (state.sort === 'title') return direction * (a.title ?? '').localeCompare(b.title ?? '')
  if (state.sort === 'date') {
    if (!a.work?.date || !b.work?.date) return Number(!!b.work?.date) - Number(!!a.work?.date)
    return direction * a.work.date.localeCompare(b.work.date)
  }
  return direction * a.number.localeCompare(b.number, undefined, { numeric: true })
}

// Check the complete source before filtering. A pin follows a move across projects,
// but a recycled display number or duplicate UUID must never inherit it.
export function unavailablePins(pins: Map<string, Pin>, rows: RecordSummary[]) {
  const found = new Set(rows.filter((r) => !r.duplicateUuid).map((r) => r.uuid))
  return [...pins.values()].filter((pin) => !found.has(pin.uuid))
}
