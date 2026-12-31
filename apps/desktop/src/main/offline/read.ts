import * as z from 'zod/mini'
import { isWorkThrottled } from '@kiroku/github-sync'
import {
  copyLimit,
  destination,
  submittedStates,
  type OfflineConversation,
  type OfflineTarget,
  type PublishedComment,
  type SavedHeader,
} from '../../shared/offline'
import { GitHubFailure, type GitHubSession } from '../github-session'
import { AccessDenied, checkAccess } from '../work-access'
import { loadFiles } from '../review/files'
import { VisibilityError } from '../review/read'
import { OfflineError } from './storage'

const text = z.string()
const id = text.check(z.regex(/^[\w+/=-]{1,256}$/))
const count = z.int().check(z.nonnegative())
const stamp = z.iso.datetime({ offset: true })
const oid = text.check(z.regex(/^[a-f0-9]{40}$/))
const author = z.nullable(z.object({ login: text }))
const total = z.object({ totalCount: count })
const metadata = z.object({
  id,
  number: count,
  url: text,
  title: text.check(z.maxLength(16384)),
  updatedAt: stamp,
  state: z.enum(['OPEN', 'CLOSED', 'MERGED']),
  author,
  commentCount: total,
})
const revisions = z.object({
  headRefOid: oid,
  baseRefOid: oid,
  changedFiles: count,
  reviewDecision: z.nullable(z.enum(['APPROVED', 'CHANGES_REQUESTED', 'REVIEW_REQUIRED'])),
  reviewCount: total,
  threadCount: total,
})
const message = z.object({ id, author, body: text, createdAt: stamp })
const review = z.object({
  id,
  author,
  body: text,
  submittedAt: stamp,
  state: z.enum(submittedStates),
})
const reply = z.extend(message, { state: z.enum(['PENDING', 'SUBMITTED']) })
const connection = <T extends z.ZodMiniType>(node: T, size: number) =>
  z.object({
    nodes: z.array(node).check(z.maxLength(size)),
    totalCount: count,
    pageInfo: z.object({
      hasNextPage: z.boolean(),
      endCursor: z.nullable(text.check(z.minLength(1), z.maxLength(2048))),
    }),
  })
const comments = connection(message, 50)
const reviews = connection(review, 25)
const replies = connection(reply, 20)
const threads = connection(
  z.object({
    id,
    path: text,
    line: z.nullable(count),
    originalLine: z.nullable(count),
    isResolved: z.boolean(),
    isOutdated: z.boolean(),
    comments: replies,
  }),
  10,
)
const nested = z.object({ id, pullRequest: z.object({ id }), comments: replies })

const pageInfo = 'totalCount pageInfo {hasNextPage endCursor}'
const fields = 'id author {login} body createdAt'
const published = 'states:[' + submittedStates.join(',') + ']'
const summary =
  'id number title url author {login} state updatedAt commentCount:comments(first:1){totalCount}'
const pullSummary =
  'headRefOid baseRefOid changedFiles reviewDecision reviewCount:reviews(first:1,' +
  published +
  '){totalCount} threadCount:reviewThreads(first:1){totalCount}'
function commentFields(after: string) {
  return 'comments(first:50' + after + '){' + pageInfo + ' nodes {' + fields + '}}'
}
function reviewFields(after: string) {
  return (
    'reviews(first:25,' +
    published +
    after +
    '){' +
    pageInfo +
    ' nodes {id author {login} body submittedAt state}}'
  )
}
function replyFields(after: string) {
  return 'comments(first:20' + after + '){' + pageInfo + ' nodes {' + fields + ' state}}'
}
function threadFields(after: string) {
  return (
    'reviewThreads(first:10' +
    after +
    '){' +
    pageInfo +
    ' nodes {id path line originalLine isResolved isOutdated ' +
    replyFields('') +
    '}}'
  )
}
type Part = 'Status' | 'Conversation' | 'Comments' | 'Reviews' | 'Threads' | 'Replies'

// Only the operation and a typed issue/PR distinction select query fields.
// Repository names, IDs and cursors remain GraphQL variables.
function query(pull: boolean, part: Part) {
  const after = ',after:$after'
  const content = {
    Status: '',
    Conversation:
      'body ' + commentFields('') + (pull ? ' ' + reviewFields('') + ' ' + threadFields('') : ''),
    Comments: commentFields(after),
    Reviews: reviewFields(after),
    Threads: threadFields(after),
    Replies: '',
  }[part]
  const next = part === 'Conversation' || part === 'Status' ? '' : ',$after:String!'
  const node =
    part === 'Replies'
      ? 'node(id:$thread){...on PullRequestReviewThread{id pullRequest{id} ' +
        replyFields(after) +
        '}}'
      : ''
  return (
    'query KirokuOffline' +
    part +
    '($owner:String!,$name:String!,$number:Int!' +
    next +
    (node ? ',$thread:ID!' : '') +
    '){viewer {databaseId login} repository(owner:$owner,name:$name){id nameWithOwner ' +
    (pull ? 'pullRequest' : 'issue') +
    '(number:$number){' +
    summary +
    ' ' +
    (pull ? pullSummary : '') +
    ' ' +
    content +
    '}} ' +
    node +
    '}'
  )
}

