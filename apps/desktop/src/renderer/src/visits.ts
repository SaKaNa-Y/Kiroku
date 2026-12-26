import type { EvidenceCitation, RecordSummary } from '../../shared/bridge'
export interface Visit {
  record: RecordSummary
  slots: Map<string, unknown>
  evidence: boolean
  location: string
}
export interface HistoryPath {
  visits: Visit[]
  path: Visit[]
  cursor: number
}
export function emptyPath(): HistoryPath {
  return { visits: [], path: [], cursor: -1 }
}
export function revisit(history: HistoryPath, visit: Visit): HistoryPath {
  const cursor = history.path.indexOf(visit)
  if (cursor >= 0) return { ...history, cursor }
  const path = [...history.path.slice(0, history.cursor + 1), visit]
  return { ...history, path, cursor: path.length - 1 }
}
export function enter(history: HistoryPath, record: RecordSummary) {
  const current = history.path[history.cursor]?.record
  if (
    current &&
    (record.uuid ? record.uuid === current.uuid : record.recordRef === current.recordRef)
  )
    return history
  return startVisit(history, record)
}

export function startVisit(history: HistoryPath, record: RecordSummary) {
  const visit: Visit = { record, slots: new Map(), evidence: false, location: '' }
  return revisit({ ...history, visits: [...history.visits, visit] }, visit)
}

export function evidenceName(visit: Visit) {
  const selected = visit.slots.get('citation') as EvidenceCitation | undefined
  if (!selected || visit.slots.get('whole')) return selected?.name
  const heading = visit.slots.get('heading') as { citationId: string; title: string } | undefined
  return heading?.citationId === selected.citationId
    ? heading.title
    : selected.label || selected.name
}
