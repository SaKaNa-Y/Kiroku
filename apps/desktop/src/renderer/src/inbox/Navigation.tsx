import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { Account } from '../../../shared/accounts'
import type { InboxPermissions, InboxSnapshot } from '../../../shared/inbox'
import {
  entries,
  inScope,
  type Filter,
  type Source,
  type View,
  type Scope,
  type RecordInbox,
} from './model'

interface NavigationProps {
  account?: Account
  available: boolean
  feed?: InboxSnapshot
  filter: Filter
  choose: (change: Partial<Filter>) => void
  configure: (setting: keyof InboxPermissions, enabled: boolean) => void
  total: { github: number; records: number; due: number; snoozed: number }
  disabled: boolean
  rules: () => void
  pause: () => void
  pending?: { setting: keyof InboxPermissions; enabled: boolean }
}

export function Navigation({
  account,
  available,
  feed,
  filter,
  choose,
  configure,
  total,
  disabled,
  pending,
  rules,
  pause,
}: NavigationProps) {
  const { t, i18n } = useTranslation()
  const numbers =
    feed?.partial && feed.lastComplete
      ? t('triage.asOf', {
          value: feed.lastComplete.count,
          time: new Date(feed.lastComplete.at).toLocaleTimeString(i18n.language, {
            timeStyle: 'short',
          }),
        })
      : feed?.partial
        ? total.github
          ? total.github + '+'
          : '—'
        : total.github
  function source(id: Source, count?: number | string) {
    return (
      <button
        aria-pressed={filter.source === id}
        onClick={() => choose({ source: id, scope: 'all' })}
      >
        {t(`triage.${id}`)}
        {count !== undefined && <span>{count}</span>}
      </button>
    )
  }
  function view(id: View, icon: string) {
    return (
      <button onClick={() => choose({ view: id })} aria-pressed={filter.view === id}>
        <span className={'icon ' + icon} aria-hidden />
        {id === 'all' ? t('triage.allItems') : t(`triage.${id}`)}
        {id === 'due' && <span>{total.due}</span>}
      </button>
    )
  }
  const permissions = feed?.permissions
  function setting(name: keyof InboxPermissions, label: string) {
    return (
      <label>
        <input
          type="checkbox"
          checked={pending?.setting === name ? pending.enabled : (permissions?.[name] ?? false)}
          disabled={disabled || !feed}
          onChange={(event) => configure(name, event.target.checked)}
        />
        {label}
      </label>
    )
  }
  return (
    <nav aria-label={t('triage.title')} className="triage-nav">
      <section aria-label={t('triage.sources')}>
        <h3>{t('triage.sources')}</h3>
        {available && account && source('all')}
        {available && source('records', total.records)}
        {account && source('github', permissions?.read ? numbers : undefined)}
        {permissions?.read && total.snoozed > 0 && (
          <small>{t('triage.snoozedCount', { value: total.snoozed })}</small>
        )}
      </section>
      <section aria-label={t('triage.views')}>
        <h3>{t('triage.views')}</h3>
        {view('all', 'i-lucide-inbox')}
        {view('unread', 'i-lucide-mail')}
        {view('saved', 'i-lucide-bookmark')}
        {view('snoozed', 'i-lucide-clock')}
        {view('due', 'i-lucide-alarm-clock')}
        {view('done', 'i-lucide-check-check')}
      </section>
      {account && (
        <section className="triage-access">
          <h3>{t('triage.settings')}</h3>
          <strong>@{account.login}</strong>
          {account.notifications !== 'eligible' ? (
            <p>{t('triage.noAccess')}</p>
          ) : (
            <>
              {setting('read', t('triage.reading'))}
              <small>{t('triage.notice')}</small>
              {!permissions?.read && !!feed?.reviewGrants?.length && (
                <small>{t('triage.reviewNeedsRead')}</small>
              )}
              {permissions?.read && (
                <>
                  {setting('manual', t('triage.manual'))}
                  <small>{t('triage.consent')}</small>
                  {setting('automatic', t('triage.automatic'))}
                  <button onClick={rules}>
                    <span className="icon i-lucide-list-filter" aria-hidden />
                    {feed?.reviewGrants?.length ? t('triage.reviewGrants') : t('triage.noise')}
                  </button>
                  {(feed?.paused || !!feed?.grants?.length) && (
                    <button onClick={pause}>
                      {feed.paused ? t('triage.resume') : t('triage.pause')} (
                      {feed.grants?.length ?? 0})
                    </button>
                  )}
                </>
              )}
              {feed && !feed.persistent && <small>{t('triage.transient')}</small>}
            </>
          )}
        </section>
      )}
    </nav>
  )
}

export function ScopeSelector({
  feed,
  filter,
  choose,
  records,
}: Pick<NavigationProps, 'feed' | 'filter' | 'choose'> & { records?: RecordInbox }) {
  const { t, i18n } = useTranslation()
  const labels = {
    all: t('triage.scopeAll'),
    projects: t('triage.scopeProjects'),
    linked: t('triage.scopeLinked'),
    ci: t('triage.scopeCi'),
  }
  const unread = entries(feed).filter(
    (e) => e.source === 'github' && !e.item.cached && !e.item.done && e.item.unread,
  )
  const count = (scope: Scope) => unread.filter(inScope(scope, records)).length
  const projects = count('projects')
  const linked = count('linked')
  const ci = count('ci')
  const key = JSON.stringify([records?.collection, records?.repositories, records?.linked])
  const [previous, remember] = useState<{
    key: string
    at: number
    projects: number
    linked: number
    ci: number
  }>()
  const at = feed?.lastComplete?.at
  const partial = feed?.partial
  if (!at && previous) remember(undefined)
  if (
    at &&
    !partial &&
    (previous?.at !== at ||
      previous.key !== key ||
      previous.projects !== projects ||
      previous.linked !== linked ||
      previous.ci !== ci)
  )
    remember({ key, at, projects, linked, ci })
  if (!feed?.permissions.read || filter.source === 'records') return null
  function value(id: Scope) {
    const latest = { all: unread.length, projects, linked, ci }[id]
    if (!partial) return latest
    const historical =
      id === 'all'
        ? feed?.lastComplete?.count
        : previous?.at === at && (id === 'ci' || previous?.key === key)
          ? previous?.[id]
          : undefined
    return historical !== undefined && at
      ? t('triage.asOf', {
          value: historical,
          time: new Date(at).toLocaleTimeString(i18n.language, { timeStyle: 'short' }),
        })
      : latest
        ? latest + '+'
        : '—'
  }
  return (
    <select
      value={filter.scope}
      aria-label={t('triage.scope')}
      onChange={(event) => choose({ scope: event.target.value as Scope })}
    >
      {(['all', 'projects', 'linked', 'ci'] as const).map((id) => {
        if ((id === 'projects' || id === 'linked') && !records) return null
        return (
          <option key={id} value={id}>
            {labels[id]} ({t('triage.unreadTotal', { value: value(id) })})
          </option>
        )
      })}
    </select>
  )
}
