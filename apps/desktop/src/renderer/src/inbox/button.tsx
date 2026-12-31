import { createContext, useContext } from 'react'
import { useTranslation } from 'react-i18next'

import type { RecordInbox } from './model'

export type Mode = 'inbox' | 'due' | 'rules'
export const InboxNavigation = createContext<{
  open: (mode: Mode) => void
  enabled: boolean
  local?: RecordInbox
  records?: number
  github?: number
  reviewGrants?: boolean
  partial?: boolean
  asOf?: number
  due: number
} | null>(null)

export function InboxButton({
  launch,
  onVisit,
  rules,
}: {
  launch?: boolean
  onVisit?: () => void
  rules?: boolean
}) {
  const inbox = useContext(InboxNavigation)
  const { t, i18n } = useTranslation()
  if (!inbox?.enabled) return null
  if (rules)
    return (
      <button className="gh-link" type="button" onClick={() => inbox.open('rules')}>
        {inbox.reviewGrants ? t('triage.reviewGrants') : t('triage.inboxRules')}
      </button>
    )
  const { records, github, partial, asOf, due } = inbox
  const hint = [
    t('triage.title'),
    records !== undefined && t('triage.recordCount', { total: records }),
    github !== undefined && t('triage.githubCount', { total: github }),
    partial &&
      (asOf
        ? t('triage.asOfCount', { time: new Date(asOf).toLocaleString(i18n.language) })
        : t('triage.pendingCount')),
  ]
    .filter(Boolean)
    .join(' · ')
  return (
    <>
      <button
        type="button"
        className={launch ? 'open inbox-entry' : 'inbox-entry'}
        aria-label={t('triage.title')}
        title={hint}
        onClick={() => {
          onVisit?.()
          inbox.open('inbox')
        }}
      >
        <span className={launch ? 'launch-icon' : undefined}>
          <span className="icon i-lucide-inbox" aria-hidden />
        </span>
        <span>{t('triage.title')}</span>
        {!!records && <b aria-label={t('triage.recordCount', { total: records })}>{records}</b>}
        {(!!github || partial) && (
          <b aria-label={t('triage.githubCount', { total: github ?? '…' })}>
            <span className="icon i-lucide-github" aria-hidden />
            {github ?? '…'}
            {partial && github !== undefined ? (asOf ? '·' : '+') : ''}
          </b>
        )}
        {launch && <span className="icon i-lucide-arrow-right" aria-hidden />}
      </button>
      {due > 0 && (
        <button
          type="button"
          className="inbox-due"
          onClick={() => {
            onVisit?.()
            inbox.open('due')
          }}
        >
          <span className="icon i-lucide-bell" aria-hidden />
          {t('triage.dueBadge', { total: due })}
        </button>
      )}
    </>
  )
}
