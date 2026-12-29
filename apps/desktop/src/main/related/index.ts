import * as z from 'zod/mini'
import type { RelatedInput, RelatedOutput, RelatedLink, RelatedGroup } from '../../shared/related'
import { GitHubFailure, type GitHubSession } from '../github-session'
import { AccessDenied, checkAccess, withAccess } from '../work-access'
import { query, mentions } from './query'
import { references, keyFor } from './references'

type Target = RelatedInput['request']
const id = z.string().check(z.regex(/^[\w+/=-]{1,256}$/))
const repo = z.string().check(z.maxLength(256), z.regex(/^[\w-]+\/(?!\.{1,2}$)[\w.-]+$/))
const number = z.int().check(z.positive(), z.maximum(2147483647))
const viewer = z.object({ databaseId: number })
const named = z.object({ nameWithOwner: repo })
const common = { id, title: z.string().check(z.maxLength(2048)), number, repository: named }
const item = z.discriminatedUnion('__typename', [
  z.object({
    __typename: z.literal('PullRequest'),
    ...common,
    pullState: z.enum(['OPEN', 'CLOSED', 'MERGED']),
  }),
  z.object({ __typename: z.literal('Issue'), ...common, issueState: z.enum(['OPEN', 'CLOSED']) }),
])
const next = z.object({ hasNextPage: z.boolean() })
const prev = z.object({ hasPreviousPage: z.boolean() })
const connection = z.object({ nodes: z.array(z.unknown()).check(z.maxLength(50)), pageInfo: next })
const stackData = z.object({
  size: number,
  baseRefName: z.string().check(z.minLength(1), z.maxLength(1024)),
  entries: z.object({
    nodes: z.array(z.object({ position: number, pullRequest: item })).check(z.maxLength(100)),
    pageInfo: next,
  }),
})
const details = z.object({
  id,
  number,
  body: z.string(),
  comments: z.object({
    nodes: z.array(z.nullable(z.object({ id, body: z.string() }))).check(z.maxLength(10)),
    pageInfo: prev,
  }),
  timelineItems: z.object({ nodes: z.array(z.unknown()).check(z.maxLength(50)), pageInfo: prev }),
  stack: z.optional(z.nullable(z.unknown())),
  closingIssuesReferences: z.optional(z.nullable(connection)),
  closedByPullRequestsReferences: z.optional(z.nullable(connection)),
})
const envelope = z.object({
  data: z.object({
    viewer,
    repository: z.extend(named, {
      issue: z.optional(z.nullable(details)),
      pullRequest: z.optional(z.nullable(details)),
    }),
  }),
})
const incoming = z.object({ source: item, target: z.object({ id }) })
const record = z.record(z.string(), z.unknown())

function link(node: z.infer<typeof item>): RelatedLink {
  const pull = node.__typename === 'PullRequest'
  return {
    id: node.id,
    number: node.number,
    title: node.title,
    repo: node.repository.nameWithOwner,
    pull,
    state: pull ? node.pullState : node.issueState,
  }
}

function stack(raw: unknown, target: Target): RelatedGroup['stack'] {
  const parsed = stackData.safeParse(raw)
  if (!parsed.success) return
  const {
    entries: { nodes, pageInfo },
    baseRefName,
    size,
  } = parsed.data
  if (pageInfo.hasNextPage || size !== nodes.length) return
  const entries: RelatedLink[] = []
  const ids = new Set<string>(),
    keys = new Set<string>()
  let position = 0
  for (const [index, row] of nodes.sort((a, b) => a.position - b.position).entries()) {
    const entry = link(row.pullRequest)
    if (
      !entry.pull ||
      entry.repo.toLowerCase() !== target.repo.toLowerCase() ||
      row.position !== index + 1 ||
      ids.has(entry.id) ||
      keys.has(keyFor(entry))
    )
      return
    entries.push(entry)
    ids.add(entry.id)
    keys.add(keyFor(entry))
    if (entry.id === target.id && entry.number === target.number) position = row.position
  }
  if (position) return { position, base: baseRefName, entries }
}

