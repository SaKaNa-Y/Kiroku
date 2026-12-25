import { createContext, useContext, useState, useEffect, useRef, useSyncExternalStore } from 'react'
import { useTranslation } from 'react-i18next'
import { panes } from './panes'
import './divider.css'

import type { ReaderLayout as Layout } from '../../shared/bridge'

// The workspace outlives individual projects. Store only explicit changes here.
export function useReaderLayout() {
  const [beforeMenu, setBeforeMenu] = useState<HTMLDivElement | null>(null)
  const [beforeRefresh, setBeforeRefresh] = useState<HTMLDivElement | null>(null)
  const [saved, setSaved] = useState<Layout>({
    sidebar: panes.sidebar.initial,
    results: panes.results.initial,
    collapsed: false,
  })
  const [files, setFiles] = useState(panes.files.initial)
  const [hidden, setHidden] = useState(false)
  const changed = useRef(false)
  useEffect(() => {
    let current = true
    void window.kiroku
      .getLayout()
      .then((layout) => {
        if (current && !changed.current && layout.status === 'ok') setSaved(layout.data)
      })
      .catch(() => {
        /* Use the default layout for this session. */
      })
    return () => {
      current = false
    }
  }, [])
  function change(next: Partial<Layout>, commit = true) {
    changed.current = true
    const layout = { ...saved, ...next }
    setSaved(layout)
    if (commit)
      void window.kiroku.saveLayout(layout).catch(() => {
        /* Retain the adjustment for this session. */
      })
  }
  return {
    saved,
    change,
    files,
    setFiles,
    hidden,
    setHidden,
    beforeMenu,
    beforeRefresh,
    setBeforeMenu,
    setBeforeRefresh,
  }
}

export const LayoutContext = createContext<ReturnType<typeof useReaderLayout> | null>(null)

export function useLayout() {
  const layout = useContext(LayoutContext)
  if (!layout) throw new Error('Missing reader layout')
  return layout
}

function subscribe(update: () => void) {
  window.addEventListener('resize', update)
  return () => window.removeEventListener('resize', update)
}
export function useWindowWidth() {
  return useSyncExternalStore(subscribe, () => window.innerWidth)
}

interface Props {
  pane: keyof typeof panes
  value: number
  limit?: number
  onAdjust?: () => void
}

export function Divider({ pane, value, limit, onAdjust }: Props) {
  const { t } = useTranslation()
  const { change, setFiles } = useLayout()
  const { initial, min, max: cap } = panes[pane]
  const max = Math.min(cap, limit ?? cap)
  const label = { sidebar: t('sidebarWidth'), results: t('resultsWidth'), files: t('filesWidth') }[
    pane
  ]
  const drag = useRef<{ x: number; start: number; current?: number }>(null)
  function set(w: number, commit = true) {
    onAdjust?.()
    if (pane === 'files') setFiles(w)
    else change({ [pane]: w }, commit)
  }
  function clamp(w: number) {
    return Math.max(min, Math.min(max, Math.round(w)))
  }
  return (
    <div
      className="divider"
      role="separator"
      aria-orientation="vertical"
      aria-label={label}
      aria-valuenow={value}
      aria-valuemin={min}
      aria-valuemax={max}
      tabIndex={0}
      onPointerDown={(e) => {
        if (e.button !== 0 || !e.isPrimary) return
        e.currentTarget.focus({ preventScroll: true })
        e.currentTarget.setPointerCapture(e.pointerId)
        e.currentTarget.dataset.drag = 'true'
        drag.current = { x: e.clientX, start: value }
      }}
      onPointerMove={(e) => {
        const d = drag.current
        if (d && e.currentTarget.hasPointerCapture(e.pointerId)) {
          const next = clamp(d.start + e.clientX - d.x)
          if (next === (d.current ?? d.start)) return
          d.current = next
          set(next, false)
        }
      }}
      onLostPointerCapture={(e) => {
        if (drag.current?.current !== undefined) set(drag.current.current)
        drag.current = null
        delete e.currentTarget.dataset.drag
      }}
      onDoubleClick={() => set(initial)}
      onKeyDown={(e) => {
        const step = e.shiftKey ? 1 : 8
        const keys: Partial<Record<string, number>> = {
          ArrowLeft: clamp(value - step),
          ArrowRight: clamp(value + step),
          Home: min,
          End: max,
          Enter: initial,
        }
        const next = keys[e.key]
        if (typeof next === 'number') {
          e.preventDefault()
          if (next !== value || e.key === 'Enter') set(next)
        }
      }}
    >
      <i />
    </div>
  )
}

export const ReadingContext = createContext<{
  focus: boolean
  toggleFocus: () => void
  showEvidence: boolean
  setShowEvidence: (open: boolean) => void
  sidebarOpen: boolean
} | null>(null)
