import { createContext, useCallback, useContext, useState, type ReactNode } from 'react'
import type {
  EvidenceCitation,
  EvidencePreview,
  RecordDetail,
  VerificationCase,
} from '../../shared/bridge'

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

function useComparisonState() {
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
  return { seen, observe }
}

// Citation IDs are unique per collection view. Keep them while cards move
// between layouts, and discard them when the collection is scanned again.
const Shared = createContext<ReturnType<typeof useComparisonState> | null>(null)

export function ComparisonScope({ children }: { children: ReactNode }) {
  const state = useComparisonState()
  return <Shared.Provider value={state}>{children}</Shared.Provider>
}

export function useComparisons(detail: RecordDetail) {
  const local = useComparisonState()
  const { seen, observe } = useContext(Shared) ?? local
  const { reading } = detail
  if (!seen.size) return { observe, reading }
  const confirmed = (cases: VerificationCase[]) =>
    cases.map((row) => ({
      ...row,
      reuses: row.reuses.map((item) =>
        item.pending && seen.has(item.citationIds[0]) ? { ...item, pending: false } : item,
      ),
    }))
  const previous = reading.previous
  return {
    observe,
    reading: {
      ...reading,
      cases: confirmed(reading.cases),
      previous: previous && { ...previous, cases: confirmed(previous.cases) },
    },
  }
}
