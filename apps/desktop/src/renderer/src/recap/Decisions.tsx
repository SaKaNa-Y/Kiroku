import { timeline } from '../../../shared/records/outline'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { FieldMessage } from '../FieldWarnings'
import { Source, type SourceProps } from './Source'
import { prior, type Decision } from './context'

function attachments(source: SourceProps, links: SourceProps['detail']['citations']) {
  return links.map(({ citationId }) => (
    <Source key={citationId} {...source} citation={citationId} />
  ))
}

function Choice({ source, decision: d }: { source: SourceProps; decision: Decision }) {
  const { t } = useTranslation()
  const { citations, outline, diagnostics } = source.detail
  const links = citations.filter((c) => outline.owners[c.start] === d.line)
  // The parser includes link labels in the description. Only replace
  // trailing links with buttons, never a matching word in the prose.
  let reason = d.text ?? ''
  let tail = d.end
  for (let i = links.length - 1; i >= 0; i--) {
    const { label, start, end } = links[i]
    if (!label || source.detail.text.slice(end, tail).trim() || !reason.endsWith(label)) break
    reason = reason.slice(0, -label.length).trimEnd()
    tail = start
  }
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
          .join(' · ')}{' '}
        {d.effective && t('effectiveDecision')}
      </small>
      {diagnostics
        .filter((issue) => issue.field === 'Decision' && issue.line === d.line)
        .map((issue, i) => (
          <div key={i} className="hold">
            <FieldMessage issue={issue} />
          </div>
        ))}
      <p>
        {reason || t('recap.noReason')} {attachments(source, links)}
        <Source {...source} line={d.line} />
      </p>
    </div>
  )
}

export function Decisions({ source, full }: { source: SourceProps; full: boolean }) {
  const { t } = useTranslation()
  const { outline, text, diagnostics, citations } = source.detail
  const { decisions, options } = outline
  const current = decisions.filter((d) => d.effective && d.choice !== 'rejected')
  const [mode, setMode] = useState<'trace' | 'history' | 'compare'>('trace')
  const [selection, select] = useState<number>()
  const [adopted, setAdopted] = useState(false)
  const issues = diagnostics.filter((issue) => issue.field === 'Decision')
  const byLine = new Map(decisions.map((d) => [d.line, d]))
  const affected = new Set(issues.map((issue) => issue.line))
  // A fork has no resolved predecessor. Keep its original choice visible
  // without treating either replacement as effective.
  const forks = new Set(
    issues.flatMap((issue) =>
      issue.reason === 'competing-replacements' && issue.line
        ? [byLine.get(issue.line)?.replaces]
        : [],
    ),
  )
  const others = decisions.filter((d) => !current.includes(d))
  const uncertain = others.filter((d) => affected.has(d.line) || (d.id && forks.has(d.id)))
  const rejected = others.filter((d) => d.choice === 'rejected' && !affected.has(d.line))
  const alt =
    selection === -1 && options
      ? undefined
      : (others.find((d) => d.line === selection) ?? others[0])
  const optionText = options && (
    <p>
      {text.slice(options.start, options.end)} <Source {...source} line={options.line} />
      {attachments(
        source,
        citations.filter((c) => outline.owners[c.start] === options.line),
      )}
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
      {!decisions.length && !issues.length && <p>{t('noDecision')}</p>}
      {issues
        .filter((issue) => !issue.line || !byLine.has(issue.line))
        .map((issue, i) => (
          <p key={i} className="hold">
            <FieldMessage issue={issue} /> <Source {...source} line={issue.line} />
          </p>
        ))}
      {!full ? (
        (current.length ? current : rejected).map(choice)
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
            : timeline(outline.headings).map((h) => (
                <div key={h.line} className="recap-event">
                  <strong>{h.title}</strong> <Source {...source} line={h.line} />
                  <p>{text.slice(h.end, h.until).trim()}</p>
                  {attachments(
                    source,
                    citations.filter(
                      (c) =>
                        outline.purposes[c.start] === 'decisions' &&
                        c.start >= h.end &&
                        c.start < (h.until ?? text.length),
                    ),
                  )}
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
                {[d.day, d.id, t('sourceLine', { line: d.line })].filter(Boolean).join(' · ')}
              </option>
            ))}
          </select>
          <div className="recap-pair">
            {alt ? choice(alt) : <div>{optionText}</div>}
            <div>
              {current.filter((d) => !alt || d.scope === alt.scope).map(choice)}
              {!current.some((d) => !alt || d.scope === alt.scope) && t('recap.noCurrent')}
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
          {rejected.length > 0 && (
            <details>
              <summary>{t('recap.rejected')}</summary>
              {rejected.map(choice)}
            </details>
          )}
        </>
      )}
      {(!full || mode === 'trace') && uncertain.length > 0 && (
        <div className="recap-former">
          <strong className="hold">{t('fieldCount', { total: issues.length })}</strong>
          {uncertain.map(choice)}
        </div>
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
