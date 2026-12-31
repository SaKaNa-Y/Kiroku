import type { ArchiveCorrection } from '../../../shared/sync'
import type { useFeed } from './useFeed'
import type { ReactNode } from 'react'
import type { Account } from '../../../shared/accounts'
import { reminderTime, type InboxSnapshot, type InboxThread } from '../../../shared/inbox'

export interface RecordNotice {
  correction?: ArchiveCorrection
  id: string
  title: string
  group?: string
  previous?: string
  latest?: string
  expires?: number
  detached?: boolean
  description: string
  updatedAt: string
  unread: boolean
  done: boolean
  saved?: boolean
  remindAt?: number
  morning?: string
  repo?: string
  /** Only set for a notice directly caused by this pull request. */
  pull?: number
}

export type LocalAction =
  | 'read'
  | 'unread'
  | 'done'
  | 'restore'
  | 'save'
  | 'unsave'
  | 'snooze'
  | 'clear'

export interface RecordInbox {
  viewId?: string
  corrections?: ArchiveCorrection[]
  compare?: (id: string) => Promise<boolean>
  summary?: {
    total: number
    decisionPending: number
    reviewHold: number
    conflict: number
  }
  dismissSummary?: () => void
  forget?: () => void
  collection: string
  notices: RecordNotice[]
  repositories?: string[]
  linked?: string[]
  change: (id: string, action: LocalAction, until?: number, morning?: string) => Promise<boolean>
  open: (id: string) => void
}

export interface InboxProps {
  account?: Account
  records?: RecordInbox
  initialSource?: Source
  initialView?: 'due' | 'rules'
  client: ReturnType<typeof useFeed>
  pausePolling: (paused: boolean) => void
  renderReader?: (
    thread: InboxThread,
    onDisplayed: () => void,
    onUnavailable: () => void,
  ) => ReactNode
  hasDraft?: (thread: InboxThread) => boolean
}

export type Source = 'all' | 'github' | 'records'
export type View = 'all' | 'unread' | 'saved' | 'done' | 'snoozed' | 'due'
type Grouping = 'date' | 'repo' | 'none'
export type Scope = 'all' | 'projects' | 'linked' | 'ci'
export interface Filter {
  source: Source
  view: View
  group: Grouping
  scope: Scope
  query: string
}

export type Entry =
  | { source: 'github'; item: InboxThread }
  | { source: 'records'; item: RecordNotice }

export interface Row {
  id: string
  entries: Entry[]
  repo?: string
  title: string
  time: number
}

export interface Group {
  key: string
  rows: Row[]
}

export function entries(feed?: InboxSnapshot, records?: RecordInbox): Entry[] {
  return [
    ...(feed?.threads ?? []).map((item) => ({ source: 'github' as const, item })),
    ...(records?.notices ?? []).map((item) => ({ source: 'records' as const, item })),
  ]
}

export function entryKey({ source, item }: Entry) {
  return (
    source +
    '/' +
    item.id +
    '/' +
    item.updatedAt +
    (source === 'github' && item.activity ? '/' + item.activity : '')
  )
}

export function counts(
  items: Entry[],
  now: number,
  unavailable: InboxSnapshot['unavailableReminders'] = [],
) {
  let github = 0
  let records = 0
  let due = unavailable.filter((reminder) => (reminderTime(reminder) ?? Infinity) <= now).length
  let snoozed = 0
  for (const { source, item } of items) {
    if (item.done) continue
    const time = reminderTime(item)
    if (time && time <= now) due++
    if (!item.unread) continue
    if (source === 'github') {
      if (item.cached) continue
      github++
      if (time && time > now) snoozed++
    } else if (!time || time <= now) records++
  }
  return { github, records, due, snoozed }
}

