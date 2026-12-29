import { statusProvider, verificationFailure, withRecordsLimits } from '#src/gh'
import { allowance, object, secondaryLimit, timestamp } from '#src/status'
import { targetResolver, targetUrl } from '#src/targets'
import { workQuery } from '#src/work-query'
import type { RequestProvider, SyncOptions } from '#src/index'
import type {
  PullFacts,
  WorkComment,
  WorkItem,
  WorkPage,
  WorkRequest,
  WorkResult,
} from '#src/work-types'

type Query = NonNullable<ReturnType<typeof workQuery>>
const resolve = targetResolver()
const unavailable = { kind: 'error', reason: 'unavailable' } as const
const inaccessible = { kind: 'error', reason: 'inaccessible' } as const
const account = { kind: 'error', reason: 'account' } as const

function known<const T extends string>(value: unknown, options: T[]): T | 'UNKNOWN' {
  return options.find((option) => option === value) ?? 'UNKNOWN'
}

function checks(node: Record<string, unknown>): PullFacts['checks'] {
  const nodes = object(node.commits) && node.commits.nodes
  const last = Array.isArray(nodes) && nodes.length === 1 && nodes[0]
  const head = object(last) && last.commit
  if (
    !object(head) ||
    typeof node.headRefOid !== 'string' ||
    !/^[0-9a-f]{40}$/i.test(node.headRefOid) ||
    head.oid !== node.headRefOid
  )
    return 'UNKNOWN'
  const rollup = head.statusCheckRollup
  if (rollup === null) return 'NONE'
  return known(object(rollup) && rollup.state, [
    'SUCCESS',
    'FAILURE',
    'ERROR',
    'PENDING',
    'EXPECTED',
  ])
}

function facts(node: Record<string, unknown>, role: unknown): PullFacts {
  const count = object(node.reviewRequests) && node.reviewRequests.totalCount
  return {
    draft: typeof node.isDraft === 'boolean' ? node.isDraft : null,
    queued: typeof node.isInMergeQueue === 'boolean' ? node.isInMergeQueue : null,
    review:
      node.reviewDecision === null
        ? 'NONE'
        : known(node.reviewDecision, ['APPROVED', 'CHANGES_REQUESTED', 'REVIEW_REQUIRED']),
    requested:
      typeof count === 'number' && Number.isSafeInteger(count) && count >= 0 ? count : null,
    mergeable: known(node.mergeable, ['MERGEABLE', 'CONFLICTING']),
    mergeState: known(node.mergeStateStatus, [
      'CLEAN',
      'DIRTY',
      'BLOCKED',
      'BEHIND',
      'DRAFT',
      'HAS_HOOKS',
      'UNSTABLE',
    ]),
    permission:
      role === 'WRITE' || role === 'MAINTAIN' || role === 'ADMIN'
        ? 'write'
        : role === 'READ' || role === 'TRIAGE'
          ? 'read'
          : 'unknown',
    checks: checks(node),
  }
}

function author(value: unknown) {
  return object(value) && typeof value.login === 'string' ? value.login : null
}

function item(node: unknown): WorkItem | undefined {
  if (!object(node) || !object(node.repository) || typeof node.url !== 'string') return
  const ref = resolve(node.url)
  const repo = node.repository.nameWithOwner
  const updated = timestamp(node.updatedAt)
  const pull = node.__typename === 'PullRequest'
  const state = pull ? node.pullState : node.issueState
  if (
    !ref ||
    targetUrl(ref) !== node.url.toLowerCase() ||
    (!pull && node.__typename !== 'Issue') ||
    pull !== (ref.kind === 'pull_request') ||
    (state !== 'OPEN' && state !== 'CLOSED' && !(pull && state === 'MERGED')) ||
    !updated ||
    node.number !== Number(ref.number) ||
    typeof repo !== 'string' ||
    repo.toLowerCase() !== ref.repo.owner + '/' + ref.repo.name ||
    typeof node.title !== 'string' ||
    typeof node.id !== 'string' ||
    !node.id ||
    typeof node.viewerDidAuthor !== 'boolean'
  )
    return
  return {
    id: node.id,
    url: node.url,
    repo,
    number: node.number,
    title: node.title,
    author: author(node.author),
    mine: node.viewerDidAuthor,
    state,
    updatedAt: updated.toISOString(),
    pull: pull ? facts(node, node.repository.viewerPermission) : null,
  }
}

