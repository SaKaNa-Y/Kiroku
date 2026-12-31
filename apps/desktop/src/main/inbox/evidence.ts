import { AccessDenied, checkAccess } from '../work-access'
import { GitHubFailure } from '../github-session'
import * as z from 'zod/mini'
import {
  activityFields,
  activity,
  actorFields,
  identity,
  interval,
  fingerprint,
  type ReadPoint,
} from './activity'
import { inspectCoverage } from './coverage'
import { inspectDependency } from './dependencies'
import {
  sameSender,
  enabledRules,
  type InboxThread,
  type RuleSettings,
  type Signals,
} from '../../shared/inbox'
import type { GitHubSession } from '../github-session'

const timestamp = z.iso.datetime({ offset: true })
const id = z.int().check(z.positive())
const count = z.looseObject({ totalCount: z.int().check(z.nonnegative()) })
const pull = z.object({
  data: z.object({
    viewer: z.object({ databaseId: id }),
    repository: z.object({
      id: z.optional(z.string()),
      pullRequest: z.looseObject({
        url: z.string(),
        closed: z.boolean(),
        closedAt: z.nullable(timestamp),
        updatedAt: timestamp,
        author: z.looseObject({ login: z.string(), __typename: z.string() }),
        assignees: count,
        reviewRequests: count,
        reviews: count,
      }),
    }),
  }),
  errors: z.optional(z.array(z.never())),
})
const issue = z.object({
  html_url: z.string(),
  state: z.enum(['open', 'closed']),
  closed_at: z.nullable(timestamp),
  updated_at: timestamp,
  assignees: z.array(z.object({ login: z.string() })),
  user: z.object({ login: z.string(), type: z.string() }),
})
const build = z.object({
  id,
  url: z.string(),
  updated_at: timestamp,
  status: z.literal('completed'),
  conclusion: z.string(),
  workflow_id: z.optional(id),
  head_branch: z.nullish(z.string()),
  run_attempt: z.optional(id),
})
const release = z.object({ id, url: z.string(), published_at: timestamp, draft: z.literal(false) })

const query = `query InboxProtection($owner:String!, $repo:String!, $number:Int!) {
  viewer { databaseId }
  repository(owner:$owner, name:$repo) {
    id
    pullRequest(number:$number) {
      url closed closedAt updatedAt author { ${actorFields} }
      ${activityFields}
      assignees(first:100) { totalCount pageInfo {hasNextPage} nodes {id} }
      reviewRequests(first:100) { totalCount pageInfo {hasNextPage} nodes {id} }
      reviews(first:1, states:[PENDING]) { totalCount }
    }
  }
}`

function closed(item: InboxThread, status: boolean, at: string | null, updated: string) {
  return {
    closed: status,
    activityAfterClose: at
      ? Math.max(Date.parse(updated), Date.parse(item.updatedAt)) > Date.parse(at)
      : undefined,
  }
}

export function candidate(item: InboxThread, settings: RuleSettings) {
  if (!settings.enabled || item.done || item.detached || item.unknown) return false
  return enabledRules(settings).some((rule) => {
    if (rule.repo && rule.repo.toLowerCase() !== item.repo.toLowerCase()) return false
    if (rule.type && item.kind !== rule.type) return false
    if (rule.reason && item.reason !== rule.reason) return false
    switch (rule.category) {
      case 'approval':
        return item.reason === 'approval_requested'
      case 'success':
      case 'cancelled':
      case 'superseded':
        return item.reason === 'ci_activity'
      case 'closed':
        return !item.unread && !!item.target
      case 'dependency':
      case 'push':
      case 'report':
        return item.kind === 'PullRequest'
      case 'release':
        return item.kind === 'Release'
      default:
        return true
    }
  })
}

