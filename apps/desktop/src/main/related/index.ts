import type { WorkScope } from '../../shared/bridge'
import { workSourceDigest } from '@kiroku/github-sync'
import { omitDenied, within } from '../../shared/related'
import * as z from 'zod/mini'
import type { RelatedInput, RelatedOutput, RelatedLink, RelatedGroup } from '../../shared/related'
import { GitHubFailure, type GitHubSession } from '../github-session'
import { AccessDenied, withAccess } from '../work-access'
import { references, keyFor } from './references'
import { current, lookup, parent } from './response'

type Target = RelatedInput['request']
const id = z.string().check(z.regex(/^[\w+/=-]{1,256}$/))
const repo = z.string().check(z.maxLength(256), z.regex(/^[\w-]+\/(?!\.{1,2}$)[\w.-]+$/))
const number = z.int().check(z.positive(), z.maximum(2147483647))
const named = z.object({ nameWithOwner: repo })
const common = { id, title: z.string().check(z.maxLength(2048)), number, repository: named }
const pull = z.object({
  __typename: z.literal('PullRequest'),
  ...common,
  pullState: z.enum(['OPEN', 'CLOSED', 'MERGED']),
})
const item = z.discriminatedUnion('__typename', [
  pull,
  z.object({ __typename: z.literal('Issue'), ...common, issueState: z.enum(['OPEN', 'CLOSED']) }),
])
const next = z.object({ hasNextPage: z.boolean() })
const prev = z.object({ hasPreviousPage: z.boolean() })
const connection = z.object({ nodes: z.array(z.unknown()).check(z.maxLength(50)), pageInfo: next })
const commentsPage = z.object({
  nodes: z.array(z.unknown()).check(z.maxLength(10)),
  pageInfo: prev,
})
const comment = z.object({ id, body: z.string() })
const timelinePage = z.object({
  nodes: z.array(z.unknown()).check(z.maxLength(50)),
  pageInfo: prev,
})
const incoming = z.object({ source: item, target: z.object({ id }) })

const commit = z.object({
  oid: z.string().check(z.regex(/^[0-9a-f]{40}$/i)),
  statusCheckRollup: z.nullable(
    z.object({
      state: z.enum(['SUCCESS', 'FAILURE', 'ERROR', 'PENDING', 'EXPECTED']),
    }),
  ),
})
const lastCommit = z.object({ nodes: z.tuple([z.object({ commit })]) })
const stackData = z.object({
  size: number,
  baseRefName: z.string().check(z.minLength(1), z.maxLength(1024)),
  entries: z.object({
    nodes: z
      .array(
        z.object({
          position: number,
          pullRequest: z.extend(pull, {
            headRefOid: z.optional(z.unknown()),
            commits: z.optional(z.unknown()),
          }),
        }),
      )
      .check(z.maxLength(100)),
    pageInfo: next,
  }),
})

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

function stack(raw: unknown, target: Target, errors: (string | number)[][]): RelatedGroup['stack'] {
  const parsed = stackData.safeParse(raw)
  if (!parsed.success) return
  const {
    entries: { nodes, pageInfo },
    baseRefName,
    size,
  } = parsed.data
  if (pageInfo.hasNextPage || size !== nodes.length) return
  // Response paths use the original array indices, not the stack positions.
  const unknown = new Set<number>()
  for (const [, entries, list, index, pr, field] of errors) {
    if (
      entries !== 'entries' ||
      list !== 'nodes' ||
      typeof index !== 'number' ||
      index >= size ||
      pr !== 'pullRequest' ||
      (field !== 'commits' && field !== 'headRefOid')
    )
      return
    unknown.add(index)
  }
  const entries: RelatedLink[] = []
  const ids = new Set<string>(),
    keys = new Set<string>()
  let position = 0
  for (const [index, row] of nodes.entries()) {
    const entry = link(row.pullRequest)
    if (
      entry.repo.toLowerCase() !== target.repo.toLowerCase() ||
      row.position > size ||
      entries[row.position - 1] ||
      ids.has(entry.id) ||
      keys.has(keyFor(entry))
    )
      return
    const head = lastCommit.safeParse(row.pullRequest.commits).data?.nodes[0].commit
    entry.checks =
      !unknown.has(index) && head && head.oid === row.pullRequest.headRefOid
        ? (head.statusCheckRollup?.state ?? 'NONE')
        : 'UNKNOWN'
    entries[row.position - 1] = entry
    ids.add(entry.id)
    keys.add(keyFor(entry))
    if (entry.id === target.id && entry.number === target.number) position = row.position
  }
  if (position) return { position, base: baseRefName, entries }
}

