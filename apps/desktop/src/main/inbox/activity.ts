import { createHash } from 'node:crypto'
import * as z from 'zod/mini'
import { sender, type InboxThread, type Signals } from '../../shared/inbox'

export function fingerprint(value: unknown) {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex')
}

const id = z.string().check(z.regex(/^[a-zA-Z0-9_+=/-]{1,256}$/))
const oid = z.string().check(z.regex(/^[a-f0-9]{40}$/))
const timestamp = z.iso.datetime({ offset: true })
const actor = z.object({ id, login: z.string(), __typename: z.enum(['User', 'Bot']) })
export const comment = z.object({
  id,
  databaseId: z.union([z.int().check(z.positive()), z.string().check(z.regex(/^[1-9]\d{0,29}$/))]),
  author: actor,
  editor: z.nullable(actor),
  createdAt: timestamp,
  updatedAt: timestamp,
  lastEditedAt: z.nullable(timestamp),
  isMinimized: z.boolean(),
})
const page = <T extends z.ZodMiniType>(node: T) =>
  z
    .object({
      totalCount: z.int(),
      nodes: z.array(node),
      pageInfo: z.object({ hasNextPage: z.literal(false) }),
    })
    .check(z.refine(({ totalCount, nodes }) => totalCount === nodes.length))

export const actorFields = 'login __typename ... on Node { id }'
export const commentFields = `id databaseId:fullDatabaseId createdAt updatedAt lastEditedAt isMinimized
  author { ${actorFields} } editor { ${actorFields} }`
// No discussion text. A truncated connection cannot establish silence, even
// when the last visible event happens to be a commit.
export const activityFields = `
  id createdAt lastEditedAt state isDraft baseRefOid baseRefName headRefOid headRefName reviewDecision
  commits(first:100) { totalCount pageInfo { hasNextPage } nodes {
    commit { oid parents(first:1) {totalCount nodes {oid}} }
  }}
  comments(first:100) { totalCount pageInfo {hasNextPage} nodes { ${commentFields} } }
  submitted:reviews(first:100) { totalCount pageInfo {hasNextPage} nodes { id state updatedAt } }
  reviewThreads(first:50) { totalCount pageInfo {hasNextPage} nodes {
    id isResolved comments(first:50) { totalCount pageInfo {hasNextPage} nodes { id updatedAt state } }
  }}
  timelineItems(first:100) { totalCount pageInfo {hasNextPage} nodes { __typename ... on Node { id } }}
`

const review = z.object({ id, state: z.string(), updatedAt: timestamp })
export const activity = z
  .object({
    id,
    author: actor,
    createdAt: timestamp,
    updatedAt: timestamp,
    lastEditedAt: z.nullable(timestamp),
    state: z.string(),
    isDraft: z.boolean(),
    baseRefOid: oid,
    baseRefName: z.string(),
    headRefName: z.string(),
    headRefOid: oid,
    reviewDecision: z.nullable(z.string()),
    reviewRequests: page(z.object({ id })),
    assignees: page(z.object({ id })),
    commits: page(
      z.object({
        commit: z.object({
          oid,
          parents: z.object({ totalCount: z.int(), nodes: z.array(z.object({ oid })) }),
        }),
      }),
    ),
    submitted: page(review),
    comments: page(comment),
    reviewThreads: page(z.object({ id, isResolved: z.boolean(), comments: page(review) })),
    timelineItems: page(z.object({ __typename: z.string(), id })),
  })
  .check(z.refine((data) => data.commits.nodes.at(-1)?.commit.oid === data.headRefOid))
export type Activity = z.infer<typeof activity>
export type Comment = z.infer<typeof comment>

const digest = z.string().check(z.regex(/^[a-f0-9]{64}$/))
export const readPoint = z.strictObject({
  id: z.string().check(z.regex(/^[1-9]\d{0,29}$/)),
  time: z.int().check(z.positive()),
  head: oid,
  commits: digest,
  state: digest,
  comments: z.array(z.strictObject({ id: digest, revision: digest })).check(z.maxLength(100)),
})
export type ReadPoint = z.infer<typeof readPoint>
const observed = new WeakMap<Signals, ReadPoint>()