function thread(
  data: Record<string, unknown>,
  query: Extract<Query, { kind: 'thread' }>,
): WorkResult {
  const node = object(data.repository) && data.repository.issueOrPullRequest
  if (data.repository === null || node === null) return inaccessible
  const value = item(node)
  const { ref, either } = query
  if (
    !value ||
    !object(node) ||
    value.repo.toLowerCase() !== ref.repo.owner + '/' + ref.repo.name ||
    value.number !== Number(ref.number) ||
    (!either && targetUrl(ref) !== value.url.toLowerCase()) ||
    typeof node.bodyText !== 'string'
  )
    return unavailable
  const connection = node.comments
  const comments: WorkComment[] = []
  let partial = true
  if (object(connection) && Array.isArray(connection.nodes)) {
    partial = !object(connection.pageInfo) || connection.pageInfo.hasPreviousPage !== false
    for (const entry of connection.nodes.slice(-10)) {
      const created = object(entry) && timestamp(entry.createdAt)
      if (!created || typeof entry.bodyText !== 'string') {
        partial = true
        continue
      }
      comments.push({
        author: author(entry.author),
        body: entry.bodyText,
        createdAt: created.toISOString(),
      })
    }
  }
  return { kind: 'thread', item: value, body: node.bodyText, comments, partial }
}

function overview(
  data: Record<string, unknown>,
  query: Extract<Query, { kind: 'overview' }>,
  failed: Set<string>,
): WorkResult {
  const pages: WorkPage[] = []
  let partial = false
  for (const role of query.roles) {
    const group = data[role]
    if (
      failed.has(role) ||
      !object(group) ||
      !Array.isArray(group.nodes) ||
      !object(group.pageInfo)
    ) {
      partial = true
      continue
    }
    const items: WorkItem[] = []
    for (const node of group.nodes) {
      const value = item(node)
      if (
        !value ||
        value.state !== 'OPEN' ||
        (role === 'assigned') !== !value.pull ||
        (role === 'authored' && !value.mine)
      ) {
        partial = true
        continue
      }
      items.push(value)
    }
    const { hasNextPage, endCursor } = group.pageInfo
    const next =
      hasNextPage === true && typeof endCursor === 'string' && endCursor.length <= 1024 && endCursor
        ? endCursor
        : null
    if (hasNextPage !== false && !next) partial = true
    pages.push({ role, items, next })
  }
  return pages.length ? { kind: 'overview', pages, partial } : unavailable
}

/** On-demand GitHub.com work. Never return raw GraphQL errors, tokens or unrelated fields. */
export async function readGitHubWork(
  provider: RequestProvider,
  viewerId: number,
  input: WorkRequest,
  options: {
    signal: AbortSignal
    onBudget?: SyncOptions['onBudget']
    onLimit?: (until: number) => void
  },
): Promise<WorkResult> {
  const { signal, onLimit, onBudget } = options
  signal.throwIfAborted()
  const query = workQuery(input)
  if (!query || (provider.instance && provider.instance !== 'github.com'))
    return { kind: 'error', reason: 'invalid' }
  function limited(until?: number): WorkResult {
    onLimit?.(until && until > Date.now() ? until : Date.now() + 60_000)
    return { kind: 'error', reason: 'limited' }
  }
  try {
    const response = await withRecordsLimits(() =>
      statusProvider(provider).request('POST', '/graphql', {
        body: query.body,
        signal,
        mutates: false,
      }),
    )
    signal.throwIfAborted()
    const envelope = response.data
    const data = object(envelope) && envelope.data
    const budget = object(data) && object(data.rateLimit) ? data.rateLimit : undefined
    const reset = timestamp(budget?.resetAt)
    if (
      reset &&
      typeof budget?.remaining === 'number' &&
      Number.isSafeInteger(budget.remaining) &&
      budget.remaining >= 0
    ) {
      onBudget?.({
        remaining: budget.remaining,
        resetAt: reset.getTime(),
        cost: typeof budget.cost === 'number' && budget.cost > 0 ? budget.cost : 1,
      })
    }
    const { exhausted, retryAt, limitReset } = allowance(response, budget)
    const errors = object(envelope) ? (envelope.errors ?? []) : []
    if (!Array.isArray(errors)) return unavailable
    if (
      response.status === 429 ||
      secondaryLimit(envelope) ||
      errors.some(
        (e) =>
          secondaryLimit(e) ||
          (object(e) &&
            (e.type === 'RATE_LIMITED' ||
              (object(e.extensions) && e.extensions.code === 'RATE_LIMITED'))),
      )
    ) {
      return limited((retryAt ?? limitReset)?.getTime())
    }
    if (exhausted || retryAt) limited(retryAt?.getTime())
    if (response.status === 401) return account
    if (response.status === 403 || response.status === 404) return inaccessible
    if (response.status !== 200 || !object(data)) return unavailable
    if (!object(data.viewer) || data.viewer.databaseId !== viewerId) return account
    const failed = new Set<string>()
    for (const e of errors) {
      const path = object(e) && Array.isArray(e.path) && e.path[0]
      if (query.kind === 'overview' && query.roles.includes(path)) failed.add(path)
      else if (path === 'repository') return inaccessible
      else return unavailable
    }
    return query.kind === 'thread' ? thread(data, query) : overview(data, query, failed)
  } catch (error) {
    signal.throwIfAborted()
    const failure = verificationFailure(error)
    if (failure.status === 'rate-limited') return limited(failure.retryAt)
    if (failure.status === 'rejected' || failure.status === 'cli-missing') return account
    if (failure.status === 'permission') return inaccessible
    return unavailable
  }
}
