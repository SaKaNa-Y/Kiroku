import * as z from 'zod/mini'
import { AccessDenied, checkAccess } from '../work-access'
import { GitHubFailure, type GitHubSession } from '../github-session'
import type { WorkScope } from '../../shared/bridge'
import type { Discussion, ReviewFailure, ReviewRemote, ReviewTarget } from '../../shared/review'

export class ReviewError extends Error {
  constructor(readonly reason: ReviewFailure) {
    super('Review unavailable.')
  }
}

// A missing comparison or a refused mutation does not revoke read access.
// Only a denied lookup of the PR itself or its repository reaches this path.
export class VisibilityError extends ReviewError {
  completed?: number
  constructor(readonly scope: WorkScope) {
    super('denied')
  }
}

const permission = z.enum(['INSUFFICIENT_SCOPES', 'UNAUTHORIZED', 'FORBIDDEN', 'NOT_FOUND'])

// A GraphQL request error result has errors and no data entry. The presence
// of data (even null) means execution may already have started.
const rejectedRequest = z.strictObject({
  errors: z.array(z.object({ type: permission, message: z.string() })).check(z.minLength(1)),
  extensions: z.optional(z.unknown()),
})

export function requestDenied(raw: unknown) {
  return rejectedRequest.safeParse(raw).success
}

export async function readPullResource(
  session: GitHubSession,
  scope: WorkScope,
  request: () => Promise<unknown>,
) {
  checkSession(session)
  try {
    const raw = await request()
    checkSession(session)
    return raw
  } catch (error) {
    checkSession(session)
    if (error instanceof GitHubFailure && [401, 403, 404].includes(error.status))
      throw new VisibilityError(scope)
    throw error
  }
}

export function checkSession(session: GitHubSession) {
  if (
    session.account.state !== 'connected' ||
    session.signal.aborted ||
    session.lifetime.aborted ||
    !session.current()
  )
    throw new ReviewError('denied')
}

const query =
  'query KirokuReview($owner:String!,$name:String!,$number:Int!,$author:String!,$after:String){' +
  'viewer { databaseId login } repository(owner:$owner,name:$name){ nameWithOwner viewerPermission isArchived ' +
  'pullRequest(number:$number){ id number state locked viewerDidAuthor baseRefName baseRefOid headRefOid changedFiles ' +
  'commits(last:50){ nodes { commit { oid messageHeadline } } } ' +
  'lastReview:reviews(last:1,author:$author,states:[APPROVED,CHANGES_REQUESTED,COMMENTED,DISMISSED]){ nodes { viewerDidAuthor submittedAt commit { oid } } } ' +
  'changes:timelineItems(last:1,itemTypes:[BASE_REF_CHANGED_EVENT,BASE_REF_FORCE_PUSHED_EVENT,HEAD_REF_FORCE_PUSHED_EVENT]){ nodes {' +
  '...on BaseRefChangedEvent {createdAt} ...on BaseRefForcePushedEvent {createdAt} ...on HeadRefForcePushedEvent {createdAt} } } ' +
  'pending:reviews(first:2,author:$author,states:[PENDING]) { totalCount nodes { id state body viewerDidAuthor commit { oid } ' +
  'comments(first:100){ totalCount nodes { id body path line startLine outdated subjectType } } } } ' +
  'reviewThreads(first:20,after:$after){ totalCount pageInfo { hasNextPage endCursor } ' +
  'nodes { id path line startLine originalLine originalStartLine diffSide startDiffSide isResolved isOutdated viewerCanReply viewerCanResolve viewerCanUnresolve ' +
  'comments(first:100){ totalCount nodes { id author { login } state body diffHunk originalCommit { oid } } } } } } } }'

const metadata =
  'query KirokuReviewRevision($owner:String!,$name:String!,$number:Int!){ viewer { databaseId login } repository(owner:$owner,name:$name){ nameWithOwner viewerPermission isArchived pullRequest(number:$number){ id number baseRefName baseRefOid headRefOid } } }'

const id = z.string().check(z.regex(/^[\w+/=-]{1,256}$/))
const oid = z.string().check(z.regex(/^[a-f0-9]{40}$/))
const line = z.nullable(z.int().check(z.positive()))
const count = z.int().check(z.nonnegative())
const text = z.string()
const flag = z.boolean()
const commit = z.nullable(z.object({ oid }))
const author = z.nullable(z.object({ login: text }))
const connection = <T extends z.ZodMiniType>(node: T) =>
  z.object({ totalCount: count, nodes: z.array(node) })
