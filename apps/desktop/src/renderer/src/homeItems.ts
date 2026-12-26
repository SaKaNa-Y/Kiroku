import type { CollectionView, RecordSummary } from '../../shared/bridge'

export type Project = CollectionView['projects'][number]
export type HomeView = 'attention' | 'actions'
export type Group = HomeView | 'waiting'
export type Reason = 'decisionPending' | 'reviewHold' | 'conflict'
export interface HomeItem {
  project: Project
  record: RecordSummary
}
export interface Sort {
  field: 'date' | 'priority' | 'project' | 'title'
  reverse: boolean
}
export const defaults: Record<Group, Sort> = {
  actions: { field: 'priority', reverse: false },
  attention: { field: 'date', reverse: true },
  waiting: { field: 'date', reverse: true },
}
export const reasons: Reason[] = ['decisionPending', 'reviewHold', 'conflict']
function steps(record: RecordSummary, group: Group) {
  if (group === 'actions') return record.work?.now ?? []
  if (group === 'waiting') return record.work?.waiting ?? []
  return record.work?.attention ?? []
}
export function workSteps(record: RecordSummary, group: Group) {
  const lines = record.work?.lines[group] ?? []
  return steps(record, group).map((text, index) => ({ text, line: lines[index] }))
}

function byDate(a: RecordSummary, b: RecordSummary, sign: number) {
  const x = a.work?.date
  const y = b.work?.date
  if (!x || !y) return Number(!!y) - Number(!!x)
  return sign * x.localeCompare(y)
}

function tier(level?: string) {
  if (!level) return 2
  return /^P[0-3]$/.test(level) ? 0 : 1
}

function compareHome(a: HomeItem, b: HomeItem, sort: Sort) {
  const sign = sort.reverse ? -1 : 1
  const x = a.record
  const y = b.record
  switch (sort.field) {
    case 'project':
      return sign * a.project.label.localeCompare(b.project.label)
    case 'title':
      return sign * (x.title ?? '').localeCompare(y.title ?? '')
    case 'date':
      return byDate(x, y, sign)
    case 'priority': {
      const p = x.work?.priority
      const q = y.work?.priority
      const difference = tier(p?.level) - tier(q?.level)
      if (difference) return difference
      if (p && q && tier(p.level) === 0) {
        const level = sign * p.level.localeCompare(q.level)
        if (level) return level
      }
      // Keep custom labels in one unranked group. Confirmation still precedes recency.
      if (p && q && p.chosen !== q.chosen) return p.chosen ? -1 : 1
      return byDate(x, y, -1)
    }
  }
}

function normalize(text: string) {
  return text.trim().normalize().toLowerCase()
}

export function matches(text: string, query: string) {
  return normalize(text).includes(normalize(query))
}

export function homeRows(
  items: HomeItem[],
  group: Group,
  sort: Sort,
  projects: string[],
  reason: Reason | '',
  query: string,
  labels: Partial<Record<Reason, string>>,
) {
  return items
    .filter(({ project, record }) => {
      if (
        record.lifecycle !== 'active' ||
        (projects.length && !projects.includes(project.projectId))
      )
        return false
      const lines = steps(record, group)
      const flags = group === 'attention' ? reasons.filter((key) => record[key]) : []
      if (group === 'attention' ? !flags.length || (reason && !record[reason]) : !lines.length)
        return false
      return (
        !query ||
        [
          project.label,
          record.number,
          record.title ?? '',
          ...lines,
          ...flags.map((key) => labels[key] ?? key),
        ].some((value) => matches(value, query))
      )
    })
    .sort((a, b) => compareHome(a, b, sort))
}

export function visibleSteps(
  lines: { text: string; line: number }[],
  query: string,
  expanded: boolean,
) {
  if (expanded) return lines
  const hits = query.trim() ? lines.filter((line) => matches(line.text, query)) : []
  return hits.length ? hits : lines.slice(0, 1)
}

export function readSort(key: string, view: HomeView): Sort {
  try {
    const value = JSON.parse(localStorage.getItem(key) ?? 'null')
    if (
      typeof value?.reverse === 'boolean' &&
      ['date', 'project', 'priority', 'title'].includes(value.field)
    )
      return value
  } catch {
    /* Fall back to this view's default. */
  }
  return defaults[view]
}
export function readSelection(key: string): string[] {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(key) ?? 'null')
    if (Array.isArray(value) && value.every((id) => typeof id === 'string')) return value
  } catch {
    /* A missing preference leaves all projects in scope. */
  }
  return []
}
export function savePreference(key: string, value: string[] | Sort) {
  try {
    localStorage.setItem(key, JSON.stringify(value))
  } catch {
    /* In-memory changes still apply. */
  }
}

export function overviewRows(items: HomeItem[], group: Group, expanded: boolean) {
  const rows = homeRows(items, group, defaults[group], [], '', '', {})
  const limit = group === 'actions' ? 10 : 5
  return {
    total: rows.length,
    rows: expanded ? rows : rows.slice(0, limit),
    remaining: Math.max(0, rows.length - limit),
  }
}
