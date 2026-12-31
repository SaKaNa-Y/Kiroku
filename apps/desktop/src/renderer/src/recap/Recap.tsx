import type { WorkItem } from '@kiroku/github-sync/work'
import type { CollectionView, RecordDetail } from '../../../shared/bridge'
import { useEffect, useEffectEvent, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { actionGroups } from '../../../shared/records/outline'
import { ComparisonScope } from '../Comparison'
import { FieldMessage } from '../FieldWarnings'
import { Source } from './Source'
import { Decisions } from './Decisions'
import { Verification } from './Verification'
import {
  dependencies,
  preference,
  related,
  setPreference,
  type Level,
  type Linked,
} from './context'
import './recap.css'

function useLabels() {
  const { t } = useTranslation()
  return {
    fix: t('recap.fix'),
    wait: t('waitingFor'),
    reproduction: t('recap.reproduction'),
    reference: t('recap.reference'),
    alternative: t('recap.alternative'),
    summary: t('recap.summary'),
    full: t('recap.full'),
    closed: t('recap.closed'),
  }
}

export function RecapSettings() {
  const { t } = useTranslation()
  const [value, change] = useState(preference)
  const [failed, setFailed] = useState(false)
  const labels = useLabels()
  return (
    <label className="recap-settings">
      {t('recap.initial')}
      <select
        value={value}
        onChange={(event) => {
          const next = event.target.value as Level
          const saved = setPreference(next)
          if (saved) change(next)
          setFailed(!saved)
        }}
      >
        {(['full', 'summary', 'closed'] as const).map((id) => (
          <option key={id} value={id}>
            {labels[id]}
          </option>
        ))}
      </select>
      {failed && <small role="alert">{t('recap.cannotSave')}</small>}
    </label>
  )
}

export function LinkedRecord({
  view,
  link,
  item,
  full,
  onUnavailable,
}: {
  view: CollectionView
  link: Linked
  onUnavailable?: () => void
  item: WorkItem
  full: boolean
}) {
  const { t } = useTranslation()
  const labels = useLabels()
  const { recordRef } = link
  const { viewId } = view
  const [detail, setDetail] = useState<RecordDetail | null>()
  const unavailable = useEffectEvent(() => onUnavailable?.())
  useEffect(() => {
    let mounted = true
    function failed() {
      if (!mounted) return
      setDetail(null)
      unavailable()
    }
    void window.kiroku.getRecord({ viewId, recordRef }).then((reply) => {
      if (!mounted) return
      if (reply.status === 'ok' && reply.data.recordRef === recordRef) setDetail(reply.data)
      else failed()
    }, failed)
    return () => {
      mounted = false
    }
  }, [viewId, recordRef])
  const label = link.project + ' · ' + link.number
  const source = detail && { viewId, label, detail }
  const { now, waiting } = actionGroups(detail?.reading.nextActions ?? [], link.archived)
  return (
    <div className="recap-record">
      <div className="recap-controls">
        <strong>
          {label} · {link.title}
        </strong>
        {link.archived && <small>{t('recap.archive')}</small>}
        {source && <Source {...source} />}
      </div>
      {source ? (
        <>
          <div className="recap-roles">
            {link.roles.map(({ role, line }) => (
              <span key={line}>
                {labels[role as keyof typeof labels]} <Source {...source} line={line} />
              </span>
            ))}
          </div>
          <Decisions source={source} full={full} />
          <Verification source={source} item={item} full={full} />
          {full && source.detail.reading.assessment && (
            <p>
              {source.detail.reading.assessment.text}
              <Source {...source} line={source.detail.reading.assessment.line} />
            </p>
          )}
          {link.archived && source.detail.outline.archiveReason && (
            <p>{source.detail.outline.archiveReason}</p>
          )}
          {!link.archived &&
            source.detail.diagnostics
              .filter((issue) => issue.field === 'Next action')
              .map((issue, index) => (
                <p className="hold" key={index}>
                  <FieldMessage issue={issue} /> <Source {...source} line={issue.line} />
                </p>
              ))}
          {[...now, ...waiting].map((a) => {
            const required = dependencies(view.recordLinks ?? [], link, a.line)
            const unresolved = view.unresolvedTargets?.find(
              (row) => row.recordRef === recordRef && row.line === a.line,
            )
            if (!full && !required.length && !unresolved) return null
            return (
              <div className="recap-step" key={a.line}>
                <strong>{a.when === 'after-merge' ? t('waitingFor') : t('actions')}</strong>{' '}
                {a.text} <Source {...source} line={a.line} />
                {unresolved && (
                  <div>
                    <small>
                      {
                        {
                          'missing-fix': t('recap.noFix'),
                          'ambiguous-fixes': t('recap.unclearFix'),
                          'unavailable-target': t('recap.missingTarget'),
                        }[unresolved.reason]
                      }
                    </small>
                  </div>
                )}
                {required.map((ref) => {
                  const current =
                    ref.repo.toLowerCase() === item.repo.toLowerCase() && ref.target === item.number
                  const saved = source.detail.saved?.find(
                    (saved) =>
                      saved.kind === 'pull_request' &&
                      saved.repo.toLowerCase() === ref.repo.toLowerCase() &&
                      Number(saved.number) === ref.target,
                  )
                  const state = current ? item.state.toLowerCase() : saved?.state
                  return (
                    <div key={ref.repo + ref.target}>
                      <small>
                        {ref.repo} #{ref.target} ·{' '}
                        {state === 'merged'
                          ? t('savedStatus.merged')
                          : state === 'closed'
                            ? t('savedStatus.closed')
                            : state === 'open'
                              ? t('savedStatus.open')
                              : t('workState.unconfirmed')}{' '}
                        {!current && saved && saved.observedAt}
                      </small>
                    </div>
                  )
                })}
              </div>
            )
          })}
        </>
      ) : (
        <small role="status">{detail === null ? t('recap.unavailable') : t('work.loading')}</small>
      )}
    </div>
  )
}

export function Recap({
  item,
  view,
  reply,
  choice,
  chooseLevel,
}: {
  item: WorkItem
  view: CollectionView
  reply?: string
  choice?: Level
  chooseLevel?: (level: Level) => void
}) {
  const { t } = useTranslation()
  const labels = useLabels()
  const records = related(view, item)
  const [direct, setDirect] = useState<Level>()
  const choose = chooseLevel ?? setDirect
  const level = reply ? (choice ?? preference()) : (direct ?? 'closed')
  const [mode, setMode] = useState<'group' | 'single' | 'pair'>('group')
  const [limit, extend] = useState(6)
  const [[left, right], selectPair] = useState<[string?, string?]>(() => [
    records[0]?.selection,
    records[1]?.selection,
  ])
  if (!records.length) return null
  const savedRight = records.find((r) => r.selection === right)
  const first =
    records.find((r) => r.selection === left) ?? records.find((r) => r !== savedRight) ?? records[0]
  const second = savedRight && savedRight !== first ? savedRight : records.find((r) => r !== first)
  const card = (link: Linked) => (
    <LinkedRecord
      key={view.viewId + link.recordRef}
      link={link}
      item={item}
      view={view}
      full={level === 'full'}
    />
  )
  const picker = (detail: Linked, side: 'left' | 'right', except?: Linked) => (
    <div>
      <select
        aria-label={side === 'left' ? t('recap.first') : t('recap.second')}
        value={detail.selection}
        onChange={(event) => {
          const value = event.target.value
          if (side === 'right') selectPair([first.selection, value])
          else
            selectPair([value, second?.selection === value ? first.selection : second?.selection])
        }}
      >
        {records
          .filter((r) => r !== except)
          .map((r) => (
            <option key={r.recordRef} value={r.selection}>
              {r.project} · {r.number} · {r.title}
            </option>
          ))}
      </select>
      {card(detail)}
    </div>
  )
  const recap = (
    <aside className="recap" aria-label={t('recap.title')}>
      <div className="recap-controls">
        <span aria-hidden className="icon i-lucide-book-marked" />
        <strong>
          {t('recap.title')} · {records.length}
        </strong>
        {level !== 'full' && <button onClick={() => choose('full')}>{t('recap.full')}</button>}
        {level !== 'summary' && (
          <button onClick={() => choose('summary')}>{t('recap.summary')}</button>
        )}
        {level !== 'closed' && <button onClick={() => choose('closed')}>{t('recap.hide')}</button>}
      </div>
      {level === 'closed' ? (
        <small>{[...new Set(records.map((r) => r.project))].join(' · ')}</small>
      ) : (
        <>
          {records.length > 1 && (
            <div className="recap-controls">
              <button aria-pressed={mode === 'group'} onClick={() => setMode('group')}>
                {t('recap.group')}
              </button>
              <button aria-pressed={mode === 'single'} onClick={() => setMode('single')}>
                {t('recap.single')}
              </button>
              <button aria-pressed={mode === 'pair'} onClick={() => setMode('pair')}>
                {t('recap.pair')}
              </button>
            </div>
          )}
          {mode === 'group' || !second ? (
            <>
              {records.slice(0, limit).map((link, i) => (
                <div key={link.recordRef}>
                  {records[i - 1]?.primary !== link.primary && (
                    <div className="recap-group">{labels[link.primary as keyof typeof labels]}</div>
                  )}
                  {card(link)}
                </div>
              ))}
              {records.length > limit && (
                <button onClick={() => extend(limit + 6)}>
                  {t('moreSteps', { count: records.length - limit })}
                </button>
              )}
            </>
          ) : (
            <div className={mode === 'pair' ? 'recap-pair' : ''}>
              {picker(first, 'left')}
              {mode === 'pair' && picker(second, 'right', first)}
            </div>
          )}
        </>
      )}
    </aside>
  )
  return <ComparisonScope key={view.viewId}>{recap}</ComparisonScope>
}
