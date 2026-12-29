import type { WorkItem } from '@kiroku/github-sync/work'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { ComparisonRead, useComparisons } from '../Comparison'
import { Source, type SourceProps } from './Source'
import { verification, headId } from './context'

export function Verification({
  item,
  source,
  full,
}: {
  item: WorkItem
  source: SourceProps
  full: boolean
}) {
  const { t } = useTranslation()
  const [mode, setMode] = useState<'cases' | 'pending' | 'history'>('cases')
  const { reading, observe } = useComparisons(source.detail)
  const rows = verification(reading, item)
  const sameHead = !!reading.currentBuild && reading.currentBuild === headId(item)
  const targetLabel = sameHead ? t('recap.both') : t('recap.target')
  const label = (id?: string) =>
    reading.builds.find((build) => build.id === id)?.label ?? t('buildUnknown')
  const pending = rows.filter((row) => row.pending)
  const statuses = new Map([
    ['passed', t('passed')],
    ['reused', t('reused')],
    ['failed', t('checkFailed')],
    ['blocked', t('blocked')],
    ['untested', t('untested')],
    ['skipped', t('skipped')],
    ['conflict', t('conflict')],
    ['noCheck', t('noCheck')],
  ])
  const status = (name: string) => statuses.get(name) ?? t('assessment.unknown')
  const title = !rows.length
    ? t('recap.noCases')
    : !reading.currentBuild
      ? t('recap.unknownTarget')
      : t('recap.gaps', { pending: pending.length, total: rows.length })
  const citations = (ids?: string[]) => (
    <ComparisonRead.Provider value={observe}>
      {ids?.map((citation) => (
        <Source key={citation} {...source} citation={citation} />
      ))}
    </ComparisonRead.Provider>
  )
  return (
    <div className="recap-verification">
      <div className="recap-controls">
        <strong>{t('verification')}</strong>
        <span>{title}</span>
        {full && !!rows.length && (
          <>
            <button aria-pressed={mode === 'cases'} onClick={() => setMode('cases')}>
              {t('recap.byCase')}
            </button>
            <button
              aria-pressed={mode === 'pending'}
              onClick={() => setMode(mode === 'pending' ? 'cases' : 'pending')}
            >
              {t('recap.pending')}
            </button>
            <button aria-pressed={mode === 'history'} onClick={() => setMode('history')}>
              {t('history')}
            </button>
          </>
        )}
      </div>
      {!!rows.length && (
        <small>
          {targetLabel} · {label(reading.currentBuild)}
          {item.pull && !sameHead && (
            <>
              {' '}
              · {t('recap.head')}{' '}
              <code title={item.pull.head ?? undefined}>
                {item.pull.head?.slice(0, 10) ?? t('buildUnknown')}
              </code>
            </>
          )}
        </small>
      )}
      {!full && !pending.length && rows[0] && (
        <p>
          {rows[0].row.text} · {status(rows[0].result)}
        </p>
      )}
      {!full && pending.length > 0 && (
        <p>
          {pending[0].row.text} ·{' '}
          {pending[0].row.reviewHold ? t('reviewHold') : status(pending[0].result)}
        </p>
      )}
      {full && mode === 'pending' && !pending.length && <p>{t('recap.none')}</p>}
      {full &&
        (mode === 'pending' ? pending : rows).map(({ row, result, head }) => (
          <div key={row.line} className="recap-case">
            <strong>{row.text || row.id}</strong>{' '}
            {row.decisionId && <small>{row.decisionId}</small>}{' '}
            <Source {...source} line={row.line} />
            {mode !== 'history' && (
              <div className="recap-case-result">
                <span>
                  {targetLabel} · {status(result)}
                </span>
                {item.pull && !sameHead && (
                  <span>
                    {t('recap.head')} · {status(head)}
                  </span>
                )}
              </div>
            )}
            {row.reviewHold && <p>{t('reviewHold')}</p>}
            {!row.attempts.length && <p>{t('noCheck')}</p>}
            {row.attempts.map((a) => (
              <div className="recap-attempt" key={a.line}>
                <span>
                  {status(a.status)} · {label(a.build)} · {a.day}
                </span>{' '}
                <Source {...source} line={a.line} />
                {mode === 'history' && (
                  <p>{[a.phase, a.conditions, a.text].filter(Boolean).join(' · ')}</p>
                )}
                {citations(a.citationIds)}
                {mode === 'history' &&
                  a.dispositions.map((d) => (
                    <p key={d.line}>
                      {d.stage} · {d.action} · {d.reason} <Source {...source} line={d.line} />
                    </p>
                  ))}
              </div>
            ))}
            {row.reuses.map((reuse) => (
              <p key={reuse.line}>
                {reuse.pending ? t('pendingComparison') : t('reused')} · {label(reuse.target)} ·{' '}
                {reuse.text}
                <Source {...source} line={reuse.line} />{' '}
                <Source {...source} line={reuse.sourceLine} />
                {citations(reuse.citationIds)}
              </p>
            ))}
            {row.reuseGaps?.map((gap, i) => (
              <p key={i}>
                {label(gap.target)} · {t(`reuseGap.${gap.reason}`)}
              </p>
            ))}
          </div>
        ))}
    </div>
  )
}
