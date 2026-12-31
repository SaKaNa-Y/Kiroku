import * as z from 'zod/mini'
import {
  sameRevision,
  type ReviewAction,
  type ReviewFile,
  type ReviewLocal,
  type ReviewRemote,
  type ReviewState,
  type ReviewTarget,
  type LineDraft,
} from '../../shared/review'
import { GitHubFailure, type GitHubSession } from '../github-session'
import { checkSession, readRemote, ReviewError, VisibilityError, requestDenied } from './read'
import { validAnchor } from './files'
import { persist } from './store'

export type ReviewSource = {
  target: ReviewTarget
  remote: ReviewRemote
  files: ReviewFile[]
  key: string
}

function selectedLines(action: ReviewAction, local: ReviewLocal) {
  return 'selected' in action ? local.lines.filter((line) => action.selected.includes(line.id)) : []
}

export function validate(source: ReviewSource, local: ReviewLocal, action: ReviewAction) {
  const { remote, files } = source
  if (!remote.canComment) throw new ReviewError('denied')
  if (remote.partial) throw new ReviewError('incomplete')
  if (action.kind === 'comment') {
    if (!local.comment?.body.trim() || !sameRevision(local.comment.revision, remote))
      throw new ReviewError('stale')
    return
  }
  if (action.kind === 'resolve' || action.kind === 'reply') {
    const thread = remote.threads.find((item) => item.id === action.thread)
    if (!thread || (thread.isOutdated && !thread.originalCommit)) throw new ReviewError('stale')
    if (action.kind === 'resolve') {
      if (thread.isResolved === action.resolved) throw new ReviewError('stale')
      if (!(action.resolved ? thread.viewerCanResolve : thread.viewerCanUnresolve))
        throw new ReviewError('denied')
      return
    }
    if (!thread.viewerCanReply) throw new ReviewError('denied')
    const reply = local.replies.find((item) => item.thread === thread.id)
    if (!reply?.body.trim() || !sameRevision(reply.revision, remote)) throw new ReviewError('stale')
    return
  }
  if (!remote.open || !remote.write) throw new ReviewError('denied')
  const pending = remote.pending
  if (pending && (pending.head !== remote.head || pending.comments.some((item) => item.outdated)))
    throw new ReviewError('stale')
  const lines = selectedLines(action, local)
  if (
    lines.length !== action.selected.length ||
    new Set(action.selected).size !== lines.length ||
    lines.some(
      (line) =>
        !line.body.trim() || !sameRevision(line.revision, remote) || !validAnchor(files, line),
    )
  )
    throw new ReviewError('invalid')
  if (action.kind === 'pending') {
    if (!lines.length || lines.length + (pending?.comments.length ?? 0) > 100)
      throw new ReviewError('invalid')
    return
  }
  if (pending && lines.length) throw new ReviewError('invalid')
  if (action.verdict !== 'COMMENT' && remote.mine) throw new ReviewError('denied')
  if (local.summary && !sameRevision(local.summary.revision, remote)) throw new ReviewError('stale')
  const body = local.summary?.body.trim() || pending?.body.trim()
  if (
    !body &&
    (action.verdict === 'REQUEST_CHANGES' ||
      (action.verdict === 'COMMENT' && !lines.length && !pending?.comments.length))
  )
    throw new ReviewError('invalid')
}

function verifyCurrent(original: ReviewRemote, current: ReviewRemote, action: ReviewAction) {
  if (
    !sameRevision(original, current) ||
    original.baseName !== current.baseName ||
    original.open !== current.open ||
    original.mine !== current.mine ||
    JSON.stringify(original.pending) !== JSON.stringify(current.pending)
  )
    throw new ReviewError('stale')
  if ('thread' in action) {
    const find = (remote: ReviewRemote) =>
      remote.threads.find((thread) => thread.id === action.thread)
    if (JSON.stringify(find(original)) !== JSON.stringify(find(current)))
      throw new ReviewError('stale')
  }
}

