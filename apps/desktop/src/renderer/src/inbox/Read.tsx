import { Dialog } from '@base-ui/react/dialog'
import { InboxNavigation } from './button'
import { ArchiveReview } from './records/ArchiveReview'
import {
  Fragment,
  useContext,
  useEffect,
  useLayoutEffect,
  useEffectEvent,
  useRef,
  useState,
} from 'react'
import { useTranslation } from 'react-i18next'
import type { Account } from '../../../shared/accounts'
import type { CollectionView, RecordDetail } from '../../../shared/bridge'
import type { WorkComment } from '@kiroku/github-sync/work'
import type { InboxThread, InboxOutput } from '../../../shared/inbox'
import { Reader } from '../GitHubWorkspace'
import { useGitHubWork } from '../useGitHubWork'
import { latestComment, onVisible } from './visible'

interface ConversationProps {
  account: Account
  item: InboxThread
  collection?: CollectionView
  displayed: () => void
  unavailable: () => void
}

function Earlier({
  account,
  item,
  recent,
}: {
  account: Account
  item: InboxThread
  recent: WorkComment[]
}) {
  const { t, i18n } = useTranslation()
  const [past, set] = useState<InboxOutput['history']>()
  const [busy, load] = useState(false)
  const [failed, fail] = useState(false)
  async function back() {
    load(true)
    fail(false)
    const { activity, id, updatedAt } = item
    const reply = await window.kiroku
      .githubInbox({
        version: account.version,
        request: { kind: 'history', activity, id, updatedAt, cursor: past?.cursor },
      })
      .catch(() => undefined)
    load(false)
    const page = reply?.status === 'ok' && reply.data.outcome === 'ok' && reply.data.history
    if (!page) return fail(true)
    // The first request overlaps the preview. A changed or missing boundary
    // means we cannot claim that this is a continuous conversation.
    const boundary =
      past || !recent.length
        ? page.comments.length
        : page.comments.findIndex((c) => c.id === recent[0].id)
    if (boundary < 0) return fail(true)
    const previous = past?.comments ?? []
    const ids = new Set([...previous, ...recent].map((c) => c.id))
    const earlier = page.comments.slice(0, boundary).filter((c) => !ids.has(c.id))
    set({ comments: [...earlier, ...previous], cursor: page.cursor })
  }
  return (
    <>
      {(!past || past.cursor) && (
        <button type="button" className="gh-link" disabled={busy} onClick={back}>
          {busy ? t('work.loading') : t('triage.earlier')}
        </button>
      )}
      {failed && <small role="alert">{t('triage.historyFailed')}</small>}
      {past?.comments.map((c) => (
        <section key={c.id}>
          <strong>{c.author ? '@' + c.author : t('work.unknownAuthor')}</strong>{' '}
          <small>
            {new Date(c.createdAt).toLocaleString(i18n.language, {
              dateStyle: 'medium',
              timeStyle: 'short',
            })}
          </small>
          <p>{c.body}</p>
        </section>
      ))}
    </>
  )
}

export function Conversation({
  account,
  item,
  collection,
  displayed,
  unavailable,
}: ConversationProps) {
  const session = useGitHubWork(account, true)
  const { t } = useTranslation()
  const [reviewing, review] = useState(false)
  const root = useRef<HTMLDivElement>(null)
  const { thread, pending, error, visits } = session
  const open = useEffectEvent((target: string) => void session.load({ kind: 'read', target }))
  useEffect(() => {
    const target = item.target
    if (!target) return
    let current = true
    queueMicrotask(() => {
      if (current) open(target)
    })
    return () => {
      current = false
    }
  }, [item.target])
  useEffect(() => {
    if (
      !thread &&
      !pending &&
      (error === 'inaccessible' || (item.saved && error === 'unavailable'))
    )
      unavailable()
  }, [error, thread, pending, item.saved, unavailable])
  const latest = thread && latestComment(item, thread.item.url, thread.comments)
  useLayoutEffect(() => {
    if (pending || error || !latest || visits.index !== 0 || reviewing) return
    const source = Array.from(root.current?.querySelectorAll<HTMLElement>('[data-comment]') ?? [])
      .find((node) => node.dataset.comment === latest)
      ?.querySelector('p')
    if (!source) return
    source.scrollIntoView({ block: 'center' })
    return onVisible(source, displayed)
  }, [pending, error, latest, reviewing, visits.index, displayed])
  return (
    <div ref={root} className="github-work">
      {pending && (
        <p className="work-loading" role="status">
          {t('work.loading')}
        </p>
      )}
      {error ? (
        <p role="alert" className="work-notice">
          {error === 'inaccessible' ? t('work.inaccessible') : t('work.unavailable')}
          {item.target && (
            <button
              disabled={!!pending}
              onClick={() => void session.load({ kind: 'read', target: item.target! })}
            >
              {t('workState.refresh')}
            </button>
          )}
        </p>
      ) : (
        thread &&
        thread.item.url === item.target &&
        !latest &&
        item.unread &&
        !item.done && (
          <p className="work-notice" role="status">
            {t('triage.readHint')}
          </p>
        )
      )}
      <Reader
        key={thread?.item.id + '-' + visits.index}
        embedded
        earlier={
          thread && thread.item.url === item.target ? (
            <Earlier
              key={item.activity + '-' + thread.confirmed}
              account={account}
              item={item}
              recent={thread.comments}
            />
          ) : undefined
        }
        session={session}
        collection={collection}
        reviewing={reviewing}
        onFocusChange={review}
      />
    </div>
  )
}

