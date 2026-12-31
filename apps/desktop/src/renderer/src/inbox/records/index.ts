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
  unavailableReminder,
  writeHistory,
  type History,
  resolve,
} from './history'

const empty: CollectionView['projects'] = []
type Open = (recordRef: string, line?: number, displayed?: () => void, evidence?: number[]) => void

interface Snapshot {
  view: CollectionView
  account?: string
  history: History
  targets: Map<string, Destination>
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
      const targets = collect(
        view,
        work.items,
        sync?.grants.read && sync.stage === 'idle' ? sync : undefined,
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
      live.current = { view, account: version, history, targets }
      set(live.current)
    }

    const watch =
      version &&
      view.connectionId &&
      view.recordLinks?.some(
        (link) => !link.archived && link.roles.some(({ role }) => role === 'wait'),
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
  // A refresh swaps the view before Home has loaded the new rows. Preserve
  // the same authorized list during that gap, never a different connection.
  if (
    snapshot?.view.inboxScope === collection &&
    snapshot.view.connectionId === view.connectionId &&
    snapshot.account === version &&
    !work?.failed
  ) {
    const visible = snapshot.history.events.filter((event) => resolve(snapshot.targets, event))
    const related = relatedNotices(visible)
    for (const notice of snapshot.history.events) {
      const resolved = resolve(snapshot.targets, notice)
      if (!resolved) {
        const reminder = unavailableReminder(
          notice,
          t('triage.records'),
          t('recordInbox.unavailable'),
        )
        if (reminder) notices.push(reminder)
        continue
      }
      const { target, fact } = resolved
      const { record, project } = target
      const link = notice.link ? fact?.link : undefined
      const latest = record.lifecycle === 'archived' ? 'archived' : fact?.latest
      const label = t(`recordInbox.${notice.kind}`, { number: link?.target })
      const status = latest && t(`recordInbox.${latest}`)
      notices.push({
        id: notice.id,
        group: notice.group,
        expires: notice.expires,
        ...related.get(notice.id),
        title: record.title || t('untitled'),
        description: [project.label + ' ' + record.number, label, fact?.text, status]
          .filter(Boolean)
          .join(' · '),
        repo: link?.repo ?? target.repo,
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
    const current = live.current
    if (!current || current.view !== view || current.account !== version) return false
    if (action === 'clear') {
      if (!current.history.events.some((item) => item.id === id && item.remindAt)) return false
    } else if (!find(id)) return false
    const history = update(current.history, id, action, Date.now(), until, morning)
    if (!history || !writeHistory(storageKey(collection), history)) return false
    // A bulk action can issue several writes before React renders again.
    live.current = { ...current, history }
    set(live.current)
    return true
  }

  return {
    collection,
    notices,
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
      )
    },
  }
}
