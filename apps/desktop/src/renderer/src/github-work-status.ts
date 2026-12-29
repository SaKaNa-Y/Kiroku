import type { WorkRow } from './github-work'

type Group = 'mine' | 'waiting' | 'other'
const groups = {
  review: 'mine',
  changes: 'mine',
  failed: 'mine',
  conflicts: 'mine',
  assigned: 'mine',
  activity: 'mine',
  ready: 'mine',
  requestReview: 'mine',
  reply: 'waiting',
  awaitingReview: 'waiting',
  maintainer: 'waiting',
  checking: 'other',
  draft: 'other',
  queued: 'other',
  blocked: 'other',
  unknown: 'other',
  open: 'other',
  finished: 'other',
} as const satisfies Record<string, Group>

export type WorkStatus = keyof typeof groups
export type ClassifiedRow = WorkRow & { status: WorkStatus }

export function workStatus({ item, roles }: WorkRow, waitingSince?: string): WorkStatus {
  if (item.state !== 'OPEN') return 'finished'
  const pr = item.pull
  const draft = pr?.draft || pr?.mergeState === 'DRAFT'
  if (pr && !draft && !pr.queued) {
    if (item.mine && pr.review === 'CHANGES_REQUESTED') return 'changes'
    if (roles.includes('reviews')) return pr.requested === 0 ? 'unknown' : 'review'
    if (item.mine) {
      if (pr.mergeable === 'CONFLICTING' || pr.mergeState === 'DIRTY') return 'conflicts'
      if (pr.checks === 'FAILURE' || pr.checks === 'ERROR') return 'failed'
    }
  }

  // Both timestamps are GitHub's normalized updatedAt. Even a label edit can advance it.
  if (waitingSince && item.updatedAt > waitingSince) return 'activity'
  if (draft) return 'draft'
  if (pr?.queued) return 'queued'
  if (waitingSince) return 'reply'
  if (!pr) return roles.includes('assigned') ? 'assigned' : 'open'

  if (item.mine && pr.requested) return 'awaitingReview'
  if (item.mine && pr.requested === 0 && pr.review === 'REVIEW_REQUIRED') return 'requestReview'
  if (pr.checks === 'PENDING' || pr.checks === 'EXPECTED') return 'checking'
  if (pr.mergeState === 'BLOCKED' || pr.mergeState === 'BEHIND') return 'blocked'

  // A clean result can still be a draft. Checks belong to the verified head only.
  if (
    pr.draft === false &&
    pr.queued === false &&
    pr.head &&
    pr.checks === 'SUCCESS' &&
    pr.mergeable === 'MERGEABLE' &&
    pr.mergeState === 'CLEAN' &&
    pr.requested === 0 &&
    (pr.review === 'APPROVED' || pr.review === 'NONE')
  ) {
    if (pr.permission === 'write') return 'ready'
    if (pr.permission === 'read') return 'maintainer'
  }
  return 'unknown'
}

export function groupWork(rows: WorkRow[], waits: ReadonlyMap<string, string>) {
  const result: Record<Group, ClassifiedRow[]> = { mine: [], waiting: [], other: [] }
  for (const row of rows) {
    const status = workStatus(row, waits.get(row.item.id))
    result[groups[status]].push({ ...row, status })
  }
  return result
}
