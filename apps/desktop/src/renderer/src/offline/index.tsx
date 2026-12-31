import { useEffect, useEffectEvent, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { WorkActivity, WorkItem } from '@kiroku/github-sync/work'
import type { Account } from '../../../shared/accounts'
import {
  checkInterval,
  copyLimit,
  destination,
  entryLimit,
  storageLimit,
  type OfflineCard,
  type OfflineCounts,
  type OfflineTarget,
  type SavedHeader,
} from '../../../shared/offline'
import { sessionKey, useLibrary } from './useLibrary'
import { SavedReader, Timestamp } from './Reader'
import './offline.css'

type Library = ReturnType<typeof useLibrary>
type Controls = { account: Account; item: WorkItem; activity?: WorkActivity }
type Manager = { account: Account; open: (url: string) => void }
type Tracker = { account: Account; onCounts?: (counts: OfflineCounts) => void }

function Feedback({ library }: { library: Library }) {
  const { t } = useTranslation()
  const { problem, busy, list, offline, run } = library
  if (busy) return <p role="status">{t('offlineWork.working')}</p>
  if (problem && problem !== 'ok')
    return (
      <p role="status">
        {t(`offlineWork.error.${problem}`)}
        {!list && (
          <button onClick={() => void run({ kind: 'list' })}>{t('offlineWork.reload')}</button>
        )}
      </p>
    )
  if (!list) return <p role="status">{t('offlineWork.loading')}</p>
  return offline ? <p role="status">{t('offlineWork.offline')}</p> : null
}

export function OfflineControls(props: Controls) {
  return <ItemControls key={sessionKey(props.account) + props.item.id} {...props} />
}

function ItemControls({ account, item, activity }: Controls) {
  const { t } = useTranslation()
  const library = useLibrary(account)
  const { list, busy, offline, run } = library
  const [expanded, setExpanded] = useState(false)
  const [diff, setDiff] = useState(false)
  const { id, repo, number } = item
  const target: OfflineTarget = { id, repo, number, pull: !!item.pull }
  const following = list?.cards.find(
    ({ follow }) => follow && !follow.locked && follow.header.id === id,
  )
  const saved = list?.cards.find(({ copy }) => copy && !copy.locked && copy.header.id === id)
  const copy = saved?.copy && !saved.copy.locked ? saved.copy : undefined
  // On reopening a window the encrypted selection may still be waiting
  // for its first poll. Only main can match it without revealing its title.
  const current = list?.follows ? activity : undefined
  const seen = useEffectEvent(() => {
    if (current) void run({ kind: 'seen', activity: current })
  })
  const read = useRef<string | null>(null)
  useEffect(() => {
    if (!current || busy || offline) return
    const stamp = JSON.stringify(current)
    if (stamp === read.current) return
    function displayed() {
      if (document.hidden || !document.hasFocus() || stamp === read.current) return
      read.current = stamp
      seen()
    }
    displayed()
    window.addEventListener('focus', displayed)
    document.addEventListener('visibilitychange', displayed)
    return () => {
      window.removeEventListener('focus', displayed)
      document.removeEventListener('visibilitychange', displayed)
    }
  }, [busy, current, offline])

  async function save() {
    const response = await run(
      copy && saved && (copy.diff || !diff)
        ? { kind: 'refresh', key: saved.key }
        : { kind: 'save', target, diff },
    )
    if (response?.outcome === 'ok') setExpanded(false)
  }

  return (
    <section className="shelf-controls" aria-label={t('offlineWork.device')}>
      <div className="shelf-actions">
        <button
          disabled={busy || !list || offline}
          title={t('offlineWork.independent')}
          onClick={() =>
            void run(
              following
                ? { kind: 'unfollow', key: following.key }
                : { kind: 'follow', target, activity },
            )
          }
        >
          <span aria-hidden className={following ? 'icon i-lucide-eye-off' : 'icon i-lucide-eye'} />
          {following ? t('offlineWork.unfollow') : t('offlineWork.follow')}
        </button>
        <button
          disabled={busy || !list || offline}
          aria-expanded={expanded}
          onClick={() => setExpanded(!expanded)}
        >
          <span aria-hidden className="icon i-lucide-hard-drive-download" />
          {copy ? t('offlineWork.saved') : t('offlineWork.save')}
        </button>
        {copy && (
          <small>
            {t('offlineWork.synced')} <Timestamp time={copy.syncedAt} />
          </small>
        )}
      </div>
      {expanded && (
        <div className="shelf-save">
          <p>{t('offlineWork.saveScope')}</p>
          <p>{t('offlineWork.boundary')}</p>
          {item.pull && (
            <label>
              <input
                type="checkbox"
                disabled={busy || copy?.diff}
                checked={copy?.diff || diff}
                onChange={(event) => setDiff(event.currentTarget.checked)}
              />
              {t('offlineWork.includeDiff')}
            </label>
          )}
          <div className="shelf-actions">
            <button
              className="shelf-primary"
              disabled={busy || offline || !list}
              onClick={() => void save()}
            >
              {copy ? t('offlineWork.update') : t('offlineWork.confirmSave')}
            </button>
            <button onClick={() => setExpanded(false)}>{t('offlineWork.cancel')}</button>
          </div>
        </div>
      )}
      <Feedback library={library} />
    </section>
  )
}

function Bytes({ value }: { value: number }) {
  const { i18n } = useTranslation()
  const [size, unit] =
    value >= 1024 ** 2
      ? ([1024 ** 2, 'MiB'] as const)
      : value >= 1024
        ? ([1024, 'KiB'] as const)
        : ([1, 'B'] as const)
  return (
    <>
      {(value / size).toLocaleString(i18n.language, { maximumFractionDigits: 1 })} {unit}
    </>
  )
}

function Title({ header }: { header: SavedHeader }) {
  const { t } = useTranslation()
  return (
    <div>
      <small>
        {header.repo} #{header.number} · {t(`offlineWork.${header.state}`)}
      </small>
      <h3>{header.title}</h3>
    </div>
  )
}

function CopyRow({ card, library }: { card: OfflineCard; library: Library }) {
  const { t } = useTranslation()
  const [confirm, setConfirm] = useState(false)
  const { busy, offline, run } = library
  const { key, copy } = card
  if (!copy) return null
  return (
    <article className="shelf-card">
      {copy.locked ? (
        <Locked />
      ) : (
        <>
          <Title header={copy.header} />
          <p>
            {t('offlineWork.synced')} <Timestamp time={copy.syncedAt} /> ·{' '}
            {t(copy.diff ? 'offlineWork.withDiff' : 'offlineWork.textOnly')}
          </p>
          {copy.missingPatches > 0 && (
            <p>{t('offlineWork.missing', { value: copy.missingPatches })}</p>
          )}
        </>
      )}
      <small>
        <Bytes value={copy.bytes} />
      </small>
      <div className="shelf-actions">
        {!copy.locked && (
          <button
            className="shelf-primary"
            disabled={busy}
            onClick={() => void run({ kind: 'open', key })}
          >
            {t('offlineWork.read')}
          </button>
        )}
        <button
          disabled={busy || offline}
          onClick={() => void run({ kind: copy.locked ? 'revalidate' : 'refresh', key })}
        >
          {copy.locked ? t('offlineWork.revalidate') : t('offlineWork.update')}
        </button>
        {!confirm && (
          <button disabled={busy} onClick={() => setConfirm(true)}>
            {t('offlineWork.delete')}
          </button>
        )}
      </div>
      {confirm && (
        <div className="shelf-save">
          <p>{t('offlineWork.deleteWarning')}</p>
          <div className="shelf-actions">
            <button
              className="shelf-remove"
              disabled={busy}
              onClick={() =>
                void run({ kind: 'delete', key, revision: copy.revision, confirmed: true })
              }
            >
              {t('offlineWork.confirmDelete')}
            </button>
            <button onClick={() => setConfirm(false)}>{t('offlineWork.cancel')}</button>
          </div>
        </div>
      )}
    </article>
  )
}

function Locked() {
  const { t } = useTranslation()
  return (
    <div>
      <h3>
        <span className="icon i-lucide-lock-keyhole" aria-hidden /> {t('offlineWork.locked')}
      </h3>
      <p>{t('offlineWork.hidden')}</p>
    </div>
  )
}

function FollowRow({
  card,
  library,
  open,
}: {
  card: OfflineCard
  library: Library
  open: Manager['open']
}) {
  const { t } = useTranslation()
  const { busy, offline, run } = library
  const { key, follow } = card
  if (!follow) return null
  return (
    <article className="shelf-card">
      {follow.locked ? (
        <Locked />
      ) : (
        <>
          <Title header={follow.header} />
          <p>
            {t('offlineWork.checked')} <Timestamp time={follow.checkedAt} />
            {follow.lastRead !== undefined && (
              <>
                {' '}
                · {t('offlineWork.lastRead')} <Timestamp time={follow.lastRead} />
              </>
            )}
          </p>
          {follow.changes.length ? (
            <p className="shelf-changes">
              {follow.changes.map((change) => (
                <span key={change}>{t(`offlineWork.changes.${change}`)}</span>
              ))}
            </p>
          ) : (
            <small>
              {follow.lastRead === undefined ? t('offlineWork.noRead') : t('offlineWork.caughtUp')}
            </small>
          )}
        </>
      )}
      <div className="shelf-actions">
        {!follow.locked && (
          <button
            className="shelf-primary"
            disabled={offline}
            onClick={() => open(destination(follow.header))}
          >
            {t('offlineWork.current')}
          </button>
        )}
        <button
          disabled={busy || offline}
          onClick={() =>
            void run(
              follow.locked
                ? { kind: 'revalidate', key, followOnly: true }
                : { kind: 'check', key },
            )
          }
        >
          {follow.locked ? t('offlineWork.revalidate') : t('offlineWork.check')}
        </button>
        <button disabled={busy} onClick={() => void run({ kind: 'unfollow', key })}>
          {t('offlineWork.unfollow')}
        </button>
      </div>
    </article>
  )
}

export function OfflineManager(props: Manager) {
  return <LibraryManager key={sessionKey(props.account)} {...props} />
}

function LibraryManager({ account, open }: Manager) {
  const library = useLibrary(account)
  return <LibraryView library={library} open={open} />
}

export function LibraryView({ library, open }: { library: Library; open: Manager['open'] }) {
  const { t } = useTranslation()
  const { list, opened, back } = library
  const [tab, choose] = useState<'follow' | 'copy'>()
  const selected =
    tab ?? (library.offline || (list && !list.follows && list.copies) ? 'copy' : 'follow')
  const active = list?.cards.find((card) => card.key === opened?.key)?.copy
  function attention(card: OfflineCard) {
    return card.follow && !card.follow.locked && card.follow.changes.length > 0 ? 1 : 0
  }
  const cards = list?.cards.filter((card) => card[selected]) ?? []
  if (selected === 'follow') cards.sort((a, b) => attention(b) - attention(a))
  return (
    <section className="shelf-manager" aria-label={t('offlineWork.device')}>
      {opened && active && !active.locked && active.revision === opened.revision ? (
        <>
          <div className="shelf-actions">
            <button onClick={back}>
              <span aria-hidden className="icon i-lucide-arrow-left" />
              {t('offlineWork.back')}
            </button>
          </div>
          <Feedback library={library} />
          <SavedReader key={opened.revision} details={active} conversation={opened.conversation} />
        </>
      ) : (
        <>
          <div className="shelf-actions">
            <button aria-pressed={selected === 'follow'} onClick={() => choose('follow')}>
              {t('offlineWork.following')} {list?.follows}
            </button>
            <button aria-pressed={selected === 'copy'} onClick={() => choose('copy')}>
              {t('offlineWork.copies')} {list?.copies}
            </button>
          </div>
          <Feedback library={library} />
          {list &&
            (selected === 'copy' ? (
              <>
                <p>
                  {t('offlineWork.used')} <Bytes value={list.bytes} /> /{' '}
                  <Bytes value={storageLimit} /> · {t('offlineWork.perCopy')}{' '}
                  <Bytes value={copyLimit} />
                </p>
                <meter
                  min="0"
                  max={storageLimit}
                  value={list.bytes}
                  aria-label={t('offlineWork.used')}
                />
                <p>
                  {t('offlineWork.capacity', { limit: entryLimit })} {t('offlineWork.retention')}
                </p>
              </>
            ) : (
              <>
                <p>{t('offlineWork.independent')}</p>
                {list.follows > 0 && (
                  <strong>{t('offlineWork.attention', { value: list.attention })}</strong>
                )}
              </>
            ))}
          {list && !cards.length && (
            <p className="shelf-empty">
              {t(selected === 'copy' ? 'offlineWork.noCopies' : 'offlineWork.noFollows')}
            </p>
          )}
          {cards.map((card) =>
            selected === 'copy' ? (
              <CopyRow
                key={card.key + card.copy?.revision + card.copy?.locked}
                card={card}
                library={library}
              />
            ) : (
              <FollowRow key={card.key} card={card} library={library} open={open} />
            ),
          )}
        </>
      )}
    </section>
  )
}

export function OfflineTracker(props: Tracker) {
  return <ForegroundChecks key={sessionKey(props.account)} {...props} />
}

function ForegroundChecks({ account, onCounts }: Tracker) {
  const { list, run, busy, offline, problem } = useLibrary(account)
  const retry = !list && problem === 'stale'
  const publish = useEffectEvent((counts: OfflineCounts) => onCounts?.(counts))
  const { follows = 0, copies = 0, attention = 0, bytes = 0 } = list ?? {}
  useEffect(() => {
    publish({ follows, copies, attention, bytes })
  }, [follows, copies, attention, bytes])
  const check = useEffectEvent(() => {
    if (!busy && !offline && !document.hidden && document.hasFocus() && navigator.onLine !== false)
      void run(retry ? { kind: 'list' } : { kind: 'check', automatic: true })
  })
  useEffect(() => {
    if ((!follows && !retry) || offline || account.state !== 'connected') return
    let sleeping = false
    function refresh() {
      if (!sleeping) check()
    }
    // Losing focus can invalidate the in-flight list. Wait for a wake or
    // the next period to recover it instead of retrying in a tight loop.
    if (!retry) refresh()
    const timer = window.setInterval(refresh, checkInterval)
    const dispose = window.kiroku.onGitHubPower((asleep) => {
      sleeping = asleep
      if (!asleep) refresh()
    })
    document.addEventListener('visibilitychange', refresh)
    window.addEventListener('focus', refresh)
    return () => {
      window.clearInterval(timer)
      dispose()
      document.removeEventListener('visibilitychange', refresh)
      window.removeEventListener('focus', refresh)
    }
  }, [follows, offline, account.state, retry])
  return null
}