async function inspect(
  session: GitHubSession,
  item: InboxThread,
  settings: RuleSettings,
  before?: ReadPoint,
): Promise<Signals> {
  const at = Date.now()
  const invalid = { at, facts: {}, uncertain: true }
  if (!session.hasDraft || !session.current()) return invalid
  const hasDraft = await session.hasDraft(item)
  if (hasDraft !== false || !session.current()) return { ...invalid, hasDraft }
  const login = session.account.login.toLowerCase()
  if (item.target && item.number && item.kind === 'PullRequest') {
    const [owner, repo] = item.repo.split('/')
    const number = item.number
    const metadata = async () => {
      const raw = await session.graphql(query, { owner, repo, number })
      if (raw && typeof raw === 'object')
        checkAccess(raw as Record<string, unknown>, { repo: item.repo, number }, session.account.id)
      return pull.parse(raw).data
    }
    const result = await metadata()
    const data = result.repository.pullRequest
    if (result.viewer.databaseId !== session.account.id || data.url !== item.target) return invalid
    const author = data.author.login
    const bot = data.author.__typename === 'Bot'
    const signals: Signals = {
      at,
      hasDraft: data.reviews.totalCount > 0,
      review: data.reviewRequests.totalCount > 0,
      assigned: data.assignees.totalCount > 0,
      ownReply: author.toLowerCase() === login && !!(item.commentUrl || item.otherComment),
      facts: { author, bot, ...closed(item, data.closed, data.closedAt, data.updatedAt) },
    }
    const repositoryId = result.repository.id
    const pr = activity.safeParse(data).data
    if (!pr || !repositoryId || !session.current()) {
      if (
        !bot &&
        data.author.__typename === 'User' &&
        data.closed &&
        !item.unread &&
        !settings.senders?.some(
          (entry) =>
            entry.role === 'updater' && entry.repo.toLowerCase() === item.repo.toLowerCase(),
        )
      )
        return signals
      return { ...signals, uncertain: true, caution: 'activityUnknown' }
    }
    // Supplemental reads can outlive the head, review or report revision.
    const originalState = fingerprint(result)
    const stillCurrent = async () =>
      session.current() && fingerprint(await metadata()) === originalState && session.current()
    const original = identity(item.repo, repositoryId, pr.author, 'updater')
    const change = interval(item, repositoryId, pr, signals, before)
    const latest =
      change.report ??
      pr.comments.nodes.find(
        (node) =>
          item.commentUrl ===
          `https://api.github.com/repos/${item.repo}/issues/comments/${node.databaseId}`,
      )
    const reporter = latest && identity(item.repo, repositoryId, latest.author, 'reporter')
    signals.identities = reporter ? [original, reporter] : [original]
    const builtin = bot && /^(dependabot|renovate)(?:\[bot\])?$/i.test(author)
    const mapped = settings.senders?.some((entry) => sameSender(entry, original))
    const shared = (login: string) => /^github-actions(?:\[bot\])?$/i.test(login)
    const unsure = (caution: Signals['caution']) => {
      signals.uncertain = true
      signals.caution = caution
      return signals
    }
    if ((builtin || mapped) && !shared(author)) {
      signals.facts.mappedUpdater = !!mapped
      // Missing access to a manifest or advisory does not revoke PR access.
      try {
        await inspectDependency(session, item, repositoryId, pr, signals)
      } catch {
        return unsure('dependencyUnknown')
      }
      if (!signals.uncertain && !(await stillCurrent())) return invalid
      return signals
    }
    if (
      bot ||
      settings.senders?.some(
        (entry) =>
          entry.role === 'updater' &&
          entry.repositoryId === repositoryId &&
          entry.login.toLowerCase() === author.toLowerCase(),
      )
    )
      return unsure('dependencyUnknown')
    if (!item.unread) return signals
    if (change.caution) {
      if (
        !enabledRules(settings).some(
          (rule) => rule.custom || rule.category === 'push' || rule.category === 'report',
        )
      )
        return signals
      return unsure(change.caution)
    }
    if (change.push) {
      signals.facts.pushWithoutComment = true
      signals.ownReply = false
      return signals
    }
    if (!reporter || !change.report || shared(reporter.login)) return unsure('activityUnknown')
    const known = reporter.type === 'Bot' && /^codecov(?:\[bot\])?$/i.test(reporter.login)
    const mappedReporter = settings.senders?.some((entry) => sameSender(entry, reporter))
    if (!known && !mappedReporter) return unsure('activityUnknown')
    if (
      !settings.inspectReports ||
      !enabledRules(settings).some(
        (rule) =>
          rule.category === 'report' &&
          (!rule.repo || rule.repo.toLowerCase() === item.repo.toLowerCase()) &&
          (!rule.reason || rule.reason === item.reason) &&
          (!rule.type || rule.type === item.kind) &&
          (!rule.author || rule.author.toLowerCase() === author.toLowerCase()),
      )
    )
      return unsure('reportUnknown')
    const reportId = await inspectCoverage(session, item, pr, change.report).catch(() => undefined)
    if (!reportId) return unsure('reportChanged')
    if (!(await stillCurrent())) return invalid
    signals.evidenceId = fingerprint([signals.evidenceId, reportId])
    signals.ownReply = false
    signals.facts.reportSender = reporter.login
    signals.facts.mappedReporter = !!mappedReporter
    signals.facts.reportType = 'coverage-summary'
    signals.facts.routineReport = true
    return signals
  }
  const base = '/repos/' + item.repo + '/'
  if (item.kind === 'Issue' && item.target && item.number) {
    const data = issue.parse(await session.read(base + 'issues/' + item.number))
    if (data.html_url !== item.target) return invalid
    return {
      at,
      hasDraft,
      assigned: !!data.assignees.length,
      facts: {
        author: data.user.login,
        bot: data.user.type === 'Bot',
        ...closed(item, data.state === 'closed', data.closed_at, data.updated_at),
      },
    }
  }
  if (!item.subject) return invalid
  const { kind, id } = item.subject
  const path = base + kind + '/' + id
  const url = 'https://api.github.com' + path
  if (kind === 'releases') {
    const current = release.parse(await session.read(path))
    if (current.id !== id || current.url !== url || !session.current()) return invalid
    const latest = release.parse(await session.read(base + 'releases/latest'))
    const olderRelease =
      latest.url === 'https://api.github.com' + base + 'releases/' + latest.id &&
      current.id !== latest.id &&
      Date.parse(current.published_at) < Date.parse(latest.published_at)
    return { at, hasDraft, facts: { olderRelease } }
  }
  const run = build.parse(await session.read(path))
  if (
    run.id !== id ||
    run.url !== url ||
    Date.parse(run.updated_at) > Date.parse(item.updatedAt) ||
    (run.run_attempt && run.run_attempt !== 1)
  )
    return invalid
  const signals: Signals = {
    at,
    hasDraft,
    facts: {
      exactRun: true,
      conclusion: run.conclusion,
      workflow: run.workflow_id,
      approvalResolved: kind === 'actions/runs' && item.reason === 'approval_requested',
    },
  }
  if (
    run.workflow_id &&
    run.head_branch &&
    session.current() &&
    enabledRules(settings).some((rule) => rule.category === 'superseded')
  ) {
    const path =
      base +
      'actions/workflows/' +
      run.workflow_id +
      '/runs?per_page=1&branch=' +
      encodeURIComponent(run.head_branch)
    const result = await session.read(path)
    const next = z
      .object({
        workflow_runs: z.array(
          z.object({
            workflow_id: z.int(),
            head_branch: z.string(),
            created_at: timestamp,
          }),
        ),
      })
      .parse(result).workflow_runs[0]
    signals.facts.superseded =
      !!next &&
      next.workflow_id === run.workflow_id &&
      next.head_branch === run.head_branch &&
      Date.parse(next.created_at) > Date.parse(run.updated_at)
  }
  return signals
}

export async function inspectThread(
  session: GitHubSession,
  item: InboxThread,
  settings: RuleSettings,
  before?: ReadPoint,
): Promise<Signals> {
  try {
    return await inspect(session, item, settings, before)
  } catch (error) {
    if (error instanceof AccessDenied) session.denied?.(error.scope)
    else if (
      item.number &&
      error instanceof GitHubFailure &&
      [401, 403, 404].includes(error.status)
    )
      session.denied?.({ repo: item.repo, number: item.number })
    return { at: Date.now(), facts: {}, uncertain: true } satisfies Signals
  }
}
