import * as z from 'zod/mini'
import type { WorkScope } from '../../shared/bridge'
import type { RelatedInput } from '../../shared/related'
import { GitHubFailure, type GitHubSession } from '../github-session'
import { AccessDenied, checkAccess } from '../work-access'
import { query, mentions } from './query'
import type { Citation } from './references'

type Target = RelatedInput['request']
type Path = (number | string)[]
const record = z.record(z.string(), z.unknown())
const path = z.array(z.union([z.string(), z.int().check(z.nonnegative())]))

// A path is relative to the response, so an alias names its requested
// repository, even if the payload contains a different or missing node.
function problems(errors: unknown) {
  if (errors === undefined) return []
  return (Array.isArray(errors) ? errors : [null]).map((raw) => {
    const error = record.safeParse(raw).data
    const code = error?.type ?? record.safeParse(error?.extensions).data?.code
    const denied = ['FORBIDDEN', 'NOT_FOUND', 'INSUFFICIENT_SCOPES', 'UNAUTHORIZED'].includes(
      String(code),
    )
    return { path: path.safeParse(error?.path).data ?? [], denied }
  })
}

export function current(session: GitHubSession) {
  if (!session.current() || session.lifetime.aborted || session.signal.aborted)
    throw new GitHubFailure(0)
}

export async function parent(session: GitHubSession, target: Target) {
  current(session)
  const [owner, name] = target.repo.split('/')
  let raw
  try {
    raw = await session.graphql(query(target.pull), { owner, name, number: target.number })
  } catch (error) {
    current(session)
    if (error instanceof GitHubFailure && (error.status === 403 || error.status === 404))
      throw new AccessDenied({ repo: target.repo, number: target.number })
    throw error
  }
  current(session)
  const result = record.parse(raw)
  const data = record.safeParse(result.data).data
  const repository = record.safeParse(data?.repository).data
  const key = target.pull ? 'pullRequest' : 'issue'
  const errors = problems(result.errors)
  // The transport has started its cooldown. A field-specific limit still
  // leaves independently confirmed siblings available in this response.
  let limited = false
  try {
    checkAccess(result, target, session.account.id)
  } catch (error) {
    if (
      !(error instanceof GitHubFailure) ||
      error.status !== 429 ||
      !errors.length ||
      errors.some(({ path }) => path[0] !== 'repository' || path[1] !== key || path.length < 3)
    )
      throw error
    limited = true
  }
  if (!repository || record.parse(data?.viewer).databaseId !== session.account.id)
    throw new GitHubFailure(0)
  const row = record.parse(repository[key])
  if (
    typeof repository.nameWithOwner !== 'string' ||
    typeof row.id !== 'string' ||
    typeof row.number !== 'number'
  )
    throw new GitHubFailure(0)
  if (repository.nameWithOwner.toLowerCase() !== target.repo.toLowerCase())
    throw new AccessDenied({ repo: target.repo })
  if (row.number !== target.number || row.id !== target.id)
    throw new AccessDenied({ repo: target.repo, number: target.number })

  const fields = new Set([
    'body',
    'comments',
    'timelineItems',
    ...(target.pull ? ['stack', 'closingIssuesReferences'] : ['closedByPullRequestsReferences']),
  ])
  const paths: Path[] = []
  for (const {
    path: [root, item, field, ...rest],
  } of errors) {
    if (root !== 'repository' || item !== key || typeof field !== 'string' || !fields.has(field))
      throw new GitHubFailure(0)
    paths.push([field, ...rest])
  }
  function failed(field: string, index?: number) {
    return paths.some(
      ([name, nodes, at]) =>
        name === field &&
        (index === undefined || nodes !== 'nodes' || typeof at !== 'number' || at === index),
    )
  }
  return {
    row,
    failed,
    stackErrors: paths.filter((p) => p[0] === 'stack'),
    limited,
    partial: !!errors.length,
  }
}

export async function lookup(session: GitHubSession, target: Target, refs: Citation[]) {
  current(session)
  const request = mentions(refs)
  let raw
  try {
    raw = await session.graphql(request.query, request.vars)
  } catch (error) {
    current(session)
    if (error instanceof GitHubFailure && error.status === 401) throw error
    // An HTTP failure for the whole batch cannot identify a particular alias.
    return { verified: [], denied: [] }
  }
  current(session)
  const result = record.safeParse(raw).data
  const data = record.safeParse(result?.data).data
  const viewer = record.safeParse(data?.viewer).data?.databaseId
  if (viewer != null && viewer !== session.account.id) throw new AccessDenied({ repo: target.repo })

  const errors = problems(result?.errors)
  const aliases = new Set(refs.map((_, i) => 'r' + i))
  const trusted =
    viewer === session.account.id &&
    errors.every(({ path: [alias] }) => typeof alias === 'string' && aliases.has(alias))
  const denied: WorkScope[] = []
  const verified: { ref: Citation; node: unknown }[] = []
  for (const [index, ref] of refs.entries()) {
    const alias = 'r' + index
    const affected = errors.filter((e) => e.path[0] === alias)
    const repository = data?.[alias]
    const node = record.safeParse(repository).data?.issueOrPullRequest
    // Null is evidence of lost access only when no execution error could
    // explain it. Explicit denials survive simultaneous rate limits.
    const clean = trusted && !affected.length
    if (affected.some((e) => e.denied && e.path.length === 1) || (clean && repository === null))
      denied.push({ repo: ref.repo })
    else if (
      affected.some((e) => e.denied && e.path.length === 2 && e.path[1] === 'issueOrPullRequest') ||
      (clean && node === null)
    )
      denied.push({ repo: ref.repo, number: ref.number })
    else if (clean && node !== undefined) verified.push({ ref, node })
  }
  return { verified, denied }
}
