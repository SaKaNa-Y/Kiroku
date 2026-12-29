import { isWorkThrottled } from '@kiroku/github-sync'
import { GitHubFailure } from './github-session'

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
  let denied = false
  for (const entry of errors) {
    const { path, type, extensions } = fields(entry)
    const code = String(type ?? fields(extensions).code)
    if (!['FORBIDDEN', 'NOT_FOUND', 'INSUFFICIENT_SCOPES'].includes(code)) continue
    if (!Array.isArray(path) || !path.length) {
      if (code !== 'NOT_FOUND') denied = true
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
  if (!errors.length && repository.pullRequest === null)
    throw new AccessDenied({ repo, number: target.number })
}
