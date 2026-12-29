import { timeline } from '../../../shared/records/outline'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Source, type SourceProps } from './Source'
import { prior, type Decision } from './context'

function Choice({ source, decision: d }: { source: SourceProps; decision: Decision }) {
  const { t } = useTranslation()
  const labels = new Map([
    ['selected', t('recap.selected')],
    ['rejected', t('recap.rejected')],
    ['pending', t('decisionPending')],
    ['paused', t('recap.paused')],
    ['deferred', t('recap.deferred')],
    ['resumed', t('recap.resumed')],
    ['stopped', t('recap.stopped')],
  ])
  return (
    <div className="recap-choice">
      <small>
        {[d.day, labels.get(d.choice ?? '') ?? t('assessment.unknown'), d.scope, d.by]
          .filter(Boolean)
          .join(' · ')}
      </small>
      <p>
        {d.text || t('recap.noReason')} <Source {...source} line={d.line} />
      </p>
    </div>
  )
}

export function Decisions({ source, full }: { source: SourceProps; full: boolean }) {
  const { t } = useTranslation()
  const {
    detail: {
      outline: { decisions, options },
      text,
    },
  } = source
  const current = decisions.filter((d) => d.effective && d.choice !== 'rejected')
  const [mode, setMode] = useState<'trace' | 'history' | 'compare'>('trace')
  const [selection, select] = useState<number>()
  const [adopted, setAdopted] = useState(false)
  const broken = decisions.filter((d) => d.replaces !== undefined && !prior(decisions, d))
  const others = decisions.filter((d) => !current.includes(d))
  const alt =
    selection === -1 && options
      ? undefined
      : (others.find((d) => d.line === selection) ?? others[0])
  const optionText = options && (
    <p>
      {text.slice(options.start, options.end)} <Source {...source} line={options.line} />
    </p>
  )
  const choice = (d: Decision) => <Choice key={d.line} source={source} decision={d} />
  return (
    <div>
      <div className="recap-controls">
        <strong>{t('recap.rationale')}</strong>
        {full && (
          <>
            <button aria-pressed={mode === 'trace'} onClick={() => setMode('trace')}>
              {t('recap.trace')}
            </button>
            <button aria-pressed={mode === 'history'} onClick={() => setMode('history')}>
              {t('recap.timeline')}
            </button>
            {(alt || options) && (
              <button aria-pressed={mode === 'compare'} onClick={() => setMode('compare')}>
                {t('recap.compareOptions')}
              </button>
            )}
          </>
        )}
      </div>
      {!current.length && <p>{t('noDecision')}</p>}
      {broken.map((d) => (
        <p key={d.line}>
          {t('recap.missing')} <Source {...source} line={d.line} />
        </p>
      ))}
      {!full ? (
        current.map(choice)
      ) : mode === 'history' ? (
        <>
          <label>
            <input
              type="checkbox"
              checked={adopted}
              onChange={(e) => setAdopted(e.target.checked)}
            />{' '}
            {t('recap.adopted')}
          </label>
          {adopted
            ? decisions.filter((d) => d.choice === 'selected').map(choice)
            : timeline(source.detail.outline.headings).map((h) => (
                <div key={h.line} className="recap-event">
                  <strong>{h.title}</strong> <Source {...source} line={h.line} />
                  <p>{text.slice(h.end, h.until).trim()}</p>
                </div>
              ))}
        </>
      ) : mode === 'compare' && (alt || options) ? (
        <>
          <select
            aria-label={t('recap.alternative')}
            value={alt?.line ?? -1}
            onChange={(e) => select(Number(e.target.value))}
          >
            {options && <option value={-1}>{t('recap.options')}</option>}
            {others.map((d) => (
              <option key={d.line} value={d.line}>
                {d.day} · {d.id ?? d.line}
              </option>
            ))}
          </select>
          <div className="recap-pair">
            {alt ? choice(alt) : <div>{optionText}</div>}
            <div>
              {current.filter((d) => !alt || d.scope === alt.scope).map(choice)}
              {!current.some((d) => !alt || d.scope === alt.scope) && t('noDecision')}
            </div>
          </div>
        </>
      ) : (
        <>
          {current.map((d) => {
            const previous = prior(decisions, d)
            return (
              <div key={d.line}>
                {choice(d)}
                {previous && (
                  <div className="recap-former">
                    {t('recap.before')}
                    {choice(previous)}
                  </div>
                )}
              </div>
            )
          })}
          {others.some((d) => d.choice === 'rejected') && (
            <details>
              <summary>{t('recap.rejected')}</summary>
              {others.filter((d) => d.choice === 'rejected').map(choice)}
            </details>
          )}
        </>
      )}
      {full && mode !== 'compare' && options && (
        <details>
          <summary>{t('recap.options')}</summary>
          {optionText}
        </details>
      )}
    </div>
  )
}
