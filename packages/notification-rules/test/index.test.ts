import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  evaluate,
  maintainer,
  recommended,
  type Facts,
  type Rule,
} from '@kiroku/notification-rules'

const now = Date.parse('2026-07-20T15:30:00Z')
const run: Facts = {
  type: 'CheckSuite',
  reason: 'ci_activity',
  repo: 'fiction/calendar',
  unread: true,
  activity: now - 1000,
  exactRun: true,
  workflow: 11,
  conclusion: 'cancelled',
}
const pull: Facts = {
  type: 'PullRequest',
  reason: 'subscribed',
  repo: 'fiction/calendar',
  unread: false,
  activity: now - 1000,
  closed: true,
  activityAfterClose: false,
}
function check(category: Rule['category'], item: Facts) {
  return evaluate({ id: 'test', category }, item, now).result
}

test('the two presets differ and none of their rules infer a missing outcome from elapsed time', () => {
  assert.deepEqual(recommended, ['cancelled', 'approval', 'closed', 'dependency'])
  assert.equal(maintainer.length, 9)
  for (const category of maintainer) {
    const old = { ...run, exactRun: undefined, conclusion: undefined, activity: 1 }
    assert.notEqual(check(category, old), 'match')
  }
  assert.equal(check('approval', { ...run, reason: 'approval_requested' }), 'insufficient')
  assert.equal(
    check('approval', { ...run, reason: 'approval_requested', approvalResolved: true }),
    'match',
  )
  assert.equal(check('release', { ...pull, type: 'Release', olderRelease: true }), 'match')
  assert.equal(check('push', { ...pull, pushWithoutComment: true }), 'match')
  assert.equal(check('report', { ...pull, bot: true }), 'insufficient')
})

test('requires the verified routine report sender and type, independent of PR authorship', () => {
  const report = {
    ...pull,
    author: 'reader',
    bot: false,
    routineReport: true,
    reportSender: 'codecov[bot]',
    reportType: 'coverage-summary',
  }
  assert.equal(check('report', { ...pull, bot: true, routineReport: true }), 'insufficient')
  assert.equal(check('report', { ...report, reportSender: undefined }), 'insufficient')
  assert.equal(check('report', { ...report, reportType: undefined }), 'insufficient')
  assert.equal(check('report', { ...report, reportSender: 'other[bot]' }), 'none')
  assert.equal(check('report', { ...report, reportType: 'new-issue' }), 'none')
  assert.equal(check('report', { ...report, routineReport: false }), 'none')
  assert.equal(check('report', report), 'match')
  const { evidence } = evaluate({ id: 'report', category: 'report' }, report, now)
  assert.ok(
    evidence.some((entry) => entry.field === 'reportSender' && entry.value === report.reportSender),
  )
  assert.ok(
    evidence.some((entry) => entry.field === 'reportType' && entry.value === report.reportType),
  )
})

test('run identity, workflow and outcome are separate facts', () => {
  const rule = { id: '1', category: 'cancelled', repo: 'fiction/Calendar', workflow: 11 } as const
  const preview = evaluate(rule, run, now)
  assert.equal(preview.result, 'match')
  assert.deepEqual(evaluate(rule, run, now), preview)
  assert.ok(preview.evidence.some(({ field, value }) => field === 'exactRun' && value === true))
  assert.deepEqual(evaluate(rule, { ...run, exactRun: undefined }, now).missing, ['exactRun'])
  assert.equal(evaluate(rule, { ...run, workflow: 7, exactRun: undefined }, now).result, 'none')
  assert.equal(check('success', { ...run, conclusion: 'success' }), 'match')
  assert.equal(check('superseded', { ...run, superseded: true }), 'match')
  assert.equal(check('superseded', { ...run, superseded: true, conclusion: 'failure' }), 'none')
})

test('only read, resolved conversations without later activity qualify', () => {
  assert.equal(check('closed', pull), 'match')
  assert.equal(check('closed', { ...pull, unread: true }), 'none')
  assert.equal(check('closed', { ...pull, activityAfterClose: true }), 'none')
  assert.equal(check('closed', { ...pull, activityAfterClose: undefined }), 'insufficient')
})