// The renderer only needs the decision. Keep digest comparisons in main.
// Only a confirmed read or Done can promote an observation to a baseline.
export function confirmedPoint(item: InboxThread, localWrite = false) {
  if (!item.signals || item.unknown || (item.unread && !item.done)) return
  const point = observed.get(item.signals)
  if (!point) return
  if (localWrite) return { ...point, time: Math.max(point.time, Date.now()) }
  if (!item.lastReadAt || item.unread) return
  const time = Date.parse(item.lastReadAt)
  if (time < point.time || time > Date.now()) return
  return { ...point, time }
}

export function identity(
  repo: string,
  repositoryId: string,
  person: z.infer<typeof actor>,
  role: 'updater' | 'reporter',
) {
  return sender.parse({
    repo,
    repositoryId,
    actorId: person.id,
    type: person.__typename,
    login: person.login,
    role,
  })
}

export function interval(
  item: InboxThread,
  repositoryId: string,
  data: Activity,
  signals: Signals,
  before?: ReadPoint,
) {
  const { commits, comments, headRefOid, timelineItems, updatedAt, ...state } = data
  const history = commits.nodes.map(({ commit }) => commit.oid)
  const current: ReadPoint = {
    id: item.id,
    time: Date.parse(item.updatedAt),
    head: headRefOid,
    commits: fingerprint(history),
    state: fingerprint([
      repositoryId,
      item.target,
      state,
      timelineItems.nodes.filter(
        ({ __typename }) => !['IssueComment', 'PullRequestCommit'].includes(__typename),
      ),
    ]),
    comments: comments.nodes.map((node) => ({
      id: fingerprint(node.id),
      revision: fingerprint(node),
    })),
  }
  signals.evidenceId = fingerprint([current, updatedAt])
  if (
    Date.parse(updatedAt) > current.time ||
    item.otherComment ||
    comments.nodes.some((node) => Date.parse(node.updatedAt) > current.time)
  )
    return { caution: 'activityUnknown' } as const
  observed.set(signals, current)
  if (
    !before ||
    before.id !== item.id ||
    before.time >= current.time ||
    (item.lastReadAt && Date.parse(item.lastReadAt) > before.time)
  )
    return { caution: 'missingRead' } as const
  if (
    before.state !== current.state ||
    before.comments.some((old) => !current.comments.some((node) => node.id === old.id))
  )
    return { caution: 'mixed' } as const
  const changed = comments.nodes.filter(
    (_, i) => !before.comments.some((old) => current.comments[i].revision === old.revision),
  )
  const position = history.indexOf(before.head)
  if (position < 0 || fingerprint(history.slice(0, position + 1)) !== before.commits)
    return { caution: 'mixed' } as const
  if (headRefOid === before.head) {
    if (
      changed.length === 1 &&
      Date.parse(changed[0].updatedAt) > before.time &&
      (!item.commentUrl ||
        item.commentUrl ===
          `https://api.github.com/repos/${item.repo}/issues/comments/${changed[0].databaseId}`)
    )
      return { report: changed[0] }
    return { caution: 'mixed' } as const
  }
  if (
    changed.length ||
    commits.nodes
      .slice(position + 1)
      .some(
        ({ commit }, i) =>
          commit.parents.totalCount !== 1 || commit.parents.nodes[0]?.oid !== history[position + i],
      )
  )
    return { caution: 'mixed' } as const
  if (
    item.commentUrl &&
    !comments.nodes.some(
      (node) =>
        item.commentUrl ===
        `https://api.github.com/repos/${item.repo}/issues/comments/${node.databaseId}`,
    )
  )
    return { caution: 'activityUnknown' } as const
  return { push: true } as const
}
