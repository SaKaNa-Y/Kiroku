import { statusProvider } from '#src/gh'
import { targetUrl } from '#src/targets'
import type { BaseOptions, ForgeResponse } from 'forges'
import type { RequestProvider, SyncData, SyncError, TargetRef, TargetResult } from '#src/index'

type Outcome = TargetResult & { ref: TargetRef }

function statusQuery(targets: readonly TargetRef[]) {
  // resource(url:) can miss a mixed-case repository after target normalization.
  const variables: Record<string, string | number> = {}
  const parameters = targets.map(({ repo, number }, i) => {
    variables[`owner${i}`] = repo.owner
    variables[`name${i}`] = repo.name
    variables[`number${i}`] = Number(number)
    return `$owner${i}: String!, $name${i}: String!, $number${i}: Int!`
  })
  const fields = targets.map((ref, i) => {
    const pull = ref.kind === 'pull_request'
    return `t${i}: repository(owner: $owner${i}, name: $name${i}) {
      visibility
      target: ${pull ? 'pullRequest' : 'issue'}(number: $number${i}) {
        __typename number url title state updatedAt closedAt ${pull ? 'isDraft mergedAt mergeCommit { oid }' : ''}
      }
    }`
  })
  const query = `query Status(${parameters.join(', ')}) {
    ${fields.join('\n')}
    rateLimit { cost remaining resetAt }
  }`
  return { query, variables }
}

