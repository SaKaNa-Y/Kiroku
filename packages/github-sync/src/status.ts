import { statusProvider } from '#src/gh'
import type { BaseOptions, ForgeResponse } from 'forges'
import type { RequestProvider, SyncError, TargetRef, TargetResult } from '#src/index'

type Outcome = TargetResult & { ref: TargetRef }

function targetUrl({ instance, repo, kind, number }: TargetRef) {
  return `https://${instance}/${repo.owner}/${repo.name}/${kind === 'issue' ? 'issues' : 'pull'}/${number}`
}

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
      target: ${pull ? 'pullRequest' : 'issue'}(number: $number${i}) {
        __typename number url title state updatedAt closedAt ${pull ? 'isDraft mergedAt' : ''}
      }
    }`
  })
  const query = `query Status(${parameters.join(', ')}) {
    ${fields.join('\n')}
    rateLimit { cost remaining resetAt }
  }`
  return { query, variables }
}

function object(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function timestamp(value: unknown) {
  if (typeof value !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?Z$/.test(value))
    return undefined
  const date = new Date(value)
  if (Number.isFinite(date.getTime()) && date.toISOString().slice(0, 19) === value.slice(0, 19))
    return date
}

function invalid(): SyncError {
  return { code: 'provider_error', message: 'Invalid GitHub status response.' }
}

function failure(type: unknown, retryAt?: Date): SyncError {
  switch (type) {
    case 401:
    case 'UNAUTHORIZED':
      return { code: 'unauthorized', message: 'GitHub authentication failed.' }
    case 403:
    case 'FORBIDDEN':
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

function observation(ref: TargetRef, node: unknown, checkedAt: Date): Outcome {
  const failed = { ref, ok: false, error: invalid() } as const
  if (node === null) return { ref, ok: false, error: failure('NOT_FOUND') }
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
  const common = { url: node.url, title: node.title, checkedAt, updatedAt, closedAt }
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
  return {
    ok: true,
    ref: { ...ref, kind: 'pull_request' },
    data: { ...common, state: state ?? 'merged', isDraft: node.isDraft, mergedAt },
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

// A JSON provider can return an HTTP failure instead of throwing a forges error.
function httpFailure({ status, headers, rateLimit }: ForgeResponse<unknown>) {
  if (status !== 403 && status !== 429) return failure(status)
  const after = headers.get('retry-after')
  const retry =
    after && /^\d+$/.test(after)
      ? Date.now() + Number(after) * 1000
      : after?.endsWith('GMT')
        ? Date.parse(after)
        : NaN
  const exhausted =
    (rateLimit?.remaining ?? headers.get('x-ratelimit-remaining'))?.toString() === '0'
  const retryAt = new Date(retry)
  if (Number.isFinite(retryAt.getTime())) return failure(429, retryAt)
  if (status === 403 && !exhausted) return failure(403)
  const reset = headers.get('x-ratelimit-reset')
  const date = new Date(reset && /^\d+$/.test(reset) ? Number(reset) * 1000 : NaN)
  return failure(429, rateLimit?.resetAt ?? (Number.isFinite(date.getTime()) ? date : undefined))
}

export async function readStatus(
  provider: RequestProvider,
  targets: readonly TargetRef[],
  options: BaseOptions,
): Promise<readonly Outcome[]> {
  const response = await statusProvider(provider).request('POST', endpoint(provider), {
    signal: options.signal,
    mutates: false,
    body: statusQuery(targets),
  })
  const failAll = (error: SyncError): Outcome[] => targets.map((ref) => ({ ref, ok: false, error }))
  const { status, data: envelope, rateLimit } = response
  if (status !== 200) return failAll(httpFailure(response))
  if (!object(envelope)) return failAll(invalid())
  const { data, errors = [] } = envelope
  if (!Array.isArray(errors)) return failAll(invalid())
  const budget = object(data) && object(data.rateLimit) ? data.rateLimit : undefined
  const retryAt = timestamp(budget?.resetAt) ?? rateLimit?.resetAt
  const aliases = new Set(targets.map((_, i) => `t${i}`))
  const failures = new Map<string, SyncError>()
  for (const error of errors) {
    if (!object(error)) return failAll(invalid())
    const code = error.type ?? (object(error.extensions) ? error.extensions.code : undefined)
    const reason = failure(code, retryAt)
    const alias = Array.isArray(error.path) ? error.path[0] : undefined
    if (alias === 'rateLimit') continue
    // A pathless error cannot establish which observations are still trustworthy.
    if (typeof alias !== 'string' || !aliases.has(alias)) return failAll(reason)
    failures.set(alias, reason)
  }
  const checkedAt = new Date()
  return targets.map((ref, i) => {
    const alias = `t${i}`
    const error = failures.get(alias)
    if (error) return { ref, ok: false, error }
    const repo = object(data) ? data[alias] : undefined
    return observation(
      ref,
      object(repo) ? repo.target : repo === null ? null : undefined,
      checkedAt,
    )
  })
}
