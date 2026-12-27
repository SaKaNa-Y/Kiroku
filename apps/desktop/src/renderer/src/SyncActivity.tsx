import type { CollectionView } from '../../shared/bridge'
import type { SyncGrants, SyncState, SyncSummary } from '../../shared/sync'
import { syncGrants } from '../../shared/sync'
import { Button } from '@base-ui/react/button'
import { useState } from 'react'
import { QueryClient, useQuery } from '@tanstack/react-query'
import { readPreview } from './sync-status'
import { useTranslation } from 'react-i18next'

function useFormats() {
  const { i18n } = useTranslation()
  return {
    date: new Intl.DateTimeFormat(i18n.language, { dateStyle: 'medium', timeStyle: 'short' }),
    number: new Intl.NumberFormat(i18n.language),
  }
}
const schedules = ['off', 'auto', '5', '15', '30', '60'] as const

interface AccessDraft {
  grants: SyncGrants
  sources: string
}

function Access({
  view,
  state,
  draft,
  edit,
  busy,
  save,
}: {
  view: CollectionView
  state: SyncState
  draft?: AccessDraft
  edit: (draft: AccessDraft) => void
  busy: boolean
  save: (grants: SyncGrants) => void
}) {
  const { t } = useTranslation()
  const grants = draft?.grants ?? state.grants
  const sources = draft?.sources ?? grants.privateSources.join('\n')
  const privateAllowed = state.destination === 'no-remote' || state.destination === 'private'
  const permitPrivate =
    privateAllowed &&
    grants.managed &&
    grants.write &&
    grants.read &&
    (state.destination === 'no-remote' || grants.verifyRemote)
  const privateSources = permitPrivate
    ? [...new Set(sources.trim().split(/\s+/).filter(Boolean))]
    : []
  const parsed = syncGrants.safeParse({ ...grants, privateSources })
  function toggle(name: 'managed' | 'read' | 'write' | 'commit' | 'archive', enabled: boolean) {
    const next = { ...grants, [name]: enabled }
    if (!next.managed) next.write = false
    if (!next.write) next.commit = false
    if (!next.read || !next.managed) next.frequency = 'off'
    if (!next.read || !next.write) next.verifyRemote = false
    if (!next.commit || !next.read) next.archive = false
    edit({ grants: next, sources: next.read && next.write ? sources : '' })
  }
  return (
    <form
      className="sync-access"
      onSubmit={(event) => {
        event.preventDefault()
        if (parsed.success && !busy) save(parsed.data)
      }}
    >
      <div>
        <b>{view.collection.label}</b>
        <small>
          {view.collection.sourceId} · Records v{view.report.version}
        </small>
        <small>{state.folder}</small>
        <small>{t(`sync.destination.${state.destination ?? 'unknown'}`)}</small>
      </div>
      <fieldset disabled={busy}>
        <legend>{t('sync.permissions')}</legend>
        {(['read', 'managed', 'write', 'commit'] as const).map((name) => (
          <label key={name}>
            <input
              type="checkbox"
              checked={grants[name]}
              disabled={
                (name === 'write' && !grants.managed) || (name === 'commit' && !grants.write)
              }
              onChange={(event) => toggle(name, event.target.checked)}
            />
            {t(`sync.grant.${name}`)}
          </label>
        ))}
        <label>
          <input
            type="checkbox"
            checked={!!grants.archive}
            disabled={!grants.commit || !grants.read}
            onChange={(event) => toggle('archive', event.target.checked)}
          />
          {t('sync.grant.archive')}
        </label>
        <p>{t('sync.permissionsHint')}</p>
        {grants.read && grants.write && state.destination !== 'no-remote' && (
          <label>
            <input
              type="checkbox"
              checked={!!grants.verifyRemote}
              onChange={(event) => {
                const verifyRemote = event.target.checked
                edit({ grants: { ...grants, verifyRemote }, sources: verifyRemote ? sources : '' })
              }}
            />
            {t('sync.verifyRemote')}
          </label>
        )}
        {permitPrivate && (
          <label className="sync-sources">
            {t('sync.private')}
            <textarea
              rows={2}
              placeholder="https://github.com/owner/repository"
              value={sources}
              onChange={(event) => edit({ grants, sources: event.target.value })}
            />
            <small>{t('sync.privateHint')}</small>
            {!parsed.success && <span role="alert">{t('sync.invalidSource')}</span>}
          </label>
        )}
        <label className="sync-schedule">
          {t('sync.frequency')}
          <select
            value={grants.frequency}
            disabled={!grants.read || !grants.managed}
            onChange={(event) => {
              const frequency = schedules.find((value) => value === event.target.value)
              if (frequency) edit({ grants: { ...grants, frequency }, sources })
            }}
          >
            {schedules.map((value) => (
              <option key={value} value={value}>
                {value === 'auto'
                  ? t('sync.auto')
                  : value === 'off'
                    ? t('sync.off')
                    : t('sync.minutes', { minutes: value })}
              </option>
            ))}
          </select>
        </label>
        <Button type="submit" disabled={!parsed.success} className="sync-primary">
          {t('sync.apply')}
        </Button>
      </fieldset>
    </form>
  )
}