const pending = connection(
  z.object({
    id,
    state: z.literal('PENDING'),
    body: text,
    viewerDidAuthor: flag,
    commit,
    comments: connection(
      z.object({
        id,
        body: text,
        path: text,
        line,
        startLine: line,
        outdated: flag,
        subjectType: z.enum(['LINE', 'FILE']),
      }),
    ),
  }),
)
const thread = z.object({
  id,
  path: text,
  line,
  startLine: line,
  originalLine: line,
  originalStartLine: line,
  diffSide: z.enum(['LEFT', 'RIGHT']),
  startDiffSide: z.nullable(z.enum(['LEFT', 'RIGHT'])),
  isResolved: flag,
  isOutdated: flag,
  viewerCanReply: flag,
  viewerCanResolve: flag,
  viewerCanUnresolve: flag,
  comments: connection(
    z.object({
      id,
      author,
      state: z.enum(['PENDING', 'SUBMITTED']),
      body: text,
      diffHunk: text,
      originalCommit: z.optional(commit),
    }),
  ),
})
const pullSchema = z.object({
  state: z.enum(['OPEN', 'CLOSED', 'MERGED']),
  locked: flag,
  viewerDidAuthor: flag,
  changedFiles: count,
  commits: z.object({
    nodes: z.array(z.object({ commit: z.object({ oid, messageHeadline: text }) })),
  }),
  lastReview: z.object({
    nodes: z.array(z.object({ viewerDidAuthor: flag, submittedAt: z.nullable(text), commit })),
  }),
  changes: z.object({ nodes: z.array(z.object({ createdAt: text })) }),
  pending,
  reviewThreads: z.object({
    totalCount: count,
    nodes: z.array(thread),
    pageInfo: z.object({ hasNextPage: flag, endCursor: z.nullable(text) }),
  }),
})
const response = z.object({
  errors: z.optional(z.array(z.unknown())),
  data: z.object({
    viewer: z.object({ databaseId: z.int(), login: text }),
    repository: z.object({
      nameWithOwner: text,
      isArchived: flag,
      viewerPermission: z.nullable(z.enum(['ADMIN', 'MAINTAIN', 'WRITE', 'TRIAGE', 'READ'])),
      pullRequest: z.looseObject({
        id,
        number: count,
        baseRefName: text,
        baseRefOid: oid,
        headRefOid: oid,
      }),
    }),
  }),
})

async function page(
  session: GitHubSession,
  target: ReviewTarget,
  after: string | null,
  brief = false,
) {
  const [owner, name] = target.repo.split('/')
  // Only field-level errors can confirm access to the rest of the repository.
  const scope = { repo: target.repo.toLowerCase() }
  const raw = await readPullResource(session, scope, () =>
    session.graphql(brief ? metadata : query, {
      owner,
      name,
      number: target.number,
      ...(!brief && { author: session.account.login, after }),
    }),
  )
  if (requestDenied(raw)) throw new VisibilityError(scope)
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    try {
      checkAccess(raw as Record<string, unknown>, target, session.account.id)
    } catch (error) {
      if (error instanceof AccessDenied) throw new VisibilityError(error.scope)
      throw error
    }
  }
  const result = response.parse(raw)
  if (result.errors?.length) throw new ReviewError('unavailable')
  const { repository, viewer } = result.data
  const pr = repository.pullRequest
  if (
    viewer.databaseId !== session.account.id ||
    viewer.login.toLowerCase() !== session.account.login.toLowerCase() ||
    repository.nameWithOwner.toLowerCase() !== target.repo.toLowerCase() ||
    pr.number !== target.number ||
    pr.id !== target.id
  )
    throw new ReviewError('denied')
  return { pr, permission: repository.viewerPermission, archived: repository.isArchived }
}

export async function checkRevision(
  session: GitHubSession,
  target: ReviewTarget,
  remote: ReviewRemote,
) {
  const { pr } = await page(session, target, null, true)
  if (
    pr.baseRefOid !== remote.base ||
    pr.headRefOid !== remote.head ||
    pr.baseRefName !== remote.baseName
  )
    throw new ReviewError('stale')
}

export interface RemoteRead {
  remote: ReviewRemote
  rewritten: boolean
}

