import { randomUUID } from 'node:crypto'
import * as z from 'zod/mini'
import type { InboxInput, InboxOutput, InboxThread } from '../../shared/inbox'
import { GitHubFailure, type GitHubSession } from '../github-session'
import { AccessDenied, checkAccess, withAccess } from '../work-access'

type Request = Extract<InboxInput['request'], { kind: 'history' }>
const fields = `url comments(last: 40, before: $before) {
  nodes {id author {login} createdAt bodyText}
  pageInfo {hasPreviousPage startCursor}
}`
const query = `query InboxHistory($owner:String!,$repo:String!,$number:Int!,$before:String) {
  viewer { databaseId }
  repository(owner:$owner,name:$repo) {
    issueOrPullRequest(number:$number) {
      ... on PullRequest { ${fields} }
      ... on Issue { ${fields} }
    }
  }
}`
const comment = z.object({
  id: z.string().check(z.regex(/^[\w+/=-]{1,256}$/)),
  author: z.nullable(z.object({ login: z.string() })),
  createdAt: z.iso.datetime({ offset: true }),
  bodyText: z.string(),
})
const response = z.object({
  data: z.object({
    viewer: z.object({ databaseId: z.int() }),
    repository: z.object({
      issueOrPullRequest: z.object({
        url: z.string(),
        comments: z.object({
          nodes: z.array(comment).check(z.maxLength(40)),
          pageInfo: z.object({
            hasPreviousPage: z.boolean(),
            startCursor: z.nullable(z.string().check(z.maxLength(4096))),
          }),
        }),
      }),
    }),
  }),
  errors: z.optional(z.array(z.never())),
})

// A cursor is usable only for the exact account, thread and activity that
// produced it. Keep one opaque page token, never the comment bodies.
export class EarlierComments {
  private page?: { token: string; activity: string; before: string }
  async read(
    session: GitHubSession,
    request: Request,
    item: InboxThread | undefined,
    active: () => boolean,
  ): Promise<InboxOutput> {
    const { activity, cursor } = request
    if (
      !item ||
      !activity ||
      activity !== item.activity ||
      request.updatedAt !== item.updatedAt ||
      !item.number ||
      !item.target ||
      !active()
    )
      return { outcome: 'stale' }
    if (cursor && (this.page?.token !== cursor || this.page.activity !== activity))
      return { outcome: 'stale' }
    const before = cursor ? this.page?.before : null
    const target = { repo: item.repo, number: item.number }
    const [owner, repo] = target.repo.split('/')
    try {
      return await withAccess(session, target, async (scoped): Promise<InboxOutput> => {
        const raw = await scoped.graphql(query, { owner, repo, number: target.number, before })
        if (!active() || !scoped.current()) return { outcome: 'stale' }
        if (raw && typeof raw === 'object')
          checkAccess(raw as Record<string, unknown>, target, session.account.id)
        const { data } = response.parse(raw)
        const issue = data.repository.issueOrPullRequest
        if (data.viewer.databaseId !== session.account.id || issue.url !== item.target)
          return { outcome: 'stale' }
        const { nodes, pageInfo } = issue.comments
        const next = pageInfo.startCursor
        if (pageInfo.hasPreviousPage && (!next || next === before || !nodes.length))
          return { outcome: 'unavailable' }
        this.page =
          pageInfo.hasPreviousPage && next
            ? { activity, token: randomUUID(), before: next }
            : undefined
        return {
          outcome: 'ok',
          history: {
            cursor: this.page?.token,
            comments: nodes.map(({ id, author, createdAt, bodyText }) => ({
              id,
              author: author?.login,
              createdAt,
              body: bodyText,
            })),
          },
        }
      })
    } catch (error) {
      if (error instanceof AccessDenied) session.denied?.(error.scope)
      else if (error instanceof GitHubFailure && [401, 403, 404].includes(error.status))
        session.denied?.(target)
      return {
        outcome: error instanceof GitHubFailure && error.status === 429 ? 'limited' : 'unavailable',
      }
    }
  }
}
