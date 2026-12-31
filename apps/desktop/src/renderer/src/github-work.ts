import type { ChecksOverview } from '../../shared/checks'
import type { WorkItem, WorkResult, WorkRole } from '@kiroku/github-sync/work'

export type WorkRow = { item: WorkItem; roles: WorkRole[] }
// A successful read can confirm access even when it returns an older snapshot.
export type Observation = { item: WorkItem; confirmed: number }
type ListedRow = WorkRow & Observation
export type WorkList = {
  rows: ListedRow[]
  deferred: ListedRow[]
  next: Partial<Record<WorkRole, string>>
  partial: boolean
}

type PageRead = {
  ticket: number
  previous?: WorkList
  atStart?: WorkList
  recent?: WorkItem[]
  append?: boolean
}

export function latestItem(known: WorkItem | undefined, incoming: WorkItem): WorkItem {
  if (!known || known.updatedAt <= incoming.updatedAt) return incoming
  // A stale PR can report a loss of repository access, but cannot establish a new write grant.
  if (!known.pull || !incoming.pull || known.pull.permission === incoming.pull.permission)
    return known
  const permission = incoming.pull.permission === 'write' ? 'unknown' : incoming.pull.permission
  return { ...known, pull: { ...known.pull, permission } }
}

export function mergeWork(
  result: Extract<WorkResult, { kind: 'overview' }>,
  { ticket, previous, atStart = previous, recent, append }: PageRead,
): WorkList {
  // A refresh replaces membership and cursors. Only reuse facts for IDs in the new results.
  const latest = new Map(recent?.map((item) => [item.id, item]))
  for (const row of atStart?.rows ?? []) {
    latest.set(row.item.id, latestItem(latest.get(row.item.id), row.item))
  }
  for (const row of atStart?.deferred ?? []) {
    if (!latest.has(row.item.id)) latest.set(row.item.id, row.item)
  }
  const rows = new Map(append ? previous?.rows.map((row) => [row.item.id, row]) : [])
  const pending = new Map(previous?.deferred.map((row) => [row.item.id, row]))
  if (!append) for (const row of previous?.rows ?? []) pending.set(row.item.id, row)
  const next = append ? { ...previous?.next } : {}
  let partial = result.partial || !!(append && previous?.partial)
  for (const page of result.pages) {
    const repeated = page.next && next[page.role] === page.next
    if (repeated) partial = true
    next[page.role] = (!repeated && page.next) || undefined
    for (const incoming of page.items) {
      pending.delete(incoming.id)
      const item = latestItem(latest.get(incoming.id), incoming)
      latest.set(item.id, item)
      if (item.state !== 'OPEN') continue
      const current = rows.get(item.id)
      const roles = new Set(current?.roles)
      roles.add(page.role)
      // A newer zero count disproves an older request. Keep same-page conflicts unknown.
      const review = page.role === 'reviews' ? incoming : current?.item
      if (review && review.updatedAt < item.updatedAt && item.pull?.requested === 0) {
        roles.delete('reviews')
      }
      if (roles.size) rows.set(item.id, { item, roles: [...roles], confirmed: ticket })
      else rows.delete(item.id)
    }
  }
  return {
    rows: [...rows.values()].sort((a, b) => b.item.updatedAt.localeCompare(a.item.updatedAt)),
    // Later pages can return an older version of a row we saw before the refresh.
    deferred: [...pending.values()].filter((row) => row.roles.some((role) => next[role])),
    next,
    partial,
  }
}

// Opening an unrelated link cannot enroll it in the user's open work.
export function updateListed(
  list: WorkList,
  incoming: WorkItem,
  ticket: number,
  atStart?: WorkRow,
): WorkList {
  const index = list.rows.findIndex((row) => row.item.id === incoming.id)
  // A denial can remove the row during this read. Restore only the confirmed ID.
  const row = list.rows[index] ?? atStart
  if (!row || row.item.id !== incoming.id) return list
  const item = latestItem(row.item, incoming)
  const roles = row.roles.filter((role) => role !== 'reviews' || item.pull?.requested !== 0)
  const rows = list.rows.slice()
  if (item.state !== 'OPEN' || !roles.length) {
    if (index >= 0) rows.splice(index, 1)
  } else if (index < 0) rows.unshift({ item, roles, confirmed: ticket })
  else rows[index] = { item, roles, confirmed: ticket }
  return { ...list, rows }
}

export function filterWork(rows: WorkRow[], role: WorkRole | 'all', repo: string, search: string) {
  const query = search.trim().toLowerCase()
  return rows.filter(
    ({ item, roles }) =>
      (role === 'all' || roles.includes(role)) &&
      (!repo || item.repo === repo) &&
      [item.title, item.repo, '#' + item.number, item.url, '@' + (item.author ?? '')].some(
        (value) => value.toLowerCase().includes(query),
      ),
  )
}

// Save only an opaque destination for a remembered credential. A relaunch
// still needs an explicit read, a matching viewer and a fresh access check.
const key = 'kiroku.github-destination'
type Destination = { version: string; id?: string }
export function lastGitHubDestination(version: string): Destination | undefined {
  try {
    const value = JSON.parse(localStorage.getItem(key) ?? 'null')
    if (value?.version !== version) return
    const id = value.id
    if (id === undefined || (typeof id === 'string' && /^[\w+/=-]{1,256}$/.test(id)))
      return { version, id }
  } catch {
    /* The workspace also works without local storage. */
  }
}
export function rememberGitHubDestination(destination?: Destination) {
  try {
    if (destination) localStorage.setItem(key, JSON.stringify(destination))
    else localStorage.removeItem(key)
  } catch {
    /* A navigation hint is optional. */
  }
}

/** A head observation can refresh check evidence. It cannot renew
 * the merge or approval facts that went with a different commit. */
export function observedChecks(item: WorkItem, latest: ChecksOverview): WorkItem {
  const pull = item.pull
  if (!pull) return item
  const checks = {
    passed: latest.partial ? 'UNKNOWN' : 'SUCCESS',
    failed: 'FAILURE',
    running: 'PENDING',
    none: 'NONE',
    cancelled: 'UNKNOWN',
    skipped: 'UNKNOWN',
    unknown: 'UNKNOWN',
  } as const
  const status = checks[latest.state]
  if (pull.head === latest.sha)
    return pull.checks === status ? item : { ...item, pull: { ...pull, checks: status } }
  return {
    ...item,
    pull: {
      ...pull,
      head: latest.sha,
      checks: status,
      mergeable: 'UNKNOWN',
      mergeState: 'UNKNOWN',
      queued: null,
      requested: null,
      review: 'UNKNOWN',
    },
  }
}