function firstPage(
  { pr, permission, archived }: Awaited<ReturnType<typeof page>>,
  data: z.infer<typeof pullSchema>,
): RemoteRead {
  const last = data.lastReview.nodes[0]
  const change = data.changes.nodes[0]
  const draft = data.pending.nodes[0]
  if (draft && !draft.viewerDidAuthor) throw new ReviewError('denied')
  const writable = !archived && permission !== null
  const maintainer = permission === 'ADMIN' || permission === 'MAINTAIN' || permission === 'WRITE'
  const partial =
    data.pending.totalCount !== data.pending.nodes.length ||
    data.pending.totalCount > 1 ||
    !!(draft && draft.comments.totalCount !== draft.comments.nodes.length)
  return {
    rewritten: !!(
      last &&
      change &&
      (!last.submittedAt || !(Date.parse(last.submittedAt) > Date.parse(change.createdAt)))
    ),
    remote: {
      base: pr.baseRefOid,
      baseName: pr.baseRefName,
      head: pr.headRefOid,
      changedFiles: data.changedFiles,
      mine: data.viewerDidAuthor,
      open: data.state === 'OPEN',
      canComment: writable && (!data.locked || maintainer),
      write: writable && !data.locked,
      last: last?.viewerDidAuthor && last.submittedAt ? (last.commit?.oid ?? null) : null,
      commits: data.commits.nodes.map((row) => row.commit),
      pending: draft
        ? {
            id: draft.id,
            body: draft.body,
            head: draft.commit?.oid ?? null,
            comments: draft.comments.nodes,
          }
        : null,
      threads: [],
      partial,
    },
  }
}

export async function readRemote(
  session: GitHubSession,
  target: ReviewTarget,
): Promise<RemoteRead> {
  let cursor: string | null = null
  const seen = new Set<string>()
  let read: RemoteRead | undefined
  const threads: Discussion[] = []
  const pendingThreads = new Map<string, z.infer<typeof thread>>()
  let partialThreads = false
  let count: number | undefined
  for (let i = 0; i < 25; i++) {
    const result = await page(session, target, cursor)
    const data = pullSchema.parse(result.pr)
    const current = firstPage(result, data)
    if (!read) read = current
    else if (JSON.stringify(read) !== JSON.stringify(current)) throw new ReviewError('stale')
    const { nodes, pageInfo, totalCount } = data.reviewThreads
    if (count !== undefined && count !== totalCount) throw new ReviewError('stale')
    count = totalCount
    for (const row of nodes) {
      if (seen.has(row.id)) throw new ReviewError('stale')
      seen.add(row.id)
      const { comments, ...details } = row
      for (const comment of comments.nodes) {
        if (comment.state !== 'PENDING') continue
        if (pendingThreads.has(comment.id)) throw new ReviewError('stale')
        pendingThreads.set(comment.id, row)
      }
      const published = comments.nodes.filter((comment) => comment.state === 'SUBMITTED')
      if (comments.totalCount !== comments.nodes.length || comments.totalCount === 0)
        partialThreads = true
      if (published.length) {
        threads.push({
          ...details,
          originalCommit: published[0].originalCommit?.oid ?? null,
          excerpt: published[0].diffHunk,
          comments: published.map((c) => ({
            id: c.id,
            body: c.body,
            author: c.author?.login ?? '—',
          })),
        })
      }
    }
    if (!pageInfo.hasNextPage || !pageInfo.endCursor || pageInfo.endCursor === cursor || i === 24) {
      read.remote.partial ||= partialThreads || seen.size !== totalCount || pageInfo.hasNextPage
      // GitHub exposes the side on the thread, including threads with no
      // published comments. A path and line alone cannot distinguish a replacement.
      for (const note of read.remote.pending?.comments ?? []) {
        if (note.subjectType === 'FILE') continue
        const owner = pendingThreads.get(note.id)
        if (
          !owner ||
          owner.path !== note.path ||
          owner.line !== note.line ||
          !note.line ||
          owner.startLine !== note.startLine ||
          (note.startLine && !owner.startDiffSide)
        ) {
          read.remote.partial = true
          continue
        }
        note.diffSide = owner.diffSide
        if (note.startLine && owner.startDiffSide) note.startDiffSide = owner.startDiffSide
      }
      read.remote.threads = threads
      return read
    }
    cursor = pageInfo.endCursor
  }
  throw new ReviewError('unavailable')
}