function object(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {}
}

export class WrongIdentity extends Error {}
export type Observation = { header: SavedHeader; repositoryId: string }

function normalize(session: GitHubSession, target: OfflineTarget, raw: unknown) {
  const result = object(raw)
  const data = object(result.data)
  const viewer = object(data.viewer)
  const repository = object(data.repository)
  const item = repository[target.pull ? 'pullRequest' : 'issue']
  if (
    data.viewer !== undefined &&
    (viewer.databaseId !== session.account.id ||
      typeof viewer.login !== 'string' ||
      viewer.login.toLowerCase() !== session.account.login.toLowerCase())
  )
    throw new WrongIdentity()
  const errors = Array.isArray(result.errors) ? result.errors : []
  let denied: AccessDenied | undefined
  for (const error of errors) {
    if (isWorkThrottled(error)) continue
    const { type, extensions, path } = object(error)
    const code = String(type ?? object(extensions).code)
    if (!['FORBIDDEN', 'NOT_FOUND', 'INSUFFICIENT_SCOPES', 'UNAUTHORIZED'].includes(code)) continue
    if ((Array.isArray(path) && path[0] === 'viewer') || (code === 'UNAUTHORIZED' && !data.viewer))
      throw new WrongIdentity()
    if (
      data.repository === null ||
      (Array.isArray(path) && path[0] === 'repository' && path.length === 1)
    )
      denied = new AccessDenied({ repo: target.repo })
    else denied ??= new AccessDenied({ repo: target.repo, number: target.number })
  }
  if (denied) throw denied
  checkAccess(result, target, session.account.id)
  if (errors.length || (result.errors !== undefined && !Array.isArray(result.errors)))
    throw new OfflineError('incomplete')
  if (data.viewer === undefined && data.repository) throw new WrongIdentity()
  if (data.repository === undefined) throw new OfflineError('incomplete')
  if (
    !data.repository ||
    typeof repository.nameWithOwner !== 'string' ||
    repository.nameWithOwner.toLowerCase() !== target.repo.toLowerCase()
  )
    throw new AccessDenied({ repo: target.repo })
  if (!item) throw new AccessDenied({ repo: target.repo, number: target.number })
  const base = metadata.parse(item)
  if (
    base.id !== target.id ||
    base.number !== target.number ||
    base.url.toLowerCase() !== destination(target).toLowerCase() ||
    (!target.pull && base.state === 'MERGED')
  )
    throw new AccessDenied({ repo: target.repo, number: target.number })
  const header: SavedHeader = {
    ...target,
    title: base.title,
    author: base.author?.login ?? null,
    comments: base.commentCount.totalCount,
    updatedAt: base.updatedAt,
    state: base.state,
  }
  if (target.pull) {
    const pr = revisions.parse(item)
    Object.assign(header, {
      head: pr.headRefOid,
      base: pr.baseRefOid,
      files: pr.changedFiles,
      review: pr.reviewDecision,
      reviews: pr.reviewCount.totalCount,
      threads: pr.threadCount.totalCount,
    })
  }
  return {
    observation: { header, repositoryId: id.parse(repository.id) },
    item: object(item),
    node: data.node,
  }
}

interface Connection<Row> {
  nodes: Row[]
  totalCount: number
  pageInfo: { hasNextPage: boolean; endCursor: string | null }
}

async function collect<T extends { id: string }>(
  initial: Connection<T>,
  expected: number,
  next: (cursor: string) => Promise<Connection<T>>,
) {
  let page = initial
  const rows: T[] = []
  const ids = new Set<string>()
  const cursors = new Set<string>()
  if (expected > 5000) throw new OfflineError('capacity')
  while (true) {
    if (page.totalCount !== expected) throw new OfflineError('changed')
    for (const row of page.nodes) {
      if (ids.has(row.id)) throw new OfflineError('changed')
      ids.add(row.id)
      rows.push(row)
    }
    const { hasNextPage, endCursor } = page.pageInfo
    if (!hasNextPage) {
      if (rows.length !== expected) throw new OfflineError('incomplete')
      return rows
    }
    if (!page.nodes.length || !endCursor || cursors.has(endCursor) || rows.length >= expected)
      throw new OfflineError('incomplete')
    cursors.add(endCursor)
    page = await next(endCursor)
  }
}

