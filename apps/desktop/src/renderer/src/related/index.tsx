import { useEffect, useEffectEvent, useImperativeHandle, useRef, useState, type Ref } from 'react'
import { useTranslation } from 'react-i18next'
import type { WorkItem, WorkComment, WorkResult } from '@kiroku/github-sync/work'
import type { RelatedLink, RelatedGroup, RelatedOutput } from '../../../shared/related'
import { omitDenied } from '../../../shared/related'
import type { CollectionView, WorkScope } from '../../../shared/bridge'
import { related } from '../recap/context'
import { useCheckLabels } from '../GitHubWorkStatus'
import { nextRead, type Visits } from './visits'
import './related.css'

type Thread = Extract<WorkResult, { kind: 'thread' }>

export function History({
  visits,
  move,
  pending,
}: {
  visits: Visits
  move: (index: number) => void
  pending: boolean
}) {
  const { t } = useTranslation()
  if (visits.items.length < 2) return null
  const { items, index } = visits
  return (
    <nav className="related-history" aria-label={t('workLinks.position')}>
      <button
        aria-label={t('workLinks.back')}
        title={t('workLinks.back')}
        disabled={pending || index === 0}
        onClick={() => move(index - 1)}
      >
        <span aria-hidden className="icon i-lucide-chevron-left" />
      </button>
      <button
        aria-label={t('workLinks.forward')}
        title={t('workLinks.forward')}
        disabled={pending || index === items.length - 1}
        onClick={() => move(index + 1)}
      >
        <span aria-hidden className="icon i-lucide-chevron-right" />
      </button>
      <button disabled={pending || index === 0} onClick={() => move(0)}>
        {items[0].position?.anchor ? t('workLinks.originComment') : t('workLinks.origin')}
      </button>
    </nav>
  )
}

function Handoff({ item, comment }: { item: WorkItem; comment?: WorkComment }) {
  const { t } = useTranslation()
  const [copy, setCopy] = useState<'done' | 'blocked'>()
  // Never turn comment text or a title into instructions in a record.
  const content = [
    (item.pull ? 'PR' : 'Issue') + ' · ' + item.repo + ' #' + item.number,
    item.url,
    comment?.url && 'Comment · ' + comment.url,
    item.pull?.head && 'Head · ' + item.pull.head,
    'Updated · ' + item.updatedAt,
  ]
    .filter(Boolean)
    .join('\n')
  return (
    <details className="related-handoff" onToggle={() => setCopy(undefined)}>
      <summary>{t('workLinks.handoff')}</summary>
      <p>{t('workLinks.hint')}</p>
      {comment && !comment.url && <small>{t('workLinks.noUrl')}</small>}
      <pre>{content}</pre>
      <button
        onClick={async () => {
          try {
            await navigator.clipboard.writeText(content)
            setCopy('done')
          } catch {
            setCopy('blocked')
          }
        }}
      >
        {t('workLinks.copy')}
      </button>
      {copy && (
        <small role="status">
          {copy === 'done' ? t('workLinks.copied') : t('workLinks.blocked')}
        </small>
      )}
    </details>
  )
}

function Links({
  group,
  thread,
  current,
  follow,
  source,
  busy,
}: {
  group: RelatedGroup
  thread: Thread
  current: WorkItem
  follow: (link: RelatedLink) => void
  source: (id?: string) => void
  busy: boolean
}) {
  const { t } = useTranslation()
  const checks = useCheckLabels()
  const [expanded, expand] = useState(false)
  const { stack, links } = group
  const direct = links.filter((l) => l.closing)
  const mentions = links.filter((l) => !l.closing)
  function row(entry: RelatedLink) {
    const active = entry.id === current.id
    const { outgoing } = entry
    const visibleDigest = outgoing?.comment
      ? thread.comments.find((comment) => comment.id === outgoing.comment)?.sourceDigest
      : thread.sourceDigest
    return (
      <div key={entry.id} className="related-row" aria-current={active || undefined}>
        <button className="related-link" disabled={active || busy} onClick={() => follow(entry)}>
          <small>
            {entry.pull ? t('workLinks.pr') : t('workLinks.issue')} · {entry.repo} #{entry.number} ·{' '}
            {entry.state === 'OPEN'
              ? t('savedStatus.open')
              : entry.state === 'MERGED'
                ? t('savedStatus.merged')
                : t('savedStatus.closed')}
          </small>
          <strong>{entry.title}</strong>
        </button>
        <div>
          {entry.checks && (
            <small data-checks={entry.checks}>
              {t('workState.checks')} · {checks[entry.checks]}
            </small>
          )}
          {active && <small>{t('workLinks.here')}</small>}
          {entry.closing && (
            <small>{entry.pull ? t('workLinks.mayClose') : t('workLinks.addresses')}</small>
          )}
          {entry.incoming && <small>{t('workLinks.incoming')}</small>}
          {outgoing &&
            (outgoing.digest && visibleDigest === outgoing.digest ? (
              <button title={t('workLinks.source')} onClick={() => source(outgoing.comment)}>
                {t('workLinks.outgoing')} ↗
              </button>
            ) : (
              <small>{t('workLinks.refreshSource')}</small>
            ))}
        </div>
      </div>
    )
  }
  const adjacent = (index: number, towardBase: boolean) => {
    const entry = stack?.entries[index]
    const label = towardBase ? t('workLinks.base') : t('workLinks.top')
    return (
      <button title={entry?.title} disabled={busy || !entry} onClick={() => entry && follow(entry)}>
        {towardBase && <span className="icon i-lucide-arrow-down" aria-hidden />}
        {label}
        {entry && ' #' + entry.number}
        {!towardBase && <span className="icon i-lucide-arrow-up" aria-hidden />}
      </button>
    )
  }
  return (
    <>
      {stack && (
        <div className="related-stack">
          {adjacent(stack.position - 2, true)}
          <button
            className="stack-toggle"
            aria-expanded={expanded}
            onClick={() => expand(!expanded)}
          >
            <span
              aria-hidden
              className={expanded ? 'icon i-lucide-chevron-down' : 'icon i-lucide-chevron-right'}
            />
            {t('workLinks.step', { position: stack.position, size: stack.entries.length })}
          </button>
          {adjacent(stack.position, false)}
          {expanded && (
            <section>
              {stack.entries.slice().reverse().map(row)}
              <small>
                {t('workLinks.trunk')} · {stack.base}
              </small>
            </section>
          )}
        </div>
      )}
      {direct.map(row)}
      {mentions.length > 0 && (
        <details>
          <summary>{t('workLinks.citations', { total: mentions.length })}</summary>
          {mentions.map(row)}
        </details>
      )}
      {!stack && !links.length && !group.partial && <small>{t('workLinks.empty')}</small>}
      <small>{group.partial ? t('workLinks.partial') : t('workLinks.scan')}</small>
    </>
  )
}

