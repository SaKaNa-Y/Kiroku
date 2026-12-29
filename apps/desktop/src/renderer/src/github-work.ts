import type { WorkItem, WorkResult, WorkRole } from '@kiroku/github-sync/work'

export type WorkRow = { item: WorkItem; roles: WorkRole[] }
export type WorkList = {
  rows: WorkRow[]
  next: Partial<Record<WorkRole, string>>
  partial: boolean
}

export function mergeWork(
  result: Extract<WorkResult, { kind: 'overview' }>,
  previous?: WorkList,
  reading?: WorkItem,
): WorkList {
  const rows = new Map(previous?.rows.map((row) => [row.item.id, row]))
  const next = { ...previous?.next }
  let partial = result.partial || !!previous?.partial
  for (const page of result.pages) {
    const repeated = page.next && next[page.role] === page.next
    if (repeated) partial = true
    next[page.role] = (!repeated && page.next) || undefined
    for (const incoming of page.items) {
      // A direct read can precede the page that first includes this conversation.
      const item =
        reading?.id === incoming.id && reading.updatedAt > incoming.updatedAt ? reading : incoming
      if (item.state !== 'OPEN') continue
      const current = rows.get(item.id)
      const roles = new Set(current?.roles)
      roles.add(page.role)
      rows.set(item.id, {
        item: current && current.item.updatedAt > item.updatedAt ? current.item : item,
        roles: [...roles],
      })
    }
  }
  return {
    rows: [...rows.values()].sort((a, b) => b.item.updatedAt.localeCompare(a.item.updatedAt)),
    next,
    partial,
  }
}

// Opening an unrelated link cannot enroll it in the user's open work.
export function updateListed(list: WorkList, item: WorkItem): WorkList {
  const rows = list.rows.flatMap((row) => {
    if (row.item.id !== item.id) return [row]
    if (row.item.updatedAt > item.updatedAt) return [row]
    if (item.state !== 'OPEN') return []
    const roles = row.roles.filter((role) => role !== 'reviews' || item.pull?.requested !== 0)
    return roles.length ? [{ item, roles }] : []
  })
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