function inView({ item }: Entry, view: View, now: number) {
  if ('detached' in item && item.detached && view !== 'saved') return false
  const time = reminderTime(item)
  switch (view) {
    case 'saved':
      return !!item.saved
    case 'done':
      return item.done
    case 'snoozed':
      return !item.done && !!time && time > now
    case 'due':
      return !item.done && !!time && time <= now
    default:
      return !item.done && (!time || time <= now) && (view === 'all' || item.unread)
  }
}

function rowId(entry: Entry, source: Source) {
  if (source === 'records' && entry.source === 'records')
    return entry.item.group ? 'records/group/' + entry.item.group : 'records/' + entry.item.id
  const number =
    entry.source === 'records'
      ? entry.item.pull
      : entry.item.kind === 'PullRequest'
        ? entry.item.number
        : undefined
  return entry.item.repo && number
    ? 'pull/' + entry.item.repo.toLowerCase() + '#' + number
    : entry.source === 'records' && entry.item.group
      ? 'records/group/' + entry.item.group
      : entry.source + '/' + entry.item.id
}

// Keep only the join key of a previously visible PR for the current session.
// A failed visit must never supply a title, a search hit, or a write target.
export function bookmarkRows(previous: Map<string, string>, feed: InboxSnapshot) {
  const result = new Map<string, string>()
  const retries = new Map<string, string>()
  for (const item of feed.threads) {
    if (item.saved && item.kind === 'PullRequest' && item.number)
      result.set(item.id, rowId({ source: 'github', item }, 'all'))
  }
  for (const id of feed.unavailableBookmarks ?? []) {
    const key = previous.get(id)
    if (key) {
      result.set(id, key)
      retries.set(id, key)
    }
  }
  return { links: result, retries }
}

export function inScope(scope: Scope, records?: RecordInbox) {
  const list = scope === 'linked' ? records?.linked : records?.repositories
  const targets = new Set(list?.map((target) => target.toLowerCase()))
  return (entry: Entry) => {
    if (scope === 'all') return true
    if (entry.source === 'records') return false
    const { item } = entry
    if (scope === 'ci') return item.reason === 'ci_activity' || item.kind === 'CheckSuite'
    const repo = item.repo.toLowerCase()
    return targets.has(scope === 'linked' ? repo + '#' + item.number : repo)
  }
}

function localDay(time: number) {
  const d = new Date(time)
  return [d.getFullYear(), d.getMonth() + 1, d.getDate()].join('-')
}

