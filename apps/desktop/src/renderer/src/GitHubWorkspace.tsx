import type { CollectionView } from '../../shared/bridge'
import { related, type Level } from './recap/context'
import { Related, History } from './related'
import { OfflineControls, OfflineManager, OfflineTracker } from './offline'
import type { OfflineCounts } from '../../shared/offline'
import { PullActions, RerunAction } from './actions'
import { ReviewPanel } from './review'
import { ChecksPanel } from './checks'
import { Recap, LinkedRecord } from './recap/Recap'
import { ReplyAnchor } from './recap/Source'
import { Dialog } from '@base-ui/react/dialog'
import { useEffect, useRef, useState, useLayoutEffect, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import type { WorkItem, WorkRole } from '@kiroku/github-sync/work'
import type { Account } from '../../shared/accounts'
import { useGitHub } from './GitHubProvider'
import { filterWork } from './github-work'
import { groupWork, type ClassifiedRow } from './github-work-status'
import { useWorkLabels, WorkDetails } from './GitHubWorkStatus'
import { useGitHubWork } from './useGitHubWork'
import './github-work.css'

const handle = Dialog.createHandle()
const roles: WorkRole[] = ['authored', 'reviews', 'assigned']
type Session = ReturnType<typeof useGitHubWork>

export function OpenGitHubWork({ target }: { target: string }) {
  const { account, offline } = useGitHub()
  const { t } = useTranslation()
  if (account?.state !== 'connected' || offline) return null
  return (
    <Dialog.Trigger handle={handle} className="open-work-item" data-target={target}>
      <span className="icon i-lucide-github" aria-hidden />
      {t('recap.openWork')}
    </Dialog.Trigger>
  )
}

export function GitHubWorkButton({
  launch = false,
  onVisit,
}: {
  launch?: boolean
  onVisit?: () => void
}) {
  const { account } = useGitHub()
  const { t } = useTranslation()
  if (account?.state !== 'connected') return null
  const icon = <span className="icon i-lucide-github" aria-hidden />
  return (
    <Dialog.Trigger
      handle={handle}
      className={launch ? 'open gh-launch work-entry' : 'work-entry'}
      onClick={onVisit}
      title={t('work.title')}
      aria-label={t('work.title')}
    >
      {launch ? <span className="launch-icon">{icon}</span> : icon}
      <span>{launch ? t('work.title') : t('work.github')}</span>
      {launch && <span className="icon i-lucide-arrow-right" aria-hidden />}
    </Dialog.Trigger>
  )
}

export function GitHubWorkspace({ collection }: { collection?: CollectionView }) {
  const { account } = useGitHub()
  return account?.state === 'connected' ? (
    <Workspace key={account.version} account={account} collection={collection} />
  ) : null
}

function useRoleLabels() {
  const { t } = useTranslation()
  return {
    all: t('work.all'),
    authored: t('work.authored'),
    reviews: t('work.reviews'),
    assigned: t('work.assigned'),
  }
}

function Header({
  session,
  login,
  library,
  toggle,
  attention,
  reviewing,
}: {
  session: Session
  login: string
  library: boolean
  toggle: () => void
  attention: number
  reviewing: boolean
}) {
  const { t } = useTranslation()
  const [target, setTarget] = useState('')
  return (
    <header className="work-toolbar">
      <Dialog.Close className="work-back" aria-label={t('work.exit')} title={t('work.exit')}>
        <span className="icon i-lucide-arrow-left" aria-hidden />
        Kiroku
      </Dialog.Close>
      <Dialog.Title>
        <span className="icon i-lucide-github" aria-hidden />
        {t('work.github')} <small>@{login}</small>
      </Dialog.Title>
      {!library && !session.offline && (
        <form
          className="work-link"
          onSubmit={(event) => {
            event.preventDefault()
            if (!target.trim()) return
            void session.load({ kind: 'read', target: target.trim() })
            setTarget('')
          }}
        >
          <span className="icon i-lucide-link-2" aria-hidden />
          <input
            aria-label={t('work.link')}
            placeholder={t('work.link')}
            autoComplete="off"
            spellCheck={false}
            maxLength={2048}
            value={target}
            onChange={(event) => setTarget(event.target.value)}
          />
          <button disabled={!target.trim()} type="submit">
            {t('work.open')}
          </button>
        </form>
      )}
      {!library && !session.offline && session.recent.length > 0 && (
        <select
          aria-label={t('work.recent')}
          value=""
          onChange={(event) => {
            if (event.target.value) void session.load({ kind: 'read', target: event.target.value })
          }}
        >
          <option value="">{t('work.recent')}</option>
          {session.recent.map((item) => (
            <option key={item.id} value={item.url}>
              {item.repo} #{item.number} · {item.title}
            </option>
          ))}
        </select>
      )}
      <button
        className="shelf-toggle"
        aria-pressed={library}
        title={t('offlineWork.device')}
        onClick={toggle}
        disabled={reviewing}
      >
        <span
          className={library ? 'icon i-lucide-arrow-left' : 'icon i-lucide-library'}
          aria-hidden
        />
        {library ? t('offlineWork.backToWork') : t('offlineWork.library')}
        {!library && attention > 0 && (
          <strong aria-label={t('offlineWork.attention', { value: attention })}>{attention}</strong>
        )}
      </button>
    </header>
  )
}

function Lifecycle({ item }: { item: WorkItem }) {
  const { t } = useTranslation()
  return (
    <>
      {item.state === 'MERGED'
        ? t('savedStatus.merged')
        : item.state === 'CLOSED'
          ? t('savedStatus.closed')
          : item.pull?.draft
            ? t('savedStatus.draft')
            : t('savedStatus.open')}
    </>
  )
}

function Rows({
  rows,
  session,
  title,
}: {
  rows: ClassifiedRow[]
  session: Session
  title: string
}) {
  const labels = useRoleLabels()
  const statuses = useWorkLabels()
  if (!rows.length) return null
  return (
    <section className="work-group" aria-label={title}>
      <h2>
        {title} <small>{rows.length}</small>
      </h2>
      <div className="work-rows">
        {rows.map(({ item, roles, status }) => (
          <button
            key={item.id}
            className="work-row"
            aria-current={session.thread?.item.id === item.id}
            onClick={() => void session.load({ kind: 'read', target: item.url })}
          >
            <span
              aria-hidden
              className={item.pull ? 'icon i-lucide-git-pull-request' : 'icon i-lucide-circle-dot'}
            />
            <span className="work-summary">
              <strong>{item.title}</strong>
              <small>
                {item.repo} #{item.number} · {roles.map((role) => labels[role]).join(' · ')}
              </small>
            </span>
            <span className="work-label" data-status={status}>
              {statuses[status]}
              {status !== 'failed' &&
                (item.pull?.checks === 'FAILURE' || item.pull?.checks === 'ERROR') && (
                  <span data-status="failed"> · {statuses.failed}</span>
                )}
            </span>
          </button>
        ))}
      </div>
    </section>
  )
}

function Overview({ session }: { session: Session }) {
  const { t } = useTranslation()
  const labels = useRoleLabels()
  const [role, setRole] = useState<WorkRole | 'all'>('all')
  const [selectedRepo, setRepo] = useState('')
  const [query, setQuery] = useState('')
  const { list, pending } = session
  const loaded = list?.rows ?? []
  const repositories = [...new Set(loaded.map((row) => row.item.repo))].sort()
  const repo = repositories.includes(selectedRepo) ? selectedRepo : ''
  const rows = filterWork(loaded, role, repo, query)
  const grouped = groupWork(rows, session.waits)
  const scopes = role === 'all' ? roles : [role]
  return (
    <section className="work-list" aria-label={t('work.title')}>
      <div className="work-inner">
        <div className="work-heading">
          <h1>{t('work.overview')}</h1>
          {list && <small>{t('work.count', { shown: rows.length, total: loaded.length })}</small>}
          <button
            className="work-refresh"
            aria-label={t('work.refresh')}
            title={t('work.refresh')}
            disabled={!!pending}
            onClick={() => void session.load({ kind: 'overview' })}
          >
            <span aria-hidden className="icon i-lucide-refresh-cw" />
          </button>
        </div>
        <div className="work-filters">
          <label className="work-search">
            <span className="icon i-lucide-search" aria-hidden />
            <input
              type="search"
              value={query}
              aria-label={t('work.filter')}
              placeholder={t('work.filter')}
              onChange={(event) => setQuery(event.target.value)}
            />
          </label>
          <select
            aria-label={t('work.repo')}
            value={repo}
            onChange={(event) => setRepo(event.target.value)}
          >
            <option value="">{t('work.allRepos')}</option>
            {repositories.map((name) => (
              <option key={name}>{name}</option>
            ))}
          </select>
        </div>
        <div className="work-roles">
          {(['all', ...roles] as const).map((key) => (
            <button key={key} aria-pressed={role === key} onClick={() => setRole(key)}>
              {labels[key]}
            </button>
          ))}
        </div>
        {list?.partial && (
          <p className="work-notice" role="status">
            {t('work.partial')}
          </p>
        )}
        {list && !rows.length && (
          <p className="work-empty">{loaded.length ? t('work.noMatch') : t('work.empty')}</p>
        )}
        <Rows rows={grouped.mine} session={session} title={t('workState.mine')} />
        <Rows rows={grouped.waiting} session={session} title={t('workState.waiting')} />
        <Rows rows={grouped.other} session={session} title={t('workState.other')} />
        <div className="work-pages">
          {scopes.map((key) => {
            const cursor = list?.next[key]
            return (
              cursor && (
                <button
                  key={key}
                  disabled={!!pending}
                  onClick={() => void session.load({ kind: 'more', role: key, cursor })}
                >
                  <span className="icon i-lucide-chevron-down" aria-hidden />
                  {t('work.more', { role: labels[key] })}
                </button>
              )
            )
          })}
        </div>
      </div>
    </section>
  )
}

export function Reader({
  earlier,
  embedded = false,
  session,
  collection,
  reviewing,
  onFocusChange,
}: {
  session: Session
  embedded?: boolean
  earlier?: ReactNode
  collection?: CollectionView
  reviewing: boolean
  onFocusChange: (full: boolean) => void
}) {
  const { visits, links } = session
  const visit = visits.items[visits.index]
  const initial = visit?.position
  const reader = useRef<HTMLElement>(null)
  const [selected, selectReply] = useState<{ id: string; level?: Level } | undefined>(
    initial?.reply,
  )
  const [anchor, setAnchor] = useState<string | undefined>(initial?.anchor)
  const [unavailable, miss] = useState(false)
  function focusSource(id?: string) {
    const node = id
      ? Array.from(reader.current?.querySelectorAll<HTMLElement>('[data-comment]') ?? []).find(
          (node) => node.dataset.comment === id,
        )
      : reader.current?.querySelector<HTMLElement>('[data-description]')
    if (!node) {
      miss(true)
      return
    }
    miss(false)
    setAnchor(id)
    node.focus({ preventScroll: true })
    node.scrollIntoView({ block: 'center' })
  }
  useLayoutEffect(() => {
    if (!reader.current || !initial) return
    if (initial.anchor) focusSource(initial.anchor)
    else reader.current.scrollTop = initial.top
  }, [initial])
  function navigate(to: number | 'link', id: string, record?: string) {
    if (session.pending) return
    const from = { top: reader.current?.scrollTop ?? 0, anchor, reply: selected }
    const move = { to, from, record }
    if (id === session.thread?.item.id) session.visitLocal(id, move)
    else void session.load({ kind: 'resume', id }, move)
  }
  const reply = selected?.id
  const { account } = useGitHub()
  const replyAnchor = useRef<HTMLButtonElement>(null)
  const { t, i18n } = useTranslation()
  const title = useRef<HTMLHeadingElement>(null)
  const { thread } = session
  useEffect(() => {
    if (!initial?.anchor) title.current?.focus({ preventScroll: true })
  }, [thread?.item.id, initial])
  const record =
    visit?.record &&
    collection &&
    thread &&
    related(collection, thread.item).find((link) => link.selection === visit.record)
  useLayoutEffect(() => {
    if (visit?.record && !record) session.recordUnavailable(visit.record)
  }, [visit, record, session])
  if (!thread) return null
  const row = session.list?.rows.find((row) => row.item.id === thread.item.id) ?? {
    item: session.recent.find((entry) => entry.id === thread.item.id) ?? thread.item,
    roles: [],
  }
  const { item } = row
  const linked = collection?.recordLinks?.some(
    (link) =>
      link.repo.toLowerCase() === item.repo.toLowerCase() &&
      link.target === item.number &&
      link.pull === !!item.pull,
  )
  const missing = reply && !thread.comments.some((c) => c.id === reply)
  const stale =
    item.updatedAt !== thread.item.updatedAt || item.pull?.head !== thread.item.pull?.head
  const stamp = (when: string) =>
    new Date(when).toLocaleString(i18n.language, { dateStyle: 'medium', timeStyle: 'short' })
  return (
    <article className="work-reader" ref={reader} key={item.id}>
      <header>
        {!embedded && (
          <button onClick={session.closeReader}>
            <span className="icon i-lucide-arrow-left" aria-hidden />
            {t('work.overview')}
          </button>
        )}
        <History
          visits={visits}
          pending={!!session.pending}
          move={(index) => navigate(index, visits.items[index].id)}
        />
        <button
          disabled={!!session.pending}
          onClick={() => void session.load({ kind: 'read', target: item.url })}
        >
          {t('workState.refresh')}
        </button>
        <button onClick={() => void session.browser(item.url)}>
          {t('work.browser')}
          <span className="icon i-lucide-arrow-up-right" aria-hidden />
        </button>
      </header>
      <div className="work-article">
        <small>
          {item.repo} #{item.number} · <Lifecycle item={item} />
        </small>
        <h2 tabIndex={-1} ref={title}>
          {item.title}
        </h2>
        {record && collection ? (
          <div className="recap">
            <LinkedRecord
              key={collection.viewId + record.recordRef}
              view={collection}
              link={record}
              onUnavailable={() => session.recordUnavailable(record.selection)}
              item={item}
              full
            />
          </div>
        ) : (
          <>
            {visits.missingRecord && <p role="status">{t('workLinks.recordMissing')}</p>}
            <small>
              {item.author && '@' + item.author + ' · '}
              {t('work.updated', { date: stamp(item.updatedAt) })}
            </small>
            <WorkDetails
              row={row}
              since={session.waits.get(item.id)}
              toggleWait={() => session.toggleWait(item)}
            />
            {stale ? (
              <div className="work-action">
                <small role="status">{t('workState.stale')}</small>
              </div>
            ) : (
              <>
                {account && (
                  <ReviewPanel
                    item={item}
                    account={account}
                    onFocusChange={onFocusChange}
                    observeHead={() => session.observeHead(item.id, session.evidenceVersion)}
                    onSubmitted={() => session.reviewSubmitted(item.id)}
                  />
                )}
                {account && !reviewing && !session.pending && !session.offline && (
                  <PullActions
                    item={item}
                    account={account}
                    onRefresh={() => void session.load({ kind: 'read', target: item.url })}
                  />
                )}
                {account && !reviewing && !session.pending && !session.offline && (
                  <OfflineControls
                    account={account}
                    item={thread.item}
                    activity={stale ? undefined : thread.activity}
                  />
                )}
                {thread.headMoved && <p role="status">{t('ciReader.headMoved')}</p>}
                {account && (
                  <ChecksPanel
                    renderRun={({ reader, run, jobs }) => (
                      <RerunAction
                        account={account}
                        reader={reader}
                        run={run}
                        jobs={jobs}
                        onRefresh={() => void session.load({ kind: 'read', target: item.url })}
                      />
                    )}
                    suspended={reviewing}
                    account={account}
                    item={item}
                    evidenceVersion={session.evidenceVersion}
                    observeHead={session.observeHead}
                  />
                )}
                <p tabIndex={-1} data-description="true">
                  {thread.body || t('work.noBody')}
                </p>
                {missing && <small role="status">{t('recap.lost')}</small>}
                {collection && linked && (!reply || missing) && (
                  <Recap key="direct" item={item} view={collection} />
                )}

                <h3>{t('work.comments')}</h3>
                {thread.partial && (earlier ?? <small>{t('work.preview')}</small>)}
                {!thread.partial && !thread.comments.length && <p>{t('work.noComments')}</p>}
                {thread.comments.map((comment, index) => (
                  <section
                    key={comment.id ?? index}
                    data-comment={comment.id}
                    data-selected={!!comment.id && comment.id === anchor}
                    tabIndex={-1}
                  >
                    <strong>
                      {comment.author ? '@' + comment.author : t('work.unknownAuthor')}
                    </strong>{' '}
                    <small>{stamp(comment.createdAt)}</small>
                    <p>{comment.body}</p>
                    {comment.id && (
                      <button
                        disabled={!!session.pending}
                        aria-label={t('workLinks.from')}
                        title={t('workLinks.from')}
                        aria-pressed={anchor === comment.id}
                        onClick={() => {
                          setAnchor(comment.id)
                          miss(false)
                          links.current?.reveal()
                        }}
                      >
                        <span className="icon i-lucide-link-2" aria-hidden />
                      </button>
                    )}
                    {linked && comment.id && (
                      <button
                        ref={reply === comment.id ? replyAnchor : undefined}
                        className="recap-anchor"
                        aria-pressed={reply === comment.id}
                        onClick={() => {
                          setAnchor(comment.id)
                          selectReply(
                            !comment.id || reply === comment.id ? undefined : { id: comment.id },
                          )
                        }}
                      >
                        {t('recap.open')}
                      </button>
                    )}
                    {linked && collection && comment.id && reply === comment.id && (
                      <ReplyAnchor.Provider value={replyAnchor}>
                        <Recap
                          key={comment.id}
                          reply={comment.id}
                          item={item}
                          view={collection}
                          choice={selected?.level}
                          chooseLevel={(level) =>
                            selectReply((current) =>
                              current?.id === comment.id && current
                                ? { ...current, level }
                                : current,
                            )
                          }
                        />
                      </ReplyAnchor.Provider>
                    )}
                  </section>
                ))}
                {account && (
                  <Related
                    ref={links}
                    key={thread.confirmed}
                    autoOpen={visits.index > 0}
                    openRecord={(record) => navigate('link', item.id, record)}
                    item={item}
                    version={account.version}
                    collection={collection}
                    busy={!!session.pending}
                    comment={thread.comments.find((row) => !!anchor && row.id === anchor)}
                    follow={(link) => navigate('link', link.id)}
                    source={focusSource}
                  />
                )}
                {unavailable && <small role="status">{t('workLinks.missing')}</small>}
              </>
            )}
          </>
        )}
      </div>
    </article>
  )
}

function Workspace({ account, collection }: { account: Account; collection?: CollectionView }) {
  const { t } = useTranslation()
  const [reviewing, setReviewing] = useState(false)
  const [library, setLibrary] = useState(false)
  const [counts, setCounts] = useState<OfflineCounts>()
  const session = useGitHubWork(account)
  const { error, pending, destination, thread, load, offline } = session
  const retry = () =>
    void load(destination?.id ? { kind: 'resume', id: destination.id } : { kind: 'overview' })
  const message =
    error === 'invalid'
      ? t('work.invalid')
      : error === 'limited'
        ? t('work.limited')
        : error === 'account'
          ? t('work.account')
          : error === 'inaccessible'
            ? t('work.inaccessible')
            : t('work.unavailable')
  return (
    <>
      <OfflineTracker account={account} onCounts={setCounts} />
      <Dialog.Root
        handle={handle}
        open={session.open}
        onOpenChange={(open, details) => {
          setLibrary(false)
          session.toggle(open, details.trigger?.getAttribute('data-target') ?? undefined)
        }}
      >
        <Dialog.Portal>
          <Dialog.Popup
            className="github-work"
            onKeyDown={(event) => {
              if (event.metaKey && event.key.toLowerCase() === 'r') {
                event.stopPropagation()
                event.preventDefault()
                if (!library && !reviewing && !pending && !event.repeat) retry()
              }
            }}
          >
            <Header
              key={String(offline)}
              session={session}
              login={account.login}
              library={library}
              reviewing={reviewing}
              toggle={() => setLibrary(!library)}
              attention={counts?.attention ?? 0}
            />
            {library ? (
              <OfflineManager
                account={account}
                open={(target) => {
                  if (offline) return
                  setLibrary(false)
                  void load({ kind: 'read', target })
                }}
              />
            ) : (
              <>
                {error && (
                  <p className="work-notice" role="alert">
                    {message}
                  </p>
                )}
                {pending && (
                  <p className="work-loading" role="status">
                    {t('work.loading')}
                  </p>
                )}
                {offline ? (
                  <div className="work-resume" role="status">
                    <span aria-hidden className="icon i-lucide-wifi-off" />
                    <h1>{t('work.offline')}</h1>
                    <p>{t('work.offlineNote')}</p>
                  </div>
                ) : destination ? (
                  <div className="work-resume">
                    <span aria-hidden className="icon i-lucide-lock-keyhole" />
                    <h1>{t('work.resumeTitle')}</h1>
                    <p>{t('work.resumeNote', { login: account.login })}</p>
                    <button disabled={!!pending} onClick={retry}>
                      {destination.id ? t('work.resume') : t('work.overview')}
                    </button>
                    {destination.id && (
                      <button disabled={!!pending} onClick={() => void load({ kind: 'overview' })}>
                        {t('work.overview')}
                      </button>
                    )}
                  </div>
                ) : (
                  <div
                    className="work-body"
                    data-reading={!!thread}
                    data-list={!!session.list && !reviewing}
                  >
                    <Overview session={session} />
                    <Reader
                      reviewing={reviewing}
                      onFocusChange={setReviewing}
                      key={thread?.item.id + '-' + session.visits.index}
                      session={session}
                      collection={collection}
                    />
                  </div>
                )}
              </>
            )}
          </Dialog.Popup>
        </Dialog.Portal>
      </Dialog.Root>
    </>
  )
}
