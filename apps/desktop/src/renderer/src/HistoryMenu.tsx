import { evidenceName } from './visits'
import type { HistoryPath, Visit } from './visits'
import { useTranslation } from 'react-i18next'
import { useRef, useState } from 'react'
export function HistoryMenu({ history, go }: { history: HistoryPath; go: (visit: Visit) => void }) {
  const { t } = useTranslation()
  const [, refresh] = useState(0)
  const menu = useRef<HTMLDivElement>(null)
  const { path, cursor, visits } = history
  function choose(v: Visit) {
    menu.current?.hidePopover()
    go(v)
  }
  return (
    <>
      <button
        aria-label={t('visitUI.back')}
        disabled={cursor <= 0}
        onClick={() => choose(path[cursor - 1])}
      >
        <span className="icon i-lucide-arrow-left" />
      </button>
      <button
        aria-label={t('visitUI.forward')}
        disabled={cursor + 1 >= path.length}
        onClick={() => choose(path[cursor + 1])}
      >
        <span className="icon i-lucide-arrow-right" />
      </button>
      <button
        aria-label={t('visitUI.menu')}
        onClick={() => refresh((n) => n + 1)}
        popoverTarget="reading-history"
      >
        <span className="icon i-lucide-history" />
      </button>
      <div id="reading-history" ref={menu} popover="auto">
        <strong>{t('visitUI.menu')}</strong>
        {visits
          .map((v, i) => (
            <button key={i} aria-current={v === path[cursor]} onClick={() => choose(v)}>
              {v.record.number} · {v.record.title || t('untitled')}
              <small>
                {v.evidence
                  ? evidenceName(v) || t('visitUI.evidence')
                  : v.location || t('recordTab')}
              </small>
            </button>
          ))
          .reverse()}
      </div>
    </>
  )
}
