import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { RecordSummary } from '../../shared/bridge'
import { searchRecords, type Excerpt, type PassageLocation } from './search'
import { listRows, type ListState } from './recordList'

type Corpus = Map<RecordSummary, RecordSummary & { searchText: string }>
export function useProjectSearch(items: RecordSummary[], viewId: string, state: ListState) {
  const [index, setIndex] = useState<{ items: RecordSummary[]; data: Corpus }>()
  const searching = !!state.query.trim()
  const data = index?.items === items ? index.data : undefined
  useEffect(() => {
    if (!searching || data || !items.length) return
    let active = true
    const corpus: Corpus = new Map()
    async function load() {
      for (const record of items) {
        if (!active) return
        const reply = await window.kiroku.getRecord({ viewId, recordRef: record.recordRef })
        if (reply.status === 'ok') corpus.set(record, { ...record, searchText: reply.data.text })
      }
      if (active) setIndex({ items, data: corpus })
    }
    void load()
    return () => {
      active = false
    }
  }, [searching, items, viewId, data])
  const ordered = listRows(items, state)
  const excerpts = new Map<string, Excerpt[]>()
  if (!searching) return { rows: ordered, excerpts }
  if (!data) return { rows: [] as RecordSummary[], excerpts, loading: items.length > 0 }
  const matches = searchRecords(
    ordered.map((r) => data.get(r) ?? r),
    state.query,
  )
  const originals = new Map(ordered.map((r) => [r.recordRef, r]))
  for (const hit of matches) excerpts.set(hit.record.recordRef, hit.excerpts)
  return {
    rows: state.relevance
      ? matches.map((hit) => originals.get(hit.record.recordRef)!)
      : ordered.filter((r) => excerpts.has(r.recordRef)),
    excerpts,
    incomplete: data.size !== items.length,
  }
}

export function Excerpts({
  blocks,
  open,
}: {
  blocks: Excerpt[]
  open: (location: PassageLocation) => void
}) {
  const { t } = useTranslation()
  const [expanded, setExpanded] = useState(false)
  return (
    <div className="excerpts">
      {blocks.slice(0, expanded ? undefined : 2).map((b) => (
        <button
          key={b.cellOffset === undefined ? b.line : `cell-${b.cellOffset}`}
          onClick={() => open(b)}
        >
          <strong>{b.label}</strong>
          {b.text}
        </button>
      ))}
      {blocks.length > 2 && (
        <button aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
          {expanded ? t('projectQuery.less') : t('projectQuery.more', { total: blocks.length - 2 })}
        </button>
      )}
    </div>
  )
}