function Summary({ title, summary }: { title: string; summary?: SyncSummary }) {
  const { t } = useTranslation()
  const { date, number } = useFormats()
  return (
    <section className="sync-summary">
      <b>{title}</b>
      {summary ? (
        <>
          <small>{date.format(summary.at)}</small>
          <div>
            {t('sync.totals', {
              checked: number.format(summary.checked),
              changed: number.format(summary.changed),
            })}
          </div>
          {summary.archiveCommit && (
            <small>
              {t('sync.archiveCommit')}{' '}
              <code title={summary.archiveCommit}>{summary.archiveCommit.slice(0, 10)}</code>
            </small>
          )}
          {summary.commit && (
            <small>
              {t('sync.localCommit')}{' '}
              <code title={summary.commit}>{summary.commit.slice(0, 10)}</code>
            </small>
          )}
        </>
      ) : (
        <small>{t('sync.none')}</small>
      )}
    </section>
  )
}

function Problem({ reason }: { reason: string }) {
  const { t } = useTranslation()
  switch (reason) {
    case 'unauthorized':
    case 'sign-in':
      return t('sync.problem.account')
    case 'conflict':
    case 'concurrent-edits':
    case 'snapshot-changed':
      return t('sync.problem.conflict')
    case 'incompatible-overview':
      return t('sync.problem.overview')
    case 'access-changed':
      return t('sync.problem.access')
    case 'archive-unverified':
      return t('sync.problem.archiveUnverified')
    case 'exposure':
      return t('sync.problem.exposure')
    case 'archive-blocked':
      return t('sync.problem.archiveBlocked')
    case 'interrupted':
      return t('sync.problem.interrupted')
    case 'schedule-busy':
      return t('sync.problem.scheduleBusy')
    case 'sync-busy':
      return t('sync.problem.writeBusy')
    case 'queue':
      return t('sync.problem.queue')
    case 'write-blocked':
      return t('sync.problem.write')
    case 'unreadable':
      return t('sync.problem.unreadable')
    case 'damaged':
      return t('sync.problem.damaged')
    case 'unsupported':
      return t('sync.problem.newer')
    case 'cleanup-paused':
      return t('sync.problem.cleanup')
    case 'local-only':
      return t('sync.problem.private')
    case 'merge-conflict':
      return t('sync.problem.merge')
    case 'invalid_target':
      return t('sync.problem.invalid')
    case 'budget_deferred':
      return t('sync.problem.budget')
    case 'rate-limited':
    case 'rate_limited':
      return t('sync.problem.limit')
    case 'forbidden':
    case 'not_found':
      return t('sync.problem.denied')
    case 'network_error':
    case 'timeout':
      return t('sync.problem.network')
    case 'provider_error':
      return t('sync.problem.provider')
    case 'unverified':
      return t('sync.problem.unverified')
    case 'archive-only':
      return t('sync.problem.archive')
    case 'history-may-be-lost':
      return t('sync.problem.history')
    case 'rebuild-unavailable':
      return t('sync.problem.rebuild')
    default:
      return t('sync.problem.other')
  }
}

