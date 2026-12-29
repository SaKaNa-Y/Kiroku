import type { PullFacts, WorkItem, WorkRole } from '@kiroku/github-sync/work'
import { expect, it } from 'vitest'
import { filterWork, mergeWork, updateListed } from './github-work'
import { groupWork, workStatus } from './github-work-status'

const pull: PullFacts = {
  head: 'a'.repeat(40),
  draft: false,
  queued: false,
  review: 'APPROVED',
  requested: 0,
  mergeable: 'MERGEABLE',
  mergeState: 'CLEAN',
  permission: 'write',
  checks: 'SUCCESS',
}

const updatedAt = '2026-05-02T12:00:00.000Z'
const item: WorkItem = {
  id: 'P_104',
  repo: 'demo/calendar',
  number: 104,
  title: 'Repeat an event',
  url: 'https://github.com/demo/calendar/pull/104',
  updatedAt,
  author: 'reader',
  mine: true,
  state: 'OPEN',
  pull,
}
const issue: WorkItem = {
  ...item,
  id: 'I_27',
  pull: null,
  mine: false,
  title: 'Time zone',
  url: 'https://github.com/demo/calendar/issues/27',
  number: 27,
}
const row = (facts: Partial<PullFacts>, roles: WorkRole[] = ['authored']) => ({
  item: { ...item, pull: { ...pull, ...facts } },
  roles,
})

it('requires affirmative, current evidence before calling a PR ready', () => {
  expect(workStatus(row({}))).toBe('ready')
  expect(workStatus(row({ review: 'NONE' }))).toBe('ready')
  expect(workStatus(row({ permission: 'read' }))).toBe('maintainer')
  for (const facts of [
    { draft: true },
    { draft: null },
    { queued: true },
    { queued: null },
    { head: null },
    { review: 'CHANGES_REQUESTED' },
    { review: 'REVIEW_REQUIRED' },
    { review: 'UNKNOWN' },
    { requested: 1 },
    { requested: null },
    { permission: 'unknown' },
    { mergeable: 'CONFLICTING' },
    { mergeable: 'UNKNOWN' },
    { mergeState: 'UNKNOWN' },
    { mergeState: 'BLOCKED' },
    { mergeState: 'DIRTY' },
    { mergeState: 'DRAFT' },
    { mergeState: 'HAS_HOOKS' },
    { mergeState: 'UNSTABLE' },
    { mergeState: 'BEHIND' },
    { checks: 'PENDING' },
    { checks: 'EXPECTED' },
    { checks: 'FAILURE' },
    { checks: 'ERROR' },
    { checks: 'UNKNOWN' },
    { checks: 'NONE' },
  ] satisfies Partial<PullFacts>[]) {
    expect(workStatus(row(facts)), JSON.stringify(facts)).not.toBe('ready')
    expect(workStatus(row({ permission: 'read', ...facts })), JSON.stringify(facts)).not.toBe(
      'maintainer',
    )
  }
  for (const state of ['CLOSED', 'MERGED'] as const)
    expect(workStatus({ item: { ...item, state }, roles: ['authored'] }, updatedAt)).toBe(
      'finished',
    )
})

it('distinguishes the requested action from supporting facts and local waits', () => {
  const failures = { checks: 'FAILURE', mergeState: 'BLOCKED' } as const
  expect(workStatus(row(failures))).toBe('failed')
  const change = row({ ...failures, review: 'CHANGES_REQUESTED' })
  expect(workStatus(change, updatedAt)).toBe('changes')
  expect(workStatus({ ...change, item: { ...change.item, mine: false } })).not.toBe('changes')
  expect(workStatus(row({ mergeable: 'CONFLICTING' }))).toBe('conflicts')
  expect(workStatus(row({ draft: true }))).toBe('draft')
  expect(workStatus(row({ queued: true }))).toBe('queued')
  expect(workStatus(row({ checks: 'PENDING' }))).toBe('checking')
  expect(workStatus(row({ requested: 1, review: 'REVIEW_REQUIRED' }))).toBe('awaitingReview')
  expect(workStatus(row({ requested: 0, review: 'REVIEW_REQUIRED' }))).toBe('requestReview')
  expect(workStatus(row({ requested: 1 }, ['reviews']), updatedAt)).toBe('review')
  expect(workStatus(row({ requested: 0 }, ['reviews']))).toBe('unknown')
  expect(workStatus(row({ requested: null, review: 'REVIEW_REQUIRED' }))).toBe('unknown')
})

