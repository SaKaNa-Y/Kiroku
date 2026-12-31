export const recommended = ['cancelled', 'approval', 'closed', 'dependency'] as const
export const maintainer = [
  ...recommended,
  'success',
  'superseded',
  'push',
  'release',
  'report',
] as const
type Category = (typeof maintainer)[number]

export interface Rule {
  id: string
  category?: Category
  repo?: string
  type?: string
  reason?: string
  workflow?: number
  author?: string
  olderThanDays?: number
}

export interface Facts {
  repo: string
  type: string
  reason: string
  unread: boolean
  activity: number
  /** The original author, independent of the last commenter. */
  author?: string
  bot?: boolean
  /** A workflow ID is reusable across runs. */
  workflow?: number
  exactRun?: boolean
  conclusion?: string
  approvalResolved?: boolean
  /** The provider has verified a newer run on this workflow and branch. */
  superseded?: boolean
  closed?: boolean
  activityAfterClose?: boolean
  /** A repository and actor ID match for this role. Login filters remain independent. */
  mappedUpdater?: boolean
  mappedReporter?: boolean
  securityUpdate?: boolean
  majorUpgrade?: boolean
  dependency?: 'routine' | 'security' | 'major' | 'other'
  pushWithoutComment?: boolean
  olderRelease?: boolean
  /** Verified sender and kind of the latest report. A title or the PR author's identity is insufficient. */
  reportSender?: string
  reportType?: string
  /** The provider verified that this report raises no new problem. */
  routineReport?: boolean
}

interface Evidence {
  field: keyof Facts
  value: string | number | boolean
}

export interface Match {
  id: string
  result: 'match' | 'none' | 'insufficient'
  evidence: Evidence[]
  missing: (keyof Facts)[]
}

/**
 * Evaluate the same declarative conditions for preview and execution.
 * A contradiction wins over an unknown field. A missing fact never matches.
 */
export function evaluate(rule: Rule, facts: Facts, now: number): Match {
  const evidence: Evidence[] = []
  const missing: (keyof Facts)[] = []
  let excluded = rule.category !== undefined && !maintainer.includes(rule.category)
  function check<K extends keyof Facts>(field: K, test: (value: NonNullable<Facts[K]>) => boolean) {
    const value = facts[field]
    if (value == null) {
      missing.push(field)
      return
    }
    evidence.push({ field, value })
    if (!test(value)) excluded = true
  }
  if (rule.repo) check('repo', (repo) => repo.toLowerCase() === rule.repo!.toLowerCase())
  if (rule.reason) check('reason', (reason) => reason === rule.reason)
  if (rule.type) check('type', (type) => type === rule.type)
  if (rule.author) check('author', (author) => author.toLowerCase() === rule.author!.toLowerCase())
  if (rule.workflow !== undefined) {
    check('workflow', (id) => id > 0 && Number.isSafeInteger(id) && id === rule.workflow)
    if (
      !rule.category ||
      !['cancelled', 'success', 'superseded', 'approval'].includes(rule.category)
    )
      check('exactRun', (value) => value === true)
  }
  if (rule.olderThanDays !== undefined) {
    check(
      'activity',
      (time) => rule.olderThanDays! > 0 && now - time >= rule.olderThanDays! * 86_400_000,
    )
  }

  switch (rule.category) {
    case 'cancelled':
    case 'success':
    case 'superseded':
      check('reason', (reason) => reason === 'ci_activity')
      check('exactRun', (value) => value === true)
      if (rule.category === 'superseded') {
        check('superseded', (value) => value === true)
        // A retry is not a resolution of a failed run.
        check('conclusion', (value) => value === 'success' || value === 'cancelled')
      } else {
        check('conclusion', (value) => value === rule.category)
      }
      break
    case 'approval':
      check('reason', (reason) => reason === 'approval_requested')
      check('exactRun', (value) => value === true)
      check('approvalResolved', (value) => value === true)
      break
    case 'closed':
      check('type', (type) => type === 'PullRequest' || type === 'Issue')
      check('unread', (unread) => !unread)
      check('closed', (value) => value === true)
      check('activityAfterClose', (later) => !later)
      break
    case 'dependency':
      check('type', (type) => type === 'PullRequest')
      if (facts.mappedUpdater) {
        check('mappedUpdater', (value) => value === true)
        check('author', Boolean)
      } else {
        check('author', (login) => /^(dependabot|renovate)(?:\[bot\])?$/i.test(login))
        check('bot', (value) => value === true)
      }
      if (facts.majorUpgrade) check('majorUpgrade', (major) => !major)
      if (facts.securityUpdate) check('securityUpdate', (security) => !security)
      check('dependency', (update) => update === 'routine')
      break
    case 'push':
      check('type', (type) => type === 'PullRequest')
      check('pushWithoutComment', (value) => value === true)
      break
    case 'release':
      check('type', (type) => type === 'Release')
      check('olderRelease', (value) => value === true)
      break
    case 'report':
      // A new sender or report kind needs its own explicit preset decision.
      check('type', (type) => type === 'PullRequest')
      if (facts.mappedReporter) {
        check('mappedReporter', (value) => value === true)
        check('reportSender', Boolean)
      } else check('reportSender', (login) => /^codecov(?:\[bot\])?$/i.test(login))
      check('reportType', (type) => type === 'coverage-summary')
      check('routineReport', (value) => value === true)
      break
  }
  if (!evidence.length && !missing.length) excluded = true
  if (
    !Number.isSafeInteger(facts.activity) ||
    facts.activity < 0 ||
    facts.activity > now ||
    !Number.isSafeInteger(now)
  )
    if (!missing.includes('activity')) missing.push('activity')
  const result = excluded ? 'none' : missing.length ? 'insufficient' : 'match'
  return { id: rule.id, result, evidence, missing }
}
