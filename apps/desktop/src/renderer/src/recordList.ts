import type { RecordSummary } from '../../shared/bridge'

export const fields = {
  type: ['finding', 'improvement', 'exploration', 'unknown'],
  assessment: ['confirmed', 'suspected', 'proposed', 'disproved', 'unknown'],
  indicators: ['decisionPending', 'reviewHold', 'conflict'],
  outcome: ['resolved', 'unresolved', 'partial', 'unknown'],
} as const
export type Field = keyof typeof fields
export interface ListState extends Record<Field, string[]> {
  lifecycle: 'active' | 'archived' | 'all'
  order: 'number' | 'date' | 'title'
  query: string
  relevance: boolean
  before?: Pick<ListState, 'order' | 'descending'>
  descending: boolean
}
export function defaults(folder: string): ListState {
  return {
    lifecycle: folder === 'archive' ? 'archived' : 'active',
    type: folder === 'records' || folder === 'archive' ? [] : [folder.slice(0, -1)],
    assessment: [],
    indicators: [],
    outcome: [],
    order: 'number',
    query: '',
    relevance: false,
    descending: true,
  }
}
export function listRows(items: RecordSummary[], state: ListState) {
  const { type, assessment, lifecycle, indicators, outcome, order, descending } = state
  return items
    .filter(
      (r) =>
        (lifecycle === 'all' || lifecycle === r.lifecycle) &&
        (!type.length || type.includes(r.type)) &&
        (!assessment.length || assessment.includes(r.assessment)) &&
        (!indicators.length || fields.indicators.some((i) => indicators.includes(i) && r[i])) &&
        (lifecycle === 'active' ||
          !outcome.length ||
          (r.lifecycle === 'archived' && outcome.includes(r.archiveOutcome ?? 'unknown'))),
    )
    .sort((a, b) => {
      const left = order === 'date' ? a.work?.date : a[order]
      const right = order === 'date' ? b.work?.date : b[order]
      if (!left || !right) return Number(!!right) - Number(!!left)
      return (
        left.localeCompare(right, undefined, { numeric: order === 'number' }) *
        (descending ? -1 : 1)
      )
    })
}