// Filter the individual destinations before grouping. A hidden read notice
// cannot re-enter a command through its matching, unread GitHub notification.
export function groups(
  items: Entry[],
  filter: Filter,
  now: number,
  records?: RecordInbox,
  retries?: Map<string, string>,
): Group[] {
  const rows = new Map<string, Row>()
  const { view, query, scope, group, source } = filter
  const matches = inScope(scope, records)
  const search = query
    .trim()
    .toLowerCase()
    .replace(/^#(?=\d+$)/, '')
  const byTime = view === 'snoozed' || view === 'due'
  const visible = items.filter((entry) => {
    const { item } = entry
    if (source !== 'all' && source !== entry.source) return false
    if (!matches(entry) || !inView(entry, view, now)) return false
    const fields =
      entry.source === 'records'
        ? [entry.item.description, entry.item.pull]
        : [entry.item.reason, entry.item.number, entry.item.kind]
    return !search || [item.title, item.repo, ...fields].join(' ').toLowerCase().includes(search)
  })
  const shared = new Set(visible.filter((e) => e.source === 'github').map((e) => rowId(e, source)))
  if (source === 'all' && view === 'saved')
    for (const key of retries?.values() ?? []) shared.add(key)
  for (const entry of visible) {
    const { item } = entry
    const candidate = rowId(entry, source)
    const id =
      entry.source === 'records' && !shared.has(candidate) ? rowId(entry, 'records') : candidate
    const time = byTime ? reminderTime(item)! : Date.parse(item.updatedAt)
    const row = rows.get(id)
    if (!row) rows.set(id, { id, entries: [entry], title: item.title, repo: item.repo, time })
    else {
      row.entries.push(entry)
      if (entry.source === 'github') row.title = item.title
      row.time = byTime ? Math.min(time, row.time) : Math.max(time, row.time)
    }
  }
  const grouped = new Map<string, Row[]>()
  for (const row of [...rows.values()].sort((a, b) =>
    byTime ? a.time - b.time : b.time - a.time,
  )) {
    const key =
      group === 'date'
        ? localDay(row.time)
        : group === 'repo'
          ? (row.repo?.toLowerCase() ?? '')
          : '*'
    const section = grouped.get(key)
    if (section) section.push(row)
    else grouped.set(key, [row])
  }
  return [...grouped].map(([key, rows]) => ({ key, rows }))
}

export function adjacent(rows: Row[], id: string | undefined, step: 1 | -1) {
  const index = rows.findIndex((row) => row.id === id)
  if (index < 0) return id === undefined ? rows[step === 1 ? 0 : rows.length - 1] : undefined
  return rows[index + step]
}

export function range(rows: Row[], id: string, anchor?: string) {
  const index = rows.findIndex((row) => row.id === id)
  const start = rows.findIndex((row) => row.id === anchor)
  if (index < 0) return []
  if (start < 0) return [rows[index]]
  return rows.slice(Math.min(index, start), Math.max(index, start) + 1)
}

export function currentPicks(previous: Set<string>, keys: Set<string>) {
  return new Set([...previous].filter((key) => keys.has(key)))
}

export function selectedRows(rows: Row[], selection: Set<string>) {
  return rows.flatMap((row) => {
    const selected = row.entries.filter((entry) => selection.has(entryKey(entry)))
    return selected.length ? [{ ...row, entries: selected }] : []
  })
}

export function rememberedSource(): Source {
  try {
    const source = localStorage.getItem('kiroku.inbox-source')
    if (source === 'github' || source === 'records') return source
  } catch {
    /* Storage can be unavailable in a new profile. */
  }
  return 'all'
}

export function rememberSource(source: Source) {
  try {
    localStorage.setItem('kiroku.inbox-source', source)
  } catch {
    /* Source selection also works in memory. */
  }
}

export type Shortcut = 'next' | 'previous' | 'doneNext' | 'open'
type Key = Pick<
  KeyboardEvent,
  | 'key'
  | 'code'
  | 'isComposing'
  | 'repeat'
  | 'ctrlKey'
  | 'metaKey'
  | 'altKey'
  | 'shiftKey'
  | 'defaultPrevented'
>

export function shortcut(event: Key): Shortcut | undefined {
  if (
    event.defaultPrevented ||
    event.isComposing ||
    event.repeat ||
    event.ctrlKey ||
    event.metaKey ||
    event.shiftKey
  )
    return
  // macOS Option+X can send the character ≈. Match the physical key too.
  if (event.altKey)
    return event.code === 'KeyX' || event.key.toLowerCase() === 'x' ? 'doneNext' : undefined
  if (event.key.toLowerCase() === 'j') return 'next'
  if (event.key.toLowerCase() === 'k') return 'previous'
  if (event.key === 'Enter') return 'open'
}

export interface TimeChoice {
  until: number
  morning?: string
}

export function choices(now: number) {
  function morning(days: number) {
    const date = new Date(now)
    date.setDate(date.getDate() + days)
    date.setHours(9, 0, 0, 0)
    const local = new Date(date.getTime() - date.getTimezoneOffset() * 60000)
    return { until: date.getTime(), morning: local.toISOString().slice(0, 10) }
  }
  const tomorrow = morning(1)
  const monday = morning((8 - new Date(now).getDay()) % 7 || 7)
  return {
    hour: { until: now + 3600000 },
    tomorrow,
    monday: monday.until !== tomorrow.until ? monday : undefined,
  }
}