export function PreviewFiles({
  view,
  changes,
}: {
  view: CollectionView
  changes: NonNullable<SyncState['preview']>['changes']
}) {
  const { t } = useTranslation()
  return (
    <>
      {' '}
      {changes.map(({ projectId, path, before, after, targets, revised }) => (
        <details key={path} className="sync-file" data-revised={revised}>
          <summary>
            {revised && <b>{t('sync.updated')} · </b>}
            {after === null
              ? t('sync.remove')
              : before === null
                ? t('sync.create')
                : t('sync.update')}{' '}
            · {path}
          </summary>
          <small>
            {view.projects.find((project) => project.projectId === projectId)?.label ?? projectId}
          </small>
          {targets.map((target) => (
            <div key={target}>{target}</div>
          ))}
          {before !== null && (
            <>
              <b>{t('sync.before')}</b>
              <pre tabIndex={0}>{before}</pre>
            </>
          )}
          {after !== null && (
            <>
              <b>{t('sync.after')}</b>
              <pre tabIndex={0}>{after}</pre>
            </>
          )}
        </details>
      ))}
    </>
  )
}

function Preview({
  preview,
  view,
  busy,
  review,
}: {
  preview: NonNullable<SyncState['preview']>
  view: CollectionView
  busy: boolean
  review: (action: 'confirm' | 'cancel', id: string) => void
}) {
  const { t } = useTranslation()
  const [client] = useState(() => new QueryClient())
  const details = useQuery(
    {
      queryKey: ['sync-preview', view.viewId, preview.id],
      queryFn: () => readPreview(window.kiroku, view.viewId, preview.id),
      networkMode: 'always',
      retry: false,
      gcTime: 0,
      refetchOnWindowFocus: false,
      refetchOnReconnect: false,
    },
    client,
  )
  const changes = details.isSuccess ? details.data : []
  return (
    <section className="sync-review">
      <b>{t('sync.preview')}</b>
      <p>{preview.revised ? t('sync.revised') : t('sync.first')}</p>
      {details.isPending && <p role="status">{t('sync.loading')}</p>}
      {details.isError && <p role="alert">{t('sync.unavailable')}</p>}
      <PreviewFiles view={view} changes={changes} />
      <div className="flex gap-2">
        <Button
          className="sync-primary"
          disabled={busy || !changes.length}
          onClick={() => review('confirm', preview.id)}
        >
          {t('sync.confirm')}
        </Button>
        <Button disabled={busy} onClick={() => review('cancel', preview.id)}>
          {t('cancel')}
        </Button>
      </div>
    </section>
  )
}

