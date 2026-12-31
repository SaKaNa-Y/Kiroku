import type { WorkScope } from '../shared/bridge'
import { isWorkThrottled } from '@kiroku/github-sync'
import { GitHubFailure, type GitHubSession } from './github-session'

function fields(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {}
}

export class AccessDenied extends GitHubFailure {
  constructor(readonly scope: { repo: string; number?: number }) {
    super(403)
  }
}

// A denial on a nested blob or status belongs to that object. Do not treat it
// as revocation of other data that GitHub still allows the user to read.
export function checkAccess(
  result: Record<string, unknown>,
  target: { repo: string; number: number },
  viewerId: number,
) {
  const errors = Array.isArray(result.errors) ? result.errors : []
  const data = fields(result.data)
  const repository = fields(data.repository)
  const repo = target.repo.toLowerCase()
  const missing =
    repository.pullRequest === null ||
    repository.issue === null ||
    repository.issueOrPullRequest === null
  let denied = false
  for (const entry of errors) {
    const { path, type, extensions } = fields(entry)
    const code = String(type ?? fields(extensions).code)
    if (!['FORBIDDEN', 'NOT_FOUND', 'INSUFFICIENT_SCOPES', 'UNAUTHORIZED'].includes(code)) continue
    if (!Array.isArray(path) || !path.length) {
      // A request rejected before execution has no data. Without a visible
      // repository we cannot narrow the denial to a single item.
      if (data.repository == null) throw new AccessDenied({ repo })
      if (code !== 'NOT_FOUND' || missing) denied = true
      continue
    }
    if (path[0] !== 'repository') continue
    if (path.length === 1) throw new AccessDenied({ repo })
    if (
      path.length === 2 &&
      (path[1] === 'pullRequest' || path[1] === 'issueOrPullRequest' || path[1] === 'issue')
    )
      denied = true
  }
  // Cooldown is already recorded by the transport. A mixed response can
  // independently revoke access to the PR or its entire repository.
  const viewer = fields(data.viewer).databaseId
  if (viewer != null && viewer !== viewerId) throw new AccessDenied({ repo })
  if (denied) throw new AccessDenied({ repo, number: target.number })
  if (isWorkThrottled(result)) throw new GitHubFailure(429)
  if (!errors.length && data.repository === null) throw new AccessDenied({ repo })
  if (!errors.length && missing) throw new AccessDenied({ repo, number: target.number })
}

type Target = { repo: string; number: number }
type Read = { order: number; observe?: (scope: WorkScope) => void }
type Operation = { target: Target; revoked: boolean; read?: Read }
const operations = new WeakMap<AbortSignal, Set<Operation>>()

export function revokeWork(lifetime: AbortSignal, scope: WorkScope, order?: number) {
  for (const operation of operations.get(lifetime) ?? []) {
    // Only newer read-only requests can confirm access again. Pending
    // writes and operations without a known order always stop on a denial.
    if (operation.read && order !== undefined && operation.read.order > order) continue
    operation.read?.observe?.(scope)
    const { repo, number } = operation.target
    if (
      repo.toLowerCase() === scope.repo.toLowerCase() &&
      (scope.number === undefined || scope.number === number)
    )
      operation.revoked = true
  }
}

// Keep an operation visible to other readers until it settles. The transport
// repeats this guard after credential lookup, immediately before fetch.
export async function withAccess<T>(
  session: GitHubSession,
  target: Target,
  run: (scoped: GitHubSession) => Promise<T>,
  read?: Read,
) {
  const active = operations.get(session.lifetime) ?? new Set<Operation>()
  operations.set(session.lifetime, active)
  const op = { target, revoked: false, read }
  active.add(op)
  const current = () => !op.revoked && session.current()
  try {
    return await run({
      ...session,
      current,
      write: (method, path, body, permitted) =>
        session.write(method, path, body, () => current() && permitted?.() !== false),
    })
  } finally {
    active.delete(op)
  }
}
