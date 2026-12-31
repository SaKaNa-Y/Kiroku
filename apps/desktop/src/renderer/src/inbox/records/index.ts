import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { CollectionView } from '../../../../shared/bridge'
import type { SyncState } from '../../../../shared/sync'
import { useGitHub } from '../../GitHubProvider'
import { useWork } from '../../Home'
import { observeSync } from '../../sync-status'
import type { LocalAction, RecordInbox, RecordNotice } from '../model'
import { baseline, collect, scopes, type Destination } from './facts'
import {
  expire,
  relatedNotices,
  readHistory,
  refresh,
  storageKey,
  update,
  writeHistory,
  type History,
  resolve,
} from './history'

const empty: CollectionView['projects'] = []
type Open = (
  recordRef: string,
  line?: number,
  displayed?: () => void,
  evidence?: number[],
  correction?: string,
) => void

interface Snapshot {
  view: CollectionView
  account?: string
  history: History
  targets: Map<string, Destination>
  corrections?: SyncState['corrections']
}

export function useRecordInbox(
  view: CollectionView | undefined,
  open: Open,
): RecordInbox | undefined {
  const { t } = useTranslation()
  const { account } = useGitHub()
  const version = account?.state === 'connected' ? account.version : undefined
  const work = useWork(view?.viewId ?? '', view?.projects ?? empty)
  const filters = useMemo(() => view && scopes(view), [view])
  const [summary, show] = useState<{
    scope: string
    connection?: string
    counts: ReturnType<typeof baseline>
  }>()
  // Watcher readiness replaces the first view. Keep the import summary
  // through that refresh, but never carry it into another connection.
  if (
    summary &&
    (summary.scope !== view?.inboxScope || summary.connection !== view?.connectionId)
  ) {
    show(undefined)
  }
  const forgotten = useRef<CollectionView>(undefined)
  const live = useRef<Snapshot>(undefined)
  const [snapshot, set] = useState<Snapshot>()

  useLayoutEffect(() => {
    if (!view?.inboxScope || !work || work.failed || forgotten.current === view) return
    const scope = view.inboxScope
    const key = storageKey(scope)
    const saved = readHistory(key)
    if (saved === undefined) return
    let active = true
    const observe = (sync?: SyncState) => {
      if (!active || forgotten.current === view) return
      const accessible = sync?.grants.read ? sync : undefined
      const corrections = accessible?.corrections
      const targets = collect(
        view,
        work.items,
        accessible?.stage === 'idle' ? accessible : { corrections },
      )
      const before = live.current?.history ?? saved
      const history = refresh(before, targets, Date.now())
      if (
        JSON.stringify(before) !== JSON.stringify(history) &&
        writeHistory(key, history) &&
        before === null
      ) {
        show({ scope, connection: view.connectionId, counts: baseline(work.items) })
      }
      live.current = { view, account: version, history, targets, corrections }
      set(live.current)
    }

    const watch =
      version &&
      view.connectionId &&
      view.recordLinks?.some((link) =>
        link.roles.some(({ role }) => (link.archived ? role === 'fix' : role === 'wait')),
      )
    // This observer only reads the current local Sync snapshot. It never
    // starts a status check, modifies grants or reads a preview.
    const observer = watch ? observeSync(window.kiroku, view.viewId, observe) : undefined
    if (!observer) observe()
    return () => {
      active = false
      observer?.close()
      live.current = undefined
    }
  }, [view, version, work])

  useEffect(() => {
    if (!snapshot) return
    let next = Infinity
    for (const item of snapshot.history.events) next = Math.min(next, item.expires ?? Infinity)
    if (!Number.isFinite(next)) return
    const timer = window.setTimeout(
      () => {
        if (live.current !== snapshot || !snapshot.view.inboxScope) return
        const history = expire(snapshot.history, Date.now())
        writeHistory(storageKey(snapshot.view.inboxScope), history)
        live.current = { ...snapshot, history }
        set(live.current)
      },
      Math.min(2147483647, Math.max(0, next - Date.now())),
    )
    return () => window.clearTimeout(timer)
  }, [snapshot])

  if (!view?.inboxScope || !filters) return
  const collection = view.inboxScope
  const notices: RecordNotice[] = []
  let corrections: SyncState['corrections']
  // A refresh swaps the view before Home has loaded the new rows. Preserve
  // the same authorized list during that gap, never a different connection.
  if (
    snapshot?.view.inboxScope === collection &&
    snapshot.view.connectionId === view.connectionId &&
    snapshot.account === version &&
    !work?.failed
  ) {
    if (snapshot.view === view) corrections = snapshot.corrections
    const visible = snapshot.history.events.filter((event) => resolve(snapshot.targets, event))
    const related = relatedNotices(visible)
    for (const notice of visible) {
      const resolved = resolve(snapshot.targets, notice)
      if (!resolved) continue
      const { target, fact } = resolved
      const { record, project } = target
      const link = notice.link ? fact?.link : undefined
      const correction = fact?.correction
      if (correction && snapshot.view !== view) continue
      const summary =
        correction &&
        t('archiveReview.totals', {
          review: correction.cases.filter((c) => c.status === 'review').length,
          unknown: correction.cases.filter((c) => c.status === 'unknown').length,
          match: correction.cases.filter((c) => c.status === 'match').length,
        })
      const latest = record.lifecycle === 'archived' ? 'archived' : fact?.latest
      const label = t(`recordInbox.${notice.kind}`, { number: link?.target })
      const status = latest && t(`recordInbox.${latest}`)
      notices.push({
        id: notice.id,
        correction,
        group: notice.group,
        expires: notice.expires,
        ...related.get(notice.id),
        title: record.title || t('untitled'),
        description: [project.label + ' ' + record.number, label, summary, fact?.text, status]
          .filter(Boolean)
          .join(' · '),
        repo: correction
          ? correction.url.split('/').slice(3, 5).join('/')
          : (link?.repo ?? target.repo),
        pull: link?.target,
        unread: notice.unread,
        done: !!notice.expires,
        saved: notice.saved,
        detached: notice.detached,
        remindAt: notice.remindAt,
        morning: notice.morning,
        updatedAt: new Date(notice.at).toISOString(),
      })
    }
  }

  function find(id: string) {
    const current = live.current
    if (!current || current.view !== view || current.account !== version) return
    const item = current.history.events.find((e) => e.id === id)
    const destination = item && resolve(current.targets, item)
    if (destination) return { current, ...destination }
  }

  function change(id: string, action: LocalAction | 'displayed', until?: number, morning?: string) {
    const { current } = find(id) ?? {}
    if (!current) return false
    const history = update(current.history, id, action, Date.now(), until, morning)
    if (!history || !writeHistory(storageKey(collection), history)) return false
    // A bulk action can issue several writes before React renders again.
    live.current = { ...current, history }
    set(live.current)
    return true
  }

  return {
    collection,
    viewId: view.viewId,
    notices,
    corrections,
    async compare(correction) {
      const current = live.current
      if (
        !view ||
        current?.view !== view ||
        current.account !== version ||
        !current.corrections?.some((c) => c.id === correction && !c.gap)
      )
        return false
      const result = await window.kiroku
        .sync({ action: 'compare', viewId: view.viewId, correction })
        .catch(() => undefined)
      if (result?.status !== 'ok' || !result.data.grants.read) return false
      const updated = result.data.corrections?.find((change) => change.id === correction)
      return (
        !!updated &&
        updated.cases.every(
          (row) =>
            row.status !== 'unknown' &&
            row.checks.every((c) => c.result !== 'unknown') &&
            !row.current?.checks.some((c) => c.result === 'unknown'),
        )
      )
    },
    summary: summary?.counts,
    // The first scan can finish while a folder picker is open.
    dismissSummary: () => show(undefined),
    forget() {
      forgotten.current = view
      live.current = undefined
      set(undefined)
      show(undefined)
    },
    repositories: filters.repositories,
    linked: filters.linked,
    change: async (...args) => change(...args),
    open(id) {
      const destination = find(id)
      if (!destination) return
      const ref = destination.target.record.recordRef
      const line = destination.fact?.line
      let acknowledged = false
      open(
        ref,
        line,
        line === undefined
          ? undefined
          : () => {
              if (acknowledged) return
              acknowledged = true
              change(id, 'displayed')
            },
        destination.fact?.evidence,
        destination.fact?.correction?.id,
      )
    },
  }
}