export interface RelatedControl {
  reveal(): void
  deny(ticket: number, scope?: WorkScope): void
}
export function Related({
  ref,
  item,
  thread,
  comment,
  version,
  autoOpen,
  openRecord,
  collection,
  busy,
  follow,
  source,
}: {
  ref: Ref<RelatedControl>
  version: string
  autoOpen?: boolean
  openRecord: (record: string) => void
  item: WorkItem
  thread: Thread
  comment?: WorkComment
  collection?: CollectionView
  busy: boolean
  follow: (link: RelatedLink) => void
  source: (comment?: string) => void
}) {
  const { t } = useTranslation()
  const [opened, show] = useState(!!autoOpen)
  const denied = useRef<WorkScope[]>([])
  const [data, put] = useState<RelatedOutput>()
  const [loading, wait] = useState(false)
  const seq = useRef(0)
  const region = useRef<HTMLDivElement>(null)
  const records = collection ? related(collection, item) : []
  function deny(ticket: number, scope?: WorkScope) {
    if (ticket < seq.current) return
    if (!scope) {
      seq.current = nextRead()
      wait(false)
      put(undefined)
      show(false)
      return
    }
    denied.current.push(scope)
    put((current) => (current?.kind === 'links' ? omitDenied(current, scope) : current))
  }
  async function refresh() {
    if (loading || busy) return
    denied.current = []
    const ticket = nextRead()
    seq.current = ticket
    wait(true)
    put(undefined)
    const { id, repo, number, pull } = item
    const response = await window.kiroku.githubRelated({
      version,
      started: ticket,
      request: { id, repo, number, pull: !!pull },
    })
    if (ticket !== seq.current) return
    const output: RelatedOutput =
      response.status === 'ok' ? response.data : { kind: 'error', reason: 'unavailable' }
    put(output.kind === 'links' ? denied.current.reduce(omitDenied, output) : output)
    wait(false)
  }
  function reveal() {
    show(true)
    if (!data) void refresh()
    requestAnimationFrame(() => region.current?.scrollIntoView({ block: 'nearest' }))
  }
  useImperativeHandle(ref, () => ({ reveal, deny }))
  const restore = useEffectEvent(() => {
    if (!seq.current) void refresh()
  })
  useEffect(() => {
    if (autoOpen && !busy) restore()
  }, [autoOpen, busy])
  return (
    <div className="related" ref={region}>
      <div className="related-bar">
        <button
          disabled={busy}
          aria-expanded={opened}
          onClick={() => (opened ? show(false) : reveal())}
        >
          <span
            className={opened ? 'icon i-lucide-chevron-down' : 'icon i-lucide-chevron-right'}
            aria-hidden
          />
          {t('workLinks.title')}
        </button>
        {opened && (
          <button
            aria-label={t('workLinks.reload')}
            title={t('workLinks.reload')}
            disabled={busy || loading}
            onClick={() => void refresh()}
          >
            <span className="icon i-lucide-refresh-cw" aria-hidden />
          </button>
        )}
      </div>
      {opened && (
        <div className="related-content">
          {loading && <small role="status">{t('work.loading')}</small>}
          {data?.kind === 'error' && (
            <small role="alert">
              {data.reason === 'limited'
                ? t('work.limited')
                : data.reason === 'inaccessible'
                  ? t('work.inaccessible')
                  : t('work.unavailable')}
            </small>
          )}
          {data?.kind === 'links' && (
            <Links
              group={data}
              thread={thread}
              current={item}
              busy={busy}
              follow={follow}
              source={source}
            />
          )}
          {collection && records.length > 0 && (
            <details>
              <summary>{t('workLinks.records', { total: records.length })}</summary>
              {records.map((link) => (
                <button
                  key={link.selection}
                  disabled={busy}
                  onClick={() => openRecord(link.selection)}
                >
                  {link.project} · {link.number} {link.title}
                </button>
              ))}
            </details>
          )}
          <Handoff key={comment?.id + item.updatedAt} item={item} comment={comment} />
        </div>
      )}
    </div>
  )
}