export interface Passage {
  viewId: string
  recordRef: string
  line?: number
  evidence?: number[]
  correction?: string
  displayed?: () => void
}

export function RecordPassage({ passage, close }: { passage: Passage; close: () => void }) {
  const { viewId, recordRef, line, displayed } = passage
  const { t } = useTranslation()
  const marks = useRef<HTMLDivElement>(null)
  const change = useContext(InboxNavigation)?.local?.corrections?.find(
    (c) => c.id === passage.correction,
  )
  const required = [
    ...new Set([line, ...(passage.evidence ?? [])].filter((n): n is number => !!n)),
  ].sort((a, b) => a - b)
  const [detail, setDetail] = useState<RecordDetail | null>()
  useEffect(() => {
    let live = true
    void window.kiroku.getRecord({ viewId, recordRef }).then(
      (reply) => {
        if (live)
          setDetail(reply.status === 'ok' && reply.data.recordRef === recordRef ? reply.data : null)
      },
      () => {
        if (live) setDetail(null)
      },
    )
    return () => {
      live = false
    }
  }, [viewId, recordRef])
  useLayoutEffect(() => {
    if (!detail || !marks.current || !displayed) return
    const nodes = Array.from(marks.current.querySelectorAll('mark'))
    if (
      !nodes.length ||
      nodes.length !== (change ? change.cases.length * 2 : required.length) ||
      nodes.some((node) => !node.textContent?.trim())
    )
      return
    if (!change) nodes[0].scrollIntoView({ block: 'center' })
    const pending = new Set(nodes)
    const stop = nodes.map((node) =>
      onVisible(node, () => {
        pending.delete(node)
        if (!pending.size) displayed()
      }),
    )
    return () => stop.forEach((release) => release())
  }, [detail, displayed, required.length, change])
  const lines = detail?.text.split(/\r?\n/)
  return (
    <Dialog.Root
      defaultOpen
      onOpenChange={(next) => {
        if (!next) close()
      }}
    >
      <Dialog.Portal>
        <Dialog.Backdrop className="shade over" />
        <Dialog.Popup className="recap-preview">
          <header>
            <Dialog.Title>{line ? t('sourceLine', { line }) : t('triage.openRecord')}</Dialog.Title>
            <Dialog.Close>{t('recap.return')}</Dialog.Close>
          </header>
          <div className="recap-body" ref={marks}>
            {detail === null || (passage.correction && !change) ? (
              <p role="alert">{t('triage.missingRecord')}</p>
            ) : !detail ? (
              <p role="status">{t('triage.loading')}</p>
            ) : change ? (
              <ArchiveReview key={change.id} change={change} lines={lines} />
            ) : lines && line && lines[line - 1]?.trim() ? (
              <pre>
                {required.map((n, i) => (
                  <Fragment key={n}>
                    {lines.slice(required[i - 1] ?? 0, n - 1).join('\n')}
                    {n > (required[i - 1] ?? 0) + 1 && '\n'}
                    <mark>{lines[n - 1]}</mark>
                    {'\n'}
                  </Fragment>
                ))}
                {lines.slice(required.at(-1)).join('\n')}
              </pre>
            ) : (
              <pre>{detail.text}</pre>
            )}
          </div>
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  )
}