it('only marks a wait on request and treats a later update as activity', () => {
  const blocked = row({ mergeState: 'BLOCKED', review: 'NONE' })
  expect(workStatus(blocked)).toBe('blocked')
  expect(workStatus(blocked, updatedAt)).toBe('reply')
  expect(workStatus(blocked, '2026-05-02T11:59:59.000Z')).toBe('activity')
  const earlier = '2026-05-01T12:00:00.000Z'
  expect(workStatus(row({ draft: true }), earlier)).toBe('activity')
  expect(workStatus(row({ queued: true }), earlier)).toBe('activity')
  expect(workStatus(row({ review: 'CHANGES_REQUESTED' }), earlier)).toBe('changes')
  expect(workStatus(row({ requested: 1 }, ['reviews']), earlier)).toBe('review')
  expect(workStatus(row({ draft: true, review: 'CHANGES_REQUESTED' }), earlier)).toBe('changes')
  expect(workStatus(row({ queued: true, requested: 1 }, ['reviews']), earlier)).toBe('review')
  for (const pending of [row({ checks: 'FAILURE' }), row({ mergeable: 'CONFLICTING' })]) {
    expect(workStatus(pending, updatedAt)).toBe('reply')
    expect(workStatus(pending, earlier)).toBe('activity')
  }
  expect(workStatus(blocked, '2026-05-03T12:00:00.000Z')).toBe('reply')
  expect(workStatus({ item: issue, roles: ['assigned'] })).toBe('assigned')
  expect(workStatus({ item: issue, roles: ['assigned'] }, updatedAt)).toBe('reply')
  expect(workStatus({ item: issue, roles: [] })).toBe('open')
})

it('uses the latest observation when a direct link also turns up on a later page', () => {
  const older = { ...item, updatedAt: '2026-05-01T12:00:00.000Z' }
  const newer = row({ review: 'CHANGES_REQUESTED' }).item
  const page = (entry: WorkItem) => ({
    kind: 'overview' as const,
    partial: false,
    pages: [{ role: 'authored' as const, items: [entry], next: null }],
  })
  const list = mergeWork(page(older), undefined, newer)
  expect(list.rows[0].item).toBe(newer)
  expect(updateListed(list, older).rows[0].item).toBe(newer)
  expect(updateListed(list, { ...older, state: 'CLOSED' }).rows[0].item).toBe(newer)
  expect(updateListed(list, { ...newer, state: 'CLOSED' }).rows).toEqual([])
  expect(mergeWork(page(newer), undefined, older).rows[0].item).toBe(newer)
  expect(mergeWork(page(older), undefined, { ...newer, state: 'MERGED' }).rows).toEqual([])
})

it('counts a multi-role PR once and keeps both filters when grouping loaded pages', () => {
  const both = row({ requested: 1 }).item
  const page = mergeWork({
    kind: 'overview',
    partial: false,
    pages: [
      { role: 'authored', items: [both], next: 'more' },
      { role: 'reviews', items: [both], next: null },
      { role: 'assigned', items: [issue], next: null },
    ],
  })
  const next = mergeWork(
    { kind: 'overview', partial: false, pages: [{ role: 'authored', items: [both], next: null }] },
    page,
  )
  const waits = new Map([[issue.id, updatedAt]])
  const groups = groupWork(next.rows, waits)
  expect(groups.mine.map((r) => r.item.id)).toEqual([item.id])
  expect(groups.waiting.map((r) => r.item.id)).toEqual([issue.id])
  expect(groups.other).toEqual([])
  for (const role of ['authored', 'reviews'] as const) {
    const filtered = filterWork(next.rows, role, item.repo, 'repeat')
    expect(groupWork(filtered, waits).mine.map((r) => r.status)).toEqual(['review'])
  }
  const ready = updateListed(next, item)
  expect(filterWork(ready.rows, 'reviews', '', '')).toHaveLength(0)
  expect(groupWork(ready.rows, waits).mine.map((r) => r.status)).toEqual(['ready'])
  expect(groupWork(updateListed(ready, { ...item, state: 'MERGED' }).rows, waits).mine).toEqual([])
})