export function object(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function timestamp(value: unknown) {
  if (typeof value !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?Z$/.test(value))
    return undefined
  const date = new Date(value)
  if (Number.isFinite(date.getTime()) && date.toISOString().slice(0, 19) === value.slice(0, 19))
    return date
}

function invalid(): SyncError {
  return { code: 'provider_error', message: 'Invalid GitHub status response.' }
}

export function secondaryLimit(error: unknown) {
  return (
    object(error) &&
    typeof error.message === 'string' &&
    /secondary rate limit|abuse detection|submitted too quickly/i.test(error.message)
  )
}

function failure(type: unknown, retryAt?: Date): SyncError {
  switch (type) {
    case 401:
    case 'UNAUTHORIZED':
      return { code: 'unauthorized', message: 'GitHub authentication failed.' }
    case 403:
    case 'FORBIDDEN':
    case 'INSUFFICIENT_SCOPES':
      return { code: 'forbidden', message: 'GitHub denied access.' }
    case 404:
    case 'NOT_FOUND':
      return { code: 'not_found', message: 'Target missing or inaccessible.' }
    case 429:
    case 'RATE_LIMITED':
      return { code: 'rate_limited', message: 'GitHub rate limit reached.', retryAt }
    default:
      return invalid()
  }
}

function repositoryVisibility(value: unknown): SyncData['visibility'] {
  switch (value) {
    case 'PUBLIC':
      return 'public'
    case 'PRIVATE':
      return 'private'
    case 'INTERNAL':
      return 'internal'
  }
}

function observation(ref: TargetRef, repo: unknown, checkedAt: Date): Outcome {
  const failed = { ref, ok: false, error: invalid() } as const
  if (repo === null || (object(repo) && repo.target === null))
    return {
      ref,
      ok: false,
      error: { ...failure('NOT_FOUND'), scope: repo === null ? 'repository' : 'target' },
    }
  if (!object(repo)) return failed
  const node = repo.target
  if (
    !object(node) ||
    node.number !== Number(ref.number) ||
    typeof node.url !== 'string' ||
    node.url.toLowerCase() !== targetUrl(ref) ||
    typeof node.title !== 'string'
  )
    return failed

  const updatedAt = timestamp(node.updatedAt)
  const closedAt = timestamp(node.closedAt)
  if (!updatedAt || (node.state === 'OPEN' ? node.closedAt !== null : !closedAt)) return failed
  const visibility = repositoryVisibility(repo.visibility)
  const common = {
    url: node.url,
    title: node.title,
    checkedAt,
    updatedAt,
    closedAt,
    ...(visibility && { visibility }),
  }
  const state = node.state === 'OPEN' ? 'open' : node.state === 'CLOSED' ? 'closed' : undefined
  if (ref.kind === 'issue') {
    if (node.__typename !== 'Issue' || !state) return failed
    return { ok: true, ref: { ...ref, kind: 'issue' }, data: { ...common, state } }
  }
  const mergedAt = timestamp(node.mergedAt)
  if (
    node.__typename !== 'PullRequest' ||
    typeof node.isDraft !== 'boolean' ||
    (node.state === 'MERGED' ? !mergedAt : !state || node.mergedAt !== null)
  )
    return failed
  const oid = object(node.mergeCommit) ? node.mergeCommit.oid : undefined
  return {
    ok: true,
    ref: { ...ref, kind: 'pull_request' },
    data: {
      ...common,
      state: state ?? 'merged',
      isDraft: node.isDraft,
      mergedAt,
      ...(mergedAt && typeof oid === 'string' && /^[a-f0-9]{40}$/i.test(oid)
        ? { mergeCommit: oid.toLowerCase() }
        : {}),
    },
  }
}

function endpoint(provider: RequestProvider) {
  // forges resolves relative paths against Enterprise's REST base, including /v3.
  if (
    'forge' in provider &&
    provider.forge === 'github' &&
    'baseUrl' in provider &&
    typeof provider.baseUrl === 'string' &&
    /\/v3\/?$/.test(provider.baseUrl)
  ) {
    return provider.baseUrl.replace(/\/v3\/?$/, '/graphql')
  }
  return '/graphql'
}

export function allowance(
  { headers, rateLimit }: ForgeResponse<unknown>,
  budget?: Record<string, unknown>,
) {
  const after = headers.get('retry-after')
  const retry =
    after && /^\d+$/.test(after)
      ? Date.now() + Number(after) * 1000
      : after?.endsWith('GMT')
        ? Date.parse(after)
        : NaN
  const delay = new Date(retry)
  const resource = rateLimit?.resource ?? headers.get('x-ratelimit-resource')
  const graphql = !resource || resource === 'graphql'
  const header = headers.get('x-ratelimit-reset')
  const reset = new Date(header && /^\d+$/.test(header) ? Number(header) * 1000 : NaN)
  const resetAt =
    timestamp(budget?.resetAt) ??
    (graphql
      ? (rateLimit?.resetAt ?? (Number.isFinite(reset.getTime()) ? reset : undefined))
      : undefined)
  const remaining =
    budget?.remaining ??
    (graphql ? (rateLimit?.remaining ?? headers.get('x-ratelimit-remaining')) : undefined)
  const exhausted = remaining === 0 || remaining === '0'
  const retryAfter = Number.isFinite(delay.getTime()) ? delay : undefined
  // A balance can reset long after a secondary restriction ends.
  const retryAt =
    exhausted && resetAt && (!retryAfter || resetAt > retryAfter) ? resetAt : retryAfter
  return { exhausted, retryAt, limitReset: remaining == null ? resetAt : undefined }
}

export async function readStatus(
  provider: RequestProvider,
  targets: readonly TargetRef[],
  options: BaseOptions,
  limit: (retryAt?: Date) => void,
  onBudget?: (budget: { remaining: number; cost: number; resetAt: number }) => void,
): Promise<readonly Outcome[]> {
  const response = await statusProvider(provider).request('POST', endpoint(provider), {
    signal: options.signal,
    mutates: false,
    body: statusQuery(targets),
  })
  const failAll = (error: SyncError): Outcome[] => targets.map((ref) => ({ ref, ok: false, error }))
  const { status, data: envelope } = response
  const data = object(envelope) ? envelope.data : undefined
  const budget = object(data) && object(data.rateLimit) ? data.rateLimit : undefined
  const reset = timestamp(budget?.resetAt)
  if (
    reset &&
    typeof budget?.remaining === 'number' &&
    Number.isSafeInteger(budget.remaining) &&
    budget.remaining >= 0
  )
    onBudget?.({
      remaining: budget.remaining,
      cost: typeof budget.cost === 'number' && budget.cost > 0 ? budget.cost : 1,
      resetAt: reset.getTime(),
    })
  const { exhausted, retryAt, limitReset } = allowance(response, budget)
  if (exhausted || (retryAt && retryAt.getTime() > Date.now())) limit(retryAt)
  if (status !== 200) {
    if (
      status === 403 &&
      object(envelope) &&
      (secondaryLimit(envelope) ||
        (Array.isArray(envelope.errors) && envelope.errors.some(secondaryLimit)))
    )
      return failAll(failure(429, retryAt))
    const throttled = status === 429 || (status === 403 && (exhausted || retryAt))
    return failAll(throttled ? failure(429, retryAt ?? limitReset) : failure(status))
  }
  if (!object(envelope)) return failAll(invalid())
  const { errors = [] } = envelope
  if (!Array.isArray(errors)) return failAll(invalid())
  const aliases = new Set(targets.map((_, i) => `t${i}`))
  const failures = new Map<string, SyncError>()
  let unscoped: SyncError | undefined
  for (const error of errors) {
    if (!object(error)) {
      unscoped ??= invalid()
      continue
    }
    const code = error.type ?? (object(error.extensions) ? error.extensions.code : undefined)
    // GitHub can report a secondary limit only in the GraphQL error message.
    const reason = secondaryLimit(error)
      ? failure(429, retryAt)
      : failure(code, retryAt ?? limitReset)
    if (reason.code === 'rate_limited') limit(reason.retryAt)
    const path = Array.isArray(error.path) ? error.path : []
    const alias = path[0]
    if (alias === 'rateLimit') continue
    // A pathless error cannot establish which observations are still trustworthy.
    if (typeof alias !== 'string' || !aliases.has(alias)) unscoped ??= reason
    else {
      if (reason.code === 'forbidden' || reason.code === 'not_found') {
        if (path.length === 1) reason.scope = 'repository'
        else if (path.length === 2 && path[1] === 'target') reason.scope = 'target'
      }
      // A sibling field error or a cooldown cannot narrow a repository denial.
      const previous = failures.get(alias)
      if (!previous?.scope || reason.scope === 'repository') failures.set(alias, reason)
    }
  }
  const checkedAt = new Date()
  return targets.map((ref, i) => {
    const alias = `t${i}`
    const scoped = failures.get(alias)
    // A pathless error invalidates all successes. It cannot undo a separate
    // refusal already attributed to this repository or item.
    const error = scoped?.scope ? scoped : (unscoped ?? scoped)
    if (error) return { ref, ok: false, error }
    const repo = object(data) ? data[alias] : undefined
    return observation(ref, repo, checkedAt)
  })
}