function publishedComment(row: z.infer<typeof message>): PublishedComment {
  return { id: row.id, author: row.author?.login ?? null, body: row.body, createdAt: row.createdAt }
}

export async function readWork(
  session: GitHubSession,
  target: OfflineTarget,
  repositoryId?: string,
  save?: { diff: boolean },
): Promise<Observation & { conversation?: OfflineConversation }> {
  const [owner, name] = target.repo.split('/')
  let initial: Observation | undefined
  let fileDenial: AccessDenied | WrongIdentity | undefined
  let requests = 0
  let bytes = 0
  async function read(part: Part, after?: string, thread?: string) {
    if (!session.current()) throw new OfflineError('stale')
    if (++requests > 64) throw new OfflineError('capacity')
    const raw = await session.graphql(query(target.pull, part), {
      owner,
      name,
      number: target.number,
      ...(after ? { after } : {}),
      ...(thread ? { thread } : {}),
    })
    // A response can deny access even if the window just lost focus.
    // The outer operation still rejects failures from a retired credential.
    const data = normalize(session, target, raw)
    if (!session.current()) throw new OfflineError('stale')
    if (repositoryId && data.observation.repositoryId !== repositoryId)
      throw new AccessDenied({ repo: target.repo })
    if (initial && JSON.stringify(data.observation) !== JSON.stringify(initial))
      throw new OfflineError('changed')
    bytes += Buffer.byteLength(JSON.stringify(raw))
    if (bytes > copyLimit) throw new OfflineError('capacity')
    return data
  }
  try {
    if (!save) return (await read('Status')).observation
    if (save.diff && !target.pull) throw new OfflineError('incomplete')
    const first = await read('Conversation')
    initial = first.observation
    const { header } = initial
    const top = await collect(
      comments.parse(first.item.comments),
      header.comments,
      async (cursor) => comments.parse((await read('Comments', cursor)).item.comments),
    )
    const conversation: OfflineConversation = {
      body: text.parse(first.item.body),
      comments: top.map(publishedComment),
      reviews: [],
      threads: [],
    }
    if (target.pull) {
      const submitted = await collect(
        reviews.parse(first.item.reviews),
        header.reviews!,
        async (cursor) => reviews.parse((await read('Reviews', cursor)).item.reviews),
      )
      conversation.reviews = submitted.map(({ id, author, body, state, submittedAt }) => ({
        id,
        author: author?.login ?? null,
        body,
        state,
        createdAt: submittedAt,
      }))
      const discussions = await collect(
        threads.parse(first.item.reviewThreads),
        header.threads!,
        async (cursor) => threads.parse((await read('Threads', cursor)).item.reviewThreads),
      )
      for (const { comments, ...info } of discussions) {
        const messages = await collect(comments, comments.totalCount, async (cursor) => {
          const thread = nested.parse((await read('Replies', cursor, info.id)).node)
          if (thread.id !== info.id || thread.pullRequest.id !== target.id)
            throw new AccessDenied({ repo: target.repo, number: target.number })
          return thread.comments
        })
        const submitted = messages.filter((message) => message.state === 'SUBMITTED')
        if (submitted.length)
          conversation.threads.push({ ...info, comments: submitted.map(publishedComment) })
      }
      if (save.diff) {
        if (header.files! > 3000) throw new OfflineError('capacity')
        const diff = await loadFiles(
          {
            ...session,
            read: async (path) => {
              try {
                return await session.read(path)
              } catch (error) {
                // The review reader may discard a late file response after
                // another target was denied. Retain this refusal for our
                // own credential check before returning it to the library.
                if (error instanceof GitHubFailure) {
                  if (error.status === 401) fileDenial = new WrongIdentity()
                  if (error.status === 403 || error.status === 404)
                    fileDenial = new AccessDenied({ repo: target.repo, number: target.number })
                }
                throw error
              }
            },
          },
          target,
          header.files!,
        )
        if (diff.partial) throw new OfflineError('incomplete')
        conversation.files = diff.files
      }
    }
    // Refuse a mix of revisions or a lost permission, even after the last
    // discussion page or REST patch page has apparently succeeded.
    await read('Status')
    return { ...initial, conversation }
  } catch (error) {
    if (fileDenial) throw fileDenial
    if (error instanceof VisibilityError) throw new AccessDenied(error.scope)
    if (error instanceof GitHubFailure && [401, 403, 404].includes(error.status)) {
      if (error instanceof AccessDenied) throw error
      if (error.status === 401) throw new WrongIdentity()
      throw new AccessDenied({ repo: target.repo, number: target.number })
    }
    if (error instanceof z.core.$ZodError) throw new OfflineError('incomplete')
    if (
      error instanceof GitHubFailure ||
      error instanceof OfflineError ||
      error instanceof WrongIdentity
    )
      throw error
    throw new GitHubFailure(0)
  }
}