async function load(session: GitHubSession, target: Target): Promise<RelatedOutput> {
  const result = await parent(session, target)
  const { row, failed, stackErrors } = result
  const directField = target.pull ? 'closingIssuesReferences' : 'closedByPullRequestsReferences'
  const direct = connection.safeParse(row[directField]).data
  const verifiedStack = target.pull && row.stack ? stack(row.stack, target, stackErrors) : undefined
  const comments = commentsPage.safeParse(row.comments).data
  const timeline = timelinePage.safeParse(row.timelineItems).data
  const readable =
    comments?.nodes.flatMap((raw, index) => {
      const parsed = comment.safeParse(raw).data
      return parsed && !failed('comments', index) ? [parsed] : []
    }) ?? []
  const body = typeof row.body === 'string' && !failed('body') ? row.body : ''
  const { found, partial } = references(target, body, readable)
  function outgoing(comment?: string) {
    const matches = comment ? readable.filter(({ id }) => id === comment) : []
    const text = comment ? (matches.length === 1 ? matches[0].body : undefined) : body
    return { comment, digest: workSourceDigest(text) }
  }
  const group: RelatedGroup = {
    kind: 'links',
    links: [],
    stack: verifiedStack,
    partial: !!(
      result.partial ||
      !direct ||
      direct.pageInfo.hasNextPage ||
      typeof row.body !== 'string' ||
      !comments ||
      comments.pageInfo.hasPreviousPage ||
      readable.length !== comments.nodes.length ||
      !timeline ||
      timeline.pageInfo.hasPreviousPage ||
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
  for (const [index, raw] of (direct?.nodes ?? []).entries()) {
    const parsed = item.safeParse(raw)
    if (
      failed(directField, index) ||
      !parsed.success ||
      (parsed.data.__typename === 'PullRequest') === target.pull
    ) {
      group.partial = true
      continue
    }
    add(link(parsed.data), { closing: true })
  }
  for (const [index, raw] of (timeline?.nodes ?? []).entries()) {
    const parsed = incoming.safeParse(raw)
    if (failed('timelineItems', index) || !parsed.success || parsed.data.target.id !== target.id) {
      group.partial = true
      continue
    }
    add(link(parsed.data.source), { incoming: true })
  }
  const missing = []
  for (const [key, citation] of found) {
    const prior = seen.get(key)
    if (prior) prior.outgoing = outgoing(citation.comment)
    else missing.push(citation)
  }
  if (missing.length && !result.limited) {
    const { verified, denied } = await lookup(session, target, missing)
    if (verified.length !== missing.length) group.partial = true
    for (const { ref, node } of verified) {
      const parsed = item.safeParse(node)
      if (!parsed.success) {
        group.partial = true
        continue
      }
      const entry = link(parsed.data)
      if (keyFor(ref) !== keyFor(entry) || entry.id === target.id) {
        group.partial = true
        denied.push({ repo: ref.repo, number: ref.number })
        continue
      }
      add(entry, { outgoing: outgoing(ref.comment) })
    }
    // A later repository denial also invalidates its earlier direct links
    // and successful siblings, independent of the order of aliases.
    for (const scope of denied) {
      if (!within(scope, target)) session.denied?.(scope)
      group.links = group.links.filter((entry) => !within(scope, entry))
    }
    const revoked = denied.find((scope) => within(scope, target))
    if (revoked) throw new AccessDenied(revoked)
  }
  current(session)
  return group
}

export async function runRelated(session: GitHubSession, target: Target): Promise<RelatedOutput> {
  try {
    const revoked: WorkScope[] = []
    const data = await withAccess(session, target, (scoped) => load(scoped, target), {
      order: session.readOrder ?? 0,
      observe: (scope) => revoked.push(scope),
    })
    return data.kind === 'links' ? revoked.reduce(omitDenied, data) : data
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
