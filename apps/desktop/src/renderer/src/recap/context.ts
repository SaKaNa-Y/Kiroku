import type { WorkItem } from '@kiroku/github-sync/work'
import type { CollectionView, Reading, RecordDetail, RecordLink } from '../../../shared/bridge'
import { statusFor } from '../../../shared/records/progress'
import { projectDetails } from '../projectDetails'

const roles = ['fix', 'alternative', 'reproduction', 'wait', 'reference']

export function related(
  view: Pick<CollectionView, 'connectionId' | 'collection' | 'recordLinks' | 'projects'>,
  item: Pick<WorkItem, 'repo' | 'number' | 'pull'>,
) {
  const details = projectDetails(view.projects)
  const projects = new Map(
    view.projects.map(({ projectId, label }) => [
      projectId,
      [label, details.get(projectId)].filter(Boolean).join(' · '),
    ]),
  )
  return (view.recordLinks ?? [])
    .filter(
      (link) =>
        link.repo.toLowerCase() === item.repo.toLowerCase() &&
        link.target === item.number &&
        link.pull === !!item.pull,
    )
    .map((link) => ({
      ...link,
      // resolveInventory removes duplicate UUIDs. Never carry an ambiguous
      // choice across scans or use a display number as its identity.
      selection: link.uuid
        ? JSON.stringify([view.connectionId, view.collection.sourceId, link.uuid])
        : link.recordRef,
      project: projects.get(link.projectId) ?? link.projectId,
      primary: roles.find((role) => link.roles.some((row) => row.role === role)) ?? 'reference',
    }))
    .sort(
      (a, b) =>
        roles.indexOf(a.primary) - roles.indexOf(b.primary) ||
        a.project.localeCompare(b.project) ||
        a.number.localeCompare(b.number),
    )
}

export type Linked = ReturnType<typeof related>[number]

export function dependencies(links: RecordLink[], record: Linked, line: number) {
  return links.filter(
    (link) =>
      link.recordRef === record.recordRef &&
      link.roles.some((row) => row.role === 'wait' && row.line === line),
  )
}

export type Decision = RecordDetail['outline']['decisions'][number]

export function prior(decisions: Decision[], current: Decision) {
  if (!current.replaces || current.predecessor === undefined) return
  return decisions.find(
    (d) => d.id === current.replaces && d.scope === current.scope && d.line === current.predecessor,
  )
}

export function headId(item: Pick<WorkItem, 'repo' | 'pull'>) {
  const oid = item.pull?.head
  return oid && /^[0-9a-f]{40}$/i.test(oid)
    ? 'commit:' + item.repo.toLowerCase() + '@' + oid.toLowerCase()
    : undefined
}
export function verification(reading: Reading, item: Pick<WorkItem, 'repo' | 'pull'>) {
  const { currentBuild: target } = reading
  const head = headId(item)
  return reading.cases.map((row) => {
    const result = target ? statusFor(row, target) : 'unknown'
    return {
      row,
      result,
      head: head ? statusFor(row, head) : 'unknown',
      pending: !['passed', 'reused'].includes(result) || row.reviewHold,
    }
  })
}

export type Level = 'summary' | 'full' | 'closed'
const key = 'kiroku.recap'
export function preference(): Level {
  try {
    const level = localStorage.getItem(key)
    if (level === 'full' || level === 'closed') return level
  } catch {
    // No private conversation data is needed for this preference.
  }
  return 'summary'
}

export function setPreference(value: Level) {
  try {
    localStorage.setItem(key, value)
    return true
  } catch {
    return false
  }
}