export function SyncActivity({
  view,
  state,
  busy,
  save,
  review,
  retry,
  archive,
  dismiss,
  navigate,
}: {
  view: CollectionView
  state: SyncState | undefined
  busy: boolean
  save: (grants: SyncGrants) => void
  review: (action: 'confirm' | 'cancel', id: string) => void
  retry: () => void
  archive?: () => void
  dismiss: (plan: string) => void
  navigate?: (project: string, uuid: string) => void
}) {
  const { t } = useTranslation()
  const { date, number } = useFormats()
  // Keep only unsaved form input while the refreshed view proves its access.
  const [draft, edit] = useState<AccessDraft>()
  if (!state) return <p role="status">{t('sync.loading')}</p>
  const canSave = state.grants.managed && state.grants.write && state.grants.read
  return (
    <>
      <section className="sync-progress" role="status">
        <b>{t(`sync.stage.${state.stage}`)}</b>
        {state.checked !== undefined && (
          <span>{t('sync.checked', { total: number.format(state.checked) })}</span>
        )}
        {state.pending > 0 && (
          <span>{t('sync.pending', { total: number.format(state.pending) })}</span>
        )}
        {state.retryAt !== undefined && (
          <small>
            {state.retryScheduled
              ? t('sync.retryAt', { time: date.format(state.retryAt) })
              : t('sync.retryAllowed', { time: date.format(state.retryAt) })}
          </small>
        )}
      </section>
      {!!state.problems?.length && (
        <ul className="sync-problems" role="alert">
          {state.problems.map(({ reason, projectId, url }, index) => (
            <li key={index}>
              <Problem reason={reason} />
              {reason === 'exposure' &&
                state.grants.read &&
                (state.exposure ? (
                  <details>
                    <summary>
                      {t('sync.exposureReport', {
                        files: state.exposure.files,
                        history: state.exposure.history,
                      })}
                    </summary>
                    <p>{t('sync.exposureLimits')}</p>
                    {state.exposure.paths.map((path) => (
                      <div key={path}>{path}</div>
                    ))}
                  </details>
                ) : (
                  <small>{t('sync.exposureUnavailable')}</small>
                ))}
              {state.grants.read && (projectId || url) && (
                <small>{[projectId, url].filter(Boolean).join(' · ')}</small>
              )}
            </li>
          ))}
        </ul>
      )}
      {state.grants.read && !!state.archiveNotes?.length && (
        <ul className="sync-problems">
          {state.archiveNotes.map(({ path, reason, cases }) => (
            <li key={path}>
              <strong>{path}</strong>
              <div>{t(`sync.archiveNote.${reason}`)}</div>
              {!!cases?.length && <small>{cases.join(', ')}</small>}
            </li>
          ))}
        </ul>
      )}
      {state.grants.read && !!state.reminders?.length && (
        <section className="sync-reminders">
          <h3>{t('sync.followUp')}</h3>
          {state.reminders.map((item) => (
            <Button
              key={item.projectId + '/' + item.uuid + '/' + item.line}
              disabled={busy}
              onClick={() => navigate?.(item.projectId, item.uuid)}
            >
              <strong>{item.closed ? t('sync.closedWait') : t('sync.readyWait')}</strong>
              <span>
                {item.projectId} · {item.title}
              </span>
              <small>{item.description}</small>
            </Button>
          ))}
        </section>
      )}
      {canSave && state.preview && (
        <Preview
          key={state.preview.id}
          preview={state.preview}
          view={view}
          busy={busy}
          review={review}
        />
      )}
      {state.dismissible && (
        <details key={state.dismissible}>
          <summary>{t('sync.endTask')}</summary>
          <p>{t('sync.endHint')}</p>
          <Button disabled={busy} onClick={() => dismiss(state.dismissible!)}>
            {t('sync.endConfirm')}
          </Button>
        </details>
      )}
      {!state.preview &&
        state.grants.read &&
        (state.stage === 'blocked' || state.stage === 'failed' || state.stage === 'waiting') && (
          <Button disabled={busy} onClick={retry}>
            {t('sync.retry')}
          </Button>
        )}
      {canSave && state.stage === 'idle' && state.canArchive && archive && (
        <section className="sync-review">
          <Button disabled={busy} onClick={archive}>
            {t('sync.evaluate')}
          </Button>
          <small>{t('sync.evaluateHint')}</small>
          {state.archiveResult && <span role="status">{t(`sync.${state.archiveResult}`)}</span>}
        </section>
      )}
      <details className="sync-options" open={!!draft || !state.grants.read || undefined}>
        <summary>{t('sync.options')}</summary>
        <Access view={view} state={state} draft={draft} edit={edit} busy={busy} save={save} />
      </details>
      <Summary
        title={t('sync.manual')}
        summary={state.grants.read ? state.latestManual : undefined}
      />
      <Summary
        title={t('sync.change')}
        summary={state.grants.read ? state.latestChange : undefined}
      />
    </>
  )
}