function anchor({ path, line, start, side, body }: LineDraft) {
  return { path, line, side, body, ...(line > start && { startLine: start, startSide: side }) }
}

const response = z.object({
  errors: z.optional(z.array(z.unknown())),
  data: z.object({ result: z.unknown() }),
})
const comment = z.object({
  id: z.string().check(z.minLength(1)),
  body: z.string(),
  viewerDidAuthor: z.literal(true),
})
const resultStates = {
  COMMENT: 'COMMENTED',
  APPROVE: 'APPROVED',
  REQUEST_CHANGES: 'CHANGES_REQUESTED',
} as const

// Bind every write to the reviewed node ID. The renderer can send neither a
// GraphQL document nor a new target with its confirmation.
async function send(
  session: GitHubSession,
  source: ReviewSource,
  local: ReviewLocal,
  action: ReviewAction,
) {
  const { target, remote } = source
  const mutate = async (name: string, input: Record<string, unknown>, fields: string) => {
    const type = name[0].toUpperCase() + name.slice(1) + 'Input'
    const query =
      'mutation Kiroku' +
      type +
      '($input:' +
      type +
      '!){result:' +
      name +
      '(input:$input){' +
      fields +
      '}}'
    checkSession(session)
    const raw = await session.write('POST', '/graphql', { query, variables: { input } })
    if (requestDenied(raw)) throw new ReviewError('denied')
    const { errors, data } = response.parse(raw)
    if (errors?.length) throw new ReviewError('uncertain')
    return data.result
  }
  if (action.kind === 'comment') {
    const body = local.comment!.body
    const result = await mutate(
      'addComment',
      { subjectId: target.id, body },
      'subject{id} commentEdge{node{id body viewerDidAuthor}}',
    )
    z.object({
      subject: z.object({ id: z.literal(target.id) }),
      commentEdge: z.object({ node: z.extend(comment, { body: z.literal(body) }) }),
    }).parse(result)
    return
  }
  if (action.kind === 'reply') {
    const body = local.replies.find((reply) => reply.thread === action.thread)!.body
    const result = await mutate(
      'addPullRequestReviewThreadReply',
      { pullRequestReviewThreadId: action.thread, body },
      'comment{id body viewerDidAuthor state pullRequest{id}}',
    )
    z.object({
      comment: z.extend(comment, {
        body: z.literal(body),
        state: z.literal('SUBMITTED'),
        pullRequest: z.object({ id: z.literal(target.id) }),
      }),
    }).parse(result)
    return
  }
  if (action.kind === 'resolve') {
    const result = await mutate(
      action.resolved ? 'resolveReviewThread' : 'unresolveReviewThread',
      { threadId: action.thread },
      'thread{id isResolved}',
    )
    z.object({
      thread: z.object({ id: z.literal(action.thread), isResolved: z.literal(action.resolved) }),
    }).parse(result)
    return
  }
  const lines = selectedLines(action, local)
  if (action.kind === 'pending' && remote.pending) {
    const line = lines[0]
    const result = await mutate(
      'addPullRequestReviewThread',
      { pullRequestReviewId: remote.pending.id, ...anchor(line) },
      'thread{diffSide startDiffSide comments(first:1){nodes{id body viewerDidAuthor state pullRequestReview{id} path line startLine outdated subjectType}}}',
    )
    const receipt = z
      .object({
        thread: z.object({
          diffSide: z.literal(line.side),
          startDiffSide: z.nullable(z.literal(line.side)),
          comments: z.object({
            nodes: z
              .array(
                z.extend(comment, {
                  state: z.literal('PENDING'),
                  pullRequestReview: z.object({ id: z.literal(remote.pending.id) }),
                  path: z.literal(line.path),
                  line: z.literal(line.line),
                  startLine: z.nullable(z.int()),
                  outdated: z.literal(false),
                  subjectType: z.literal('LINE'),
                }),
              )
              .check(z.length(1)),
          }),
        }),
      })
      .parse(result)
    const { id, body, path, startLine } = receipt.thread.comments.nodes[0]
    if (body !== line.body || startLine !== (line.start === line.line ? null : line.start))
      throw new ReviewError('uncertain')
    const { diffSide, startDiffSide } = receipt.thread
    if (startLine && !startDiffSide) throw new ReviewError('uncertain')
    return {
      id,
      body,
      path,
      line: line.line,
      startLine,
      outdated: false,
      subjectType: 'LINE' as const,
      diffSide,
      ...(startLine && startDiffSide ? { startDiffSide } : {}),
    }
  }
  const event = action.kind === 'submit' ? action.verdict : undefined
  const message = local.summary?.body
  const verdict = event ? { event, ...(message?.trim() && { body: message }) } : {}
  const result = await mutate(
    remote.pending ? 'submitPullRequestReview' : 'addPullRequestReview',
    remote.pending
      ? { pullRequestReviewId: remote.pending.id, ...verdict }
      : {
          pullRequestId: target.id,
          commitOID: remote.head,
          threads: lines.map(anchor),
          ...verdict,
        },
    'pullRequestReview{id state viewerDidAuthor commit{oid} pullRequest{id} comments(first:1){totalCount}}',
  )
  z.object({
    pullRequestReview: z.object({
      id: remote.pending ? z.literal(remote.pending.id) : z.string().check(z.minLength(1)),
      state: z.literal(event ? resultStates[event] : 'PENDING'),
      viewerDidAuthor: z.literal(true),
      commit: z.object({ oid: z.literal(remote.head) }),
      pullRequest: z.object({ id: z.literal(target.id) }),
      comments: z.object({
        totalCount: z.literal(remote.pending?.comments.length ?? lines.length),
      }),
    }),
  }).parse(result)
}