function checked(session: GitHubSession, target: Target, raw: unknown) {
  if (!session.current() || session.signal.aborted) throw new GitHubFailure(401)
  const result = record.parse(raw)
  checkAccess(result, target, session.account.id)
  if (viewer.parse(record.parse(result.data).viewer).databaseId !== session.account.id)
    throw new AccessDenied({ repo: target.repo })
  return result
}

async function load(session: GitHubSession, target: Target): Promise<RelatedOutput> {
  const [owner, name] = target.repo.split('/')
  const result = checked(
    session,
    target,
    await session.graphql(query(target.pull), { owner, name, number: target.number }),
  )
  const { repository } = envelope.parse(result).data
  const row = target.pull ? repository.pullRequest : repository.issue
  const errors = Array.isArray(result.errors) && result.errors.length > 0
  if (row === null && !errors) throw new AccessDenied({ repo: target.repo, number: target.number })
  if (
    !row ||
    repository.nameWithOwner.toLowerCase() !== target.repo.toLowerCase() ||
    row.id !== target.id ||
    row.number !== target.number
  )
    throw new GitHubFailure(0)
  const direct = target.pull ? row.closingIssuesReferences : row.closedByPullRequestsReferences
  const verifiedStack = target.pull && row.stack ? stack(row.stack, target) : undefined
  const comments = row.comments.nodes.filter((c) => c !== null)
  const { found, partial } = references(target, row.body, comments)
  const group: RelatedGroup = {
    kind: 'links',
    links: [],
    stack: verifiedStack,
    partial: !!(
      errors ||
      !direct ||
      direct.pageInfo.hasNextPage ||
      row.comments.pageInfo.hasPreviousPage ||
      comments.length !== row.comments.nodes.length ||
      row.timelineItems.pageInfo.hasPreviousPage ||
      partial ||
      (row.stack && !verifiedStack)
    ),
  }
  // Stack entries and closing references take precedence over mentions.
  const seen = new Map<string, RelatedLink>()
  for (const node of verifiedStack?.entries ?? []) seen.set(keyFor(node), node)
  function add(entry: RelatedLink, reason: Partial<RelatedLink>) {
    const key = keyFor(entry)
    const prior = seen.get(key)
    if (key === keyFor(target) || entry.id === target.id) return
    if (prior) {
      if (prior.id === entry.id && prior.pull === entry.pull) Object.assign(prior, reason)
      else group.partial = true
      return
    }
    Object.assign(entry, reason)
    seen.set(key, entry)
    group.links.push(entry)
  }
  for (const raw of direct?.nodes ?? []) {
    const parsed = item.safeParse(raw)
    if (!parsed.success || (parsed.data.__typename === 'PullRequest') === target.pull) {
      group.partial = true
      continue
    }
    add(link(parsed.data), { closing: true })
  }
  for (const raw of row.timelineItems.nodes) {
    const parsed = incoming.safeParse(raw)
    if (!parsed.success || parsed.data.target.id !== target.id) {
      group.partial = true
      continue
    }
    add(link(parsed.data.source), { incoming: true })
  }
  const missing = []
  for (const [key, citation] of found) {
    const prior = seen.get(key)
    if (prior) prior.outgoing = { comment: citation.comment }
    else missing.push(citation)
  }
  if (missing.length) {
    const request = mentions(missing)
    const response = checked(session, target, await session.graphql(request.query, request.vars))
    if (Array.isArray(response.errors) && response.errors.length) group.partial = true
    const data = record.parse(response.data)
    const destination = z.object({ issueOrPullRequest: item })
    for (const [i, ref] of missing.entries()) {
      const result = destination.safeParse(data['r' + i])
      const entry = result.success ? link(result.data.issueOrPullRequest) : null
      if (entry && keyFor(ref) === keyFor(entry)) add(entry, { outgoing: { comment: ref.comment } })
      else group.partial = true
    }
  }
  return group
}

export async function runRelated(session: GitHubSession, target: Target): Promise<RelatedOutput> {
  try {
    return await withAccess(session, target, (scoped) => load(scoped, target))
  } catch (error) {
    if (error instanceof AccessDenied) {
      if (session.current()) session.denied?.(error.scope)
      return { kind: 'error', reason: 'inaccessible' }
    }
    return {
      kind: 'error',
      reason: error instanceof GitHubFailure && error.status === 429 ? 'limited' : 'unavailable',
    }
  }
}
