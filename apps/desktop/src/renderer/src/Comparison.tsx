import { createContext, useCallback, useState } from 'react'
import type { EvidenceCitation, EvidencePreview, RecordDetail } from '../../shared/bridge'

export function hasPassage(citation: EvidenceCitation, preview?: EvidencePreview | null) {
  return (
    !!preview &&
    'text' in preview &&
    !!preview.text.trim() &&
    (!citation.fragment || (preview.kind === 'markdown' && !!preview.heading))
  )
}

// Only the evidence reader can confirm that a citation actually opened.
// Keep that observation within this record view. A refresh assigns new IDs.
export const ComparisonRead = createContext<(id: string, available: boolean) => void>(() => {})

export function useComparisons(detail: RecordDetail) {
  const [seen, setSeen] = useState<ReadonlySet<string>>(() => new Set())
  const observe = useCallback((id: string, available: boolean) => {
    setSeen((old) => {
      if (old.has(id) === available) return old
      const next = new Set(old)
      if (available) next.add(id)
      else next.delete(id)
      return next
    })
  }, [])
  const { reading } = detail
  if (!seen.size) return { observe, reading }
  const cases = reading.cases.map((row) => ({
    ...row,
    reuses: row.reuses.map((item) =>
      item.pending && seen.has(item.citationIds[0]) ? { ...item, pending: false } : item,
    ),
  }))
  return { observe, reading: { ...reading, cases } }
}
