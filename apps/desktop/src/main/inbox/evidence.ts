import { AccessDenied, checkAccess } from '../work-access'
import { GitHubFailure } from '../github-session'
import * as z from 'zod/mini'
import { enabledRules, type InboxThread, type RuleSettings, type Signals } from '../../shared/inbox'
import type { GitHubSession } from '../github-session'

const timestamp = z.iso.datetime({ offset: true })
const id = z.int().check(z.positive())
const count = z.object({ totalCount: z.int().check(z.nonnegative()) })
const pull = z.object({
  data: z.object({
    viewer: z.object({ databaseId: id }),
    repository: z.object({
      pullRequest: z.object({
        url: z.string(),
        closed: z.boolean(),
        closedAt: z.nullable(timestamp),
        updatedAt: timestamp,
        author: z.object({ login: z.string(), __typename: z.string() }),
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
    pullRequest(number:$number) {
      url closed closedAt updatedAt author { login __typename }
      assignees(first:1) { totalCount }
      reviewRequests(first:1) { totalCount }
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
  allowed: () => boolean,
): Promise<Signals> {
  const at = Date.now()
  const invalid = { at, facts: {}, uncertain: true }
  if (!session.hasDraft || !allowed()) return invalid
  const hasDraft = await session.hasDraft(item)
  if (hasDraft !== false || !allowed()) return { ...invalid, hasDraft }
  const login = session.account.login.toLowerCase()
  if (item.target && item.number && item.kind === 'PullRequest') {
    const [owner, repo] = item.repo.split('/')
    const raw = await session.graphql(query, { owner, repo, number: item.number }, allowed)
    if (raw && typeof raw === 'object')
      checkAccess(
        raw as Record<string, unknown>,
        { repo: item.repo, number: item.number },
        session.account.id,
      )
    const result = pull.parse(raw).data
    const data = result.repository.pullRequest
    if (result.viewer.databaseId !== session.account.id || data.url !== item.target) return invalid
    const author = data.author.login
    const bot = data.author.__typename === 'Bot'
    return {
      at,
      hasDraft: data.reviews.totalCount > 0,
      // A bot name alone cannot establish the security or major-version boundary.
      uncertain: bot && ['renovate[bot]', 'dependabot[bot]'].includes(author.toLowerCase()),
      review: data.reviewRequests.totalCount > 0,
      assigned: data.assignees.totalCount > 0,
      ownReply: author.toLowerCase() === login && !!item.commentUrl,
      facts: { author, bot, ...closed(item, data.closed, data.closedAt, data.updatedAt) },
    }
  }
  const base = '/repos/' + item.repo + '/'
  if (item.kind === 'Issue' && item.target && item.number) {
    const data = issue.parse(await session.read(base + 'issues/' + item.number, allowed))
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
    const current = release.parse(await session.read(path, allowed))
    if (current.id !== id || current.url !== url || !allowed()) return invalid
    const latest = release.parse(await session.read(base + 'releases/latest', allowed))
    const olderRelease =
      latest.url === 'https://api.github.com' + base + 'releases/' + latest.id &&
      current.id !== latest.id &&
      Date.parse(current.published_at) < Date.parse(latest.published_at)
    return { at, hasDraft, facts: { olderRelease } }
  }
  const run = build.parse(await session.read(path, allowed))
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
    allowed() &&
    enabledRules(settings).some((rule) => rule.category === 'superseded')
  ) {
    const path =
      base +
      'actions/workflows/' +
      run.workflow_id +
      '/runs?per_page=1&branch=' +
      encodeURIComponent(run.head_branch)
    const result = await session.read(path, allowed)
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
  allowed: () => boolean,
): Promise<Signals> {
  try {
    const signals = await inspect(session, item, settings, allowed)
    if (!allowed()) signals.uncertain = true
    return signals
  } catch (error) {
    if (error instanceof AccessDenied) session.denied?.(error.scope)
    else if (
      item.number &&
      error instanceof GitHubFailure &&
      (error.dispatched || allowed()) &&
      [401, 403, 404].includes(error.status)
    )
      session.denied?.({ repo: item.repo, number: item.number })
    return { at: Date.now(), facts: {}, uncertain: true } satisfies Signals
  }
}