function remaining(local: ReviewLocal, action: ReviewAction): ReviewLocal {
  if (action.kind === 'comment') return { ...local, comment: undefined }
  if (action.kind === 'reply')
    return { ...local, replies: local.replies.filter((item) => item.thread !== action.thread) }
  if (action.kind === 'resolve') return local
  return {
    ...local,
    lines: local.lines.filter((line) => !action.selected.includes(line.id)),
    summary: action.kind === 'submit' ? undefined : local.summary,
  }
}

export async function publish(
  session: GitHubSession,
  source: ReviewSource,
  state: ReviewState,
  action: ReviewAction,
) {
  const { key, target } = source
  // GitHub appends one thread per mutation. Commit each receipt locally before
  // starting the next. Never re-send a successful append after a later failure.
  const parts: ReviewAction[] =
    action.kind === 'pending' && source.remote.pending
      ? action.selected.map((id) => ({ kind: 'pending', selected: [id] }))
      : [action]
  let completed = 0
  for (const part of parts) {
    try {
      const { remote } = await readRemote(session, target)
      verifyCurrent(source.remote, remote, part)
      validate({ ...source, remote }, state.local, part)
      // A crash after this save is an unknown result until the user checks GitHub.
      const outstanding = await persist(session, key, { ...state, uncertain: part })
      try {
        const added = await send(session, source, state.local, part)
        state = await persist(
          session,
          key,
          { generation: outstanding.generation, local: remaining(state.local, part) },
          true,
        )
        if (added && source.remote.pending) source.remote.pending.comments.push(added)
        completed++
      } catch (error) {
        if (
          (error instanceof ReviewError && error.reason === 'denied') ||
          (error instanceof GitHubFailure &&
            (!error.dispatched || [400, 401, 403, 404, 422].includes(error.status)))
        ) {
          await persist(session, key, state, true)
          throw error
        }
        throw new ReviewError('uncertain')
      }
    } catch (error) {
      if (!completed) throw error
      if (error instanceof VisibilityError) {
        error.completed = completed
        throw error
      }
      return {
        kind: 'error' as const,
        reason:
          error instanceof ReviewError && error.reason === 'uncertain'
            ? ('uncertain' as const)
            : ('partial' as const),
        completed,
      }
    }
  }
  return { kind: 'sent' as const, completed }
}
