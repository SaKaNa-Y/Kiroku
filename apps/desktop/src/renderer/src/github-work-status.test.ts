import type { ChecksOverview } from '../../shared/checks'
import type { PullFacts, WorkItem, WorkRole } from '@kiroku/github-sync/work'
import { expect, it } from 'vitest'
import { filterWork, mergeWork, observedHead, updateListed } from './github-work'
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
  const list = mergeWork(page(older), { ticket: 2, recent: [newer] })
  expect(list.rows[0]).toMatchObject({ item: newer, confirmed: 2 })
  expect(updateListed(list, older, 3).rows[0]).toMatchObject({ item: newer, confirmed: 3 })
  expect(updateListed(list, { ...older, state: 'CLOSED' }, 3).rows[0].item).toBe(newer)
  expect(updateListed(list, { ...newer, state: 'CLOSED' }, 3).rows).toEqual([])
  expect(mergeWork(page(newer), { ticket: 2, recent: [older] }).rows[0].item).toBe(newer)
  const merged = { ...newer, state: 'MERGED' as const }
  expect(mergeWork(page(older), { ticket: 2, recent: [merged] }).rows).toEqual([])
})

it('keeps newer facts off the refreshed list until the corresponding page loads', () => {
  const page = (items: WorkItem[], next: string | null = null) => ({
    kind: 'overview' as const,
    partial: false,
    pages: [{ role: 'authored' as const, items, next }],
  })
  const newer = row({ review: 'CHANGES_REQUESTED' }).item
  const earlier = { ...item, updatedAt: '2026-05-01T12:00:00.000Z' }
  const before = mergeWork(page([newer]), { ticket: 1 })
  const first = mergeWork(page([], 'next'), { ticket: 2, previous: before })
  expect(first.rows).toEqual([])
  const second = mergeWork(page([earlier]), { ticket: 3, previous: first, append: true })
  expect(workStatus(second.rows[0])).toBe('changes')
  expect(second.deferred).toEqual([])
  const absent = mergeWork(page([]), { ticket: 3, previous: first, append: true })
  expect(absent.deferred).toEqual([])
  const confirmed = mergeWork(page([earlier]), { ticket: 4, previous: absent, atStart: before })
  expect(workStatus(confirmed.rows[0])).toBe('changes')
})

it('does not carry write access across conflicting or missing permission evidence', () => {
  const earlier = '2026-05-01T12:00:00.000Z'
  for (const permission of ['read', 'unknown'] as const) {
    const weaker = row({ permission }).item
    for (const [known, incoming] of [
      [item, weaker],
      [weaker, item],
    ]) {
      const older = { ...incoming, updatedAt: earlier }
      const page = {
        kind: 'overview' as const,
        partial: false,
        pages: [{ role: 'authored' as const, items: [older], next: null }],
      }
      const list = mergeWork(page, { ticket: 2, recent: [known] })
      expect(list.rows[0].item.updatedAt).toBe(updatedAt)
      expect(workStatus(list.rows[0])).not.toBe('ready')
    }
  }
})

it('drops an obsolete review role in either load order without hiding local waits', () => {
  const earlier = '2026-05-01T12:00:00.000Z'
  const requested = { ...row({ requested: 1 }).item, updatedAt: earlier }
  const reviews = {
    kind: 'overview' as const,
    partial: false,
    pages: [{ role: 'reviews' as const, items: [requested], next: null }],
  }
  const authored = {
    ...reviews,
    pages: [{ role: 'authored' as const, items: [item], next: null }],
  }
  const first = mergeWork(authored, { ticket: 1 })
  const initialReview = mergeWork(reviews, { ticket: 1 })
  for (const list of [
    mergeWork(reviews, { ticket: 2, previous: first, append: true }),
    mergeWork(authored, { ticket: 2, previous: initialReview, append: true }),
    mergeWork({ ...authored, pages: [...reviews.pages, ...authored.pages] }, { ticket: 1 }),
  ]) {
    expect(filterWork(list.rows, 'reviews', '', '')).toEqual([])
    expect(list.rows.map((row) => row.roles)).toEqual([['authored']])
    expect(workStatus(list.rows[0], updatedAt)).toBe('reply')
    expect(workStatus(list.rows[0], earlier)).toBe('activity')
  }

  const other = { ...item, mine: false }
  const page = {
    ...reviews,
    pages: [{ ...reviews.pages[0], items: [{ ...requested, mine: false }] }],
  }
  expect(mergeWork(page, { ticket: 2, recent: [other] }).rows).toEqual([])
  expect(updateListed(mergeWork(page, { ticket: 1 }), other, 2).rows).toEqual([])
  const unknown = { ...other, pull: { ...pull, requested: null } }
  expect(mergeWork(page, { ticket: 2, recent: [unknown] }).rows[0].roles).toEqual(['reviews'])
})

it('counts a multi-role PR once and keeps both filters when grouping loaded pages', () => {
  const both = row({ requested: 1 }).item
  const page = mergeWork(
    {
      kind: 'overview',
      partial: false,
      pages: [
        { role: 'authored', items: [both], next: 'more' },
        { role: 'reviews', items: [both], next: null },
        { role: 'assigned', items: [issue], next: null },
      ],
    },
    { ticket: 1 },
  )
  const next = mergeWork(
    { kind: 'overview', partial: false, pages: [{ role: 'authored', items: [both], next: null }] },
    { ticket: 2, previous: page, append: true },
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
  const ready = updateListed(next, item, 3)
  expect(filterWork(ready.rows, 'reviews', '', '')).toHaveLength(0)
  expect(groupWork(ready.rows, waits).mine.map((r) => r.status)).toEqual(['ready'])
  expect(groupWork(updateListed(ready, { ...item, state: 'MERGED' }, 4).rows, waits).mine).toEqual(
    [],
  )
})

it('takes delayed check evidence only for the current head and before a newer check', () => {
  const first = { item, confirmed: 1 }
  const sha = 'a'.repeat(40)
  const checks: ChecksOverview = {
    kind: 'overview',
    sha,
    checks: [],
    partial: false,
    state: 'failed',
  }
  const reviewed = observedHead(first, 3, sha)
  const failed = observedHead(reviewed, 2, checks)
  expect(failed.item.pull).toMatchObject({ head: sha, checks: 'FAILURE', review: 'APPROVED' })
  expect(observedHead(failed, 1, { ...checks, state: 'passed' })).toBe(failed)

  const newer = 'b'.repeat(40)
  const moved = observedHead(first, 2, newer)
  expect(moved.item.pull).toMatchObject({ head: newer, checks: 'UNKNOWN', review: 'UNKNOWN' })
  expect(observedHead(moved, 1, checks)).toBe(moved)
  expect(observedHead(moved, 1, sha)).toBe(moved)
})