test('bot authorship alone never implies a routine update', () => {
  const item = { ...pull, author: 'dependabot[bot]', bot: true }
  assert.equal(check('dependency', item), 'insufficient')
  assert.equal(check('dependency', { ...item, dependency: 'routine' }), 'match')
  for (const dependency of ['security', 'major'] as const) {
    assert.equal(check('dependency', { ...item, dependency }), 'none')
  }
  assert.equal(check('dependency', { ...item, author: 'mira', dependency: 'routine' }), 'none')
  assert.equal(check('dependency', { ...item, bot: false, dependency: 'routine' }), 'none')
})

test('custom conditions use an explicit reference time and reject invalid dates or empty rules', () => {
  const rule = { id: 'old', reason: 'ci_activity', olderThanDays: 3 }
  assert.equal(evaluate(rule, run, now).result, 'none')
  assert.equal(evaluate(rule, run, now + 3 * 86_400_000).result, 'match')
  assert.equal(evaluate({ id: 'empty' }, run, now).result, 'none')
  assert.equal(check('cancelled', { ...run, activity: now + 1 }), 'insufficient')
})

test('requires verified workflow identity even without a conclusion filter', () => {
  const filter = { id: 'preview', workflow: 11 }
  assert.equal(evaluate(filter, run, now).result, 'match')
  const unknown = evaluate(filter, { ...run, exactRun: undefined }, now)
  assert.equal(unknown.result, 'insufficient')
  assert.deepEqual(unknown.missing, ['exactRun'])
  assert.equal(evaluate(filter, { ...run, exactRun: false }, now).result, 'none')
  assert.equal(
    evaluate({ ...filter, author: 'deploy-bot' }, { ...run, author: 'someone' }, now).result,
    'none',
  )
})

test('keeps unknown rule categories from falling through to a wider match', () => {
  const unknown = JSON.parse('{"id":"v2","repo":"fiction/calendar","category":"later"}')
  assert.equal(evaluate(unknown, run, now).result, 'none')
  for (const activity of [-1, NaN, Infinity]) {
    assert.equal(
      evaluate({ id: 'cancelled', category: 'cancelled' }, { ...run, activity }, now).result,
      'insufficient',
    )
  }
})

test('makes a fresh execution decision from the same conditions when the run or scope changes', () => {
  const filter = {
    id: 'preview',
    repo: 'fiction/calendar',
    workflow: 11,
    category: 'cancelled',
  } as const
  const old = Object.freeze({ ...run })
  const preview = evaluate(filter, old, now)
  assert.equal(preview.result, 'match')
  assert.deepEqual(evaluate(filter, old, now), preview)
  assert.equal(evaluate(filter, { ...run, conclusion: 'failure' }, now).result, 'none')
  assert.equal(evaluate(filter, { ...run, repo: 'fiction/maps' }, now).result, 'none')
  assert.equal(evaluate(filter, { ...run, conclusion: undefined }, now).result, 'insufficient')
  assert.equal(preview.result, 'match')
})

test('requires the correct repository role and preserves independent security and major evidence', () => {
  const update = {
    ...pull,
    author: 'calendar-app',
    bot: false,
    dependency: 'routine' as const,
    mappedUpdater: true,
  }
  expectMatch('dependency', update)
  for (const extra of [
    { mappedUpdater: false, mappedReporter: true },
    { securityUpdate: true },
    { majorUpgrade: true },
  ])
    assert.equal(check('dependency', { ...update, ...extra }), 'none')
  for (const author of ['renovate', 'dependabot', 'renovate[bot]', 'dependabot[bot]']) {
    expectMatch('dependency', { ...update, author, bot: true, mappedUpdater: false })
  }
  const report = {
    ...pull,
    reportSender: 'calendar-app',
    reportType: 'coverage-summary',
    routineReport: true,
  }
  assert.equal(check('report', { ...report, mappedUpdater: true }), 'none')
  expectMatch('report', { ...report, mappedReporter: true })
  function expectMatch(category: Rule['category'], item: Facts) {
    assert.equal(check(category, item), 'match')
  }
})
