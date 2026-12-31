import { ForgeApiError } from 'forges'
import { statusProvider, VerificationLimit, verificationFailure, withRecordsLimits } from '#src/gh'
import { allowance, object, secondaryLimit, timestamp } from '#src/status'
import { targetResolver, targetUrl } from '#src/targets'
import { workQuery } from '#src/work-query'
import { createHash } from 'node:crypto'
import { addAbortListener } from 'node:events'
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
const account = { kind: 'error', reason: 'account' } as const

// Scope a denial to the validated input. A readable repository with a missing
// issue still confirms access to the other conversations in that repository.
function inaccessible(query: Query, repositoryVisible = false): WorkResult {
  const error = { kind: 'error', reason: 'inaccessible' } as const
  if (!('ref' in query)) return error
  const { repo, number } = query.ref
  return {
    ...error,
    denied: {
      repo: repo.owner + '/' + repo.name,
      ...(repositoryVisible ? { number: Number(number) } : {}),
    },
  }
}

function known<const T extends string>(value: unknown, options: T[]): T | 'UNKNOWN' {
  return options.find((option) => option === value) ?? 'UNKNOWN'
}

function checks(node: Record<string, unknown>, oid: string | null): PullFacts['checks'] {
  const nodes = object(node.commits) && node.commits.nodes
  const last = Array.isArray(nodes) && nodes.length === 1 && nodes[0]
  const head = object(last) && last.commit
  if (!object(head) || !oid || head.oid !== oid) return 'UNKNOWN'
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
  const head =
    typeof node.headRefOid === 'string' && /^[0-9a-f]{40}$/i.test(node.headRefOid)
      ? node.headRefOid
      : null
  return {
    head,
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
    checks: checks(node, head),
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

// Null can mean "none" or a failed resolver. Mask only the failed path,
// retaining sibling items, comments and cursors without mutating a provider response.
function withoutField(source: unknown, path: unknown[]): unknown {
  const [key, ...rest] = path
  if (
    Array.isArray(source) &&
    typeof key === 'number' &&
    Number.isInteger(key) &&
    key >= 0 &&
    key < source.length
  ) {
    const copy = source.slice()
    copy[key] = withoutField(copy[key], rest)
    return copy
  }
  if (object(source) && typeof key === 'string' && Object.hasOwn(source, key)) {
    return { ...source, [key]: withoutField(source[key], rest) }
  }
  return undefined
}

// A change to a link target can leave GitHub's rendered text unchanged.
// Only send the digest of the source Markdown across the desktop bridge.
export function workSourceDigest(markdown: unknown) {
  if (typeof markdown === 'string' && markdown.length <= 64 * 1024)
    return createHash('sha256').update(markdown).digest('hex')
}

function thread(
  data: Record<string, unknown>,
  query: Extract<Query, { kind: 'thread' }>,
  partial: boolean,
): WorkResult {
  const resume = 'id' in query
  const node = resume
    ? data.node
    : object(data.repository)
      ? data.repository.issueOrPullRequest
      : null
  if (node == null) return inaccessible(query, object(data.repository))
  const value = item(node)
  if (!value || !object(node) || typeof node.bodyText !== 'string') return unavailable
  if (resume) {
    if (value.id !== query.id) return unavailable
  } else {
    const { ref, either } = query
    if (
      value.repo.toLowerCase() !== ref.repo.owner + '/' + ref.repo.name ||
      value.number !== Number(ref.number) ||
      (!either && targetUrl(ref) !== value.url.toLowerCase())
    )
      return unavailable
  }
  const connection = node.comments
  const comments: WorkComment[] = []
  if (object(connection) && Array.isArray(connection.nodes)) {
    partial ||= !object(connection.pageInfo) || connection.pageInfo.hasPreviousPage !== false
    for (const entry of connection.nodes.slice(-10)) {
      const created = object(entry) && timestamp(entry.createdAt)
      if (!created || typeof entry.bodyText !== 'string') {
        partial = true
        continue
      }
      const id =
        typeof entry.id === 'string' && /^[\w+/=-]{1,256}$/.test(entry.id) ? entry.id : undefined
      const prefix = value.url + '#issuecomment-'
      const url =
        typeof entry.url === 'string' &&
        entry.url.startsWith(prefix) &&
        /^\d+$/.test(entry.url.slice(prefix.length))
          ? entry.url
          : undefined
      comments.push({
        ...(id && { id, sourceDigest: workSourceDigest(entry.body) }),
        ...(url && { url }),
        author: author(entry.author),
        body: entry.bodyText,
        createdAt: created.toISOString(),
      })
    }
  } else partial = true
  return {
    kind: 'thread',
    item: value,
    body: node.bodyText,
    sourceDigest: workSourceDigest(node.body),
    comments,
    partial,
  }
}

function overview(
  data: Record<string, unknown>,
  query: Extract<Query, { kind: 'overview' }>,
  partial: boolean,
): WorkResult {
  const pages: WorkPage[] = []
  for (const role of query.roles) {
    const group = data[role]
    if (!object(group) || !Array.isArray(group.nodes)) {
      partial = true
      continue
    }
    const items: WorkItem[] = []
    // Each GitHub search exposes at most 1,000 matches, even on its last page.
    if (typeof group.issueCount !== 'number' || group.issueCount > 1000) partial = true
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
    const { hasNextPage, endCursor } = object(group.pageInfo) ? group.pageInfo : {}
    const next =
      hasNextPage === true && typeof endCursor === 'string' && endCursor.length <= 1024 && endCursor
        ? endCursor
        : null
    if (hasNextPage !== false && !next) partial = true
    pages.push({ role, items, next })
  }
  return pages.length ? { kind: 'overview', pages, partial } : unavailable
}

export function isWorkThrottled(result: unknown) {
  return (
    isThrottled(result) ||
    (object(result) && Array.isArray(result.errors) && result.errors.some(isThrottled))
  )
}

function isThrottled(error: unknown) {
  return (
    secondaryLimit(error) ||
    (object(error) &&
      (error.type === 'RATE_LIMITED' ||
        (typeof error.message === 'string' && /api rate limit exceeded/i.test(error.message)) ||
        (object(error.extensions) && error.extensions.code === 'RATE_LIMITED')))
  )
}

// ResumeThread asks for one node by ID. A request-level rejection can
// omit data entirely. Denials on individual fields still allow siblings.
function deniesResume(error: unknown) {
  if (!object(error) || isThrottled(error)) return false
  const { path, type, extensions } = error
  if (Array.isArray(path) && path.length && (path.length !== 1 || path[0] !== 'node')) return false
  const code = type ?? (object(extensions) && extensions.code)
  return ['FORBIDDEN', 'NOT_FOUND', 'INSUFFICIENT_SCOPES', 'UNAUTHORIZED'].includes(String(code))
}

// A CLI credential check can outlive this caller and still serve other requests.
function waitForWork<T>(request: Promise<T>, signal: AbortSignal) {
  let listener: Disposable
  const aborted = new Promise<never>((_, reject) => {
    listener = addAbortListener(signal, () => reject(signal.reason))
  })
  return Promise.race([request, aborted]).finally(() => listener[Symbol.dispose]())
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
    const request = withRecordsLimits(() =>
      statusProvider(provider).request('POST', '/graphql', {
        body: query.body,
        signal,
        mutates: false,
      }),
    )
    const response = await waitForWork(request, signal)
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
      (response.status === 403 && (exhausted || retryAt)) ||
      secondaryLimit(envelope)
    )
      return limited((retryAt ?? limitReset)?.getTime())

    // A throttled field can coexist with funded results in a single HTTP 200.
    const throttled = errors.some(isThrottled)
    if (throttled || exhausted || retryAt)
      limited((retryAt ?? (throttled ? limitReset : undefined))?.getTime())
    const failure = throttled ? ({ kind: 'error', reason: 'limited' } as const) : unavailable
    if (response.status === 401) return account
    if (response.status === 403 || response.status === 404)
      return throttled ? failure : inaccessible(query)
    if (response.status !== 200) return failure
    if (object(data) && (!object(data.viewer) || data.viewer.databaseId !== viewerId))
      return account
    if ('id' in query && errors.some(deniesResume)) return inaccessible(query)
    if (!object(data)) return failure

    const roots = query.kind === 'overview' ? query.roles : ['id' in query ? 'node' : 'repository']
    const readable = { ...data }
    let partial = false
    let workThrottled = false
    for (const e of errors) {
      if (!object(e) || !Array.isArray(e.path) || e.path.length > 16) return failure
      const [root, ...rest] = e.path
      // A limit on the budget field delays future reads but cannot mask a denial.
      if (root === 'rateLimit') continue
      if (!roots.includes(root)) return failure
      workThrottled ||= isThrottled(e)
      partial = true
      readable[root] = withoutField(readable[root], rest)
    }
    const result =
      query.kind === 'thread'
        ? thread(readable, query, partial)
        : overview(readable, query, partial)
    return workThrottled && result.kind === 'error' ? failure : result
  } catch (error) {
    signal.throwIfAborted()
    if (error instanceof VerificationLimit) return { kind: 'error', reason: 'limited' }
    const failure = verificationFailure(error)
    if (failure.status === 'rate-limited') return limited(failure.retryAt)
    if (failure.status === 'rejected' || failure.status === 'cli-missing') return account
    if (failure.status === 'permission' || (error instanceof ForgeApiError && error.status === 404))
      return inaccessible(query)
    return unavailable
  }
}
