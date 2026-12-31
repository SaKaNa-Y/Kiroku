import * as z from 'zod/mini'
import type { InboxThread } from '../../shared/inbox'
import type { GitHubSession } from '../github-session'
import { comment, commentFields, fingerprint, type Activity, type Comment } from './activity'

// Support Codecov's compact GitHub comment with the coverage diff. A green
// header alone can hide a regression, including one lost to rounding.
function coverageDiff(lines: string[], pr: number, percentage: string) {
  const [start, title, columns, ...rows] = lines
  if (
    start !== '```diff' ||
    !/^@@\s+Coverage Diff\s+@@$/.test(title) ||
    !new RegExp('^##\\s+\\S+\\s+#' + pr + '\\s+\\+/-\\s+##$').test(columns) ||
    rows.pop() !== '```'
  )
    return false
  const metrics = new Map<string, number[]>()
  for (const row of rows) {
    if (/^=+$/.test(row)) continue
    const match =
      /^([+ -])\s*(Coverage|Lines|Hits|Misses|Partials|Files|Branches|Complexity)\s+(\d+(?:\.\d+)?%?)\s+(\d+(?:\.\d+)?%?)(?:\s+([+-]\d+(?:\.\d+)?%?))?\s*$/.exec(
        row,
      )
    if (!match) return false
    const [, sign, key, base, head, delta] = match
    if (metrics.has(key)) return false
    if (key === 'Coverage') {
      if (
        sign === '-' ||
        !base.endsWith('%') ||
        head !== percentage + '%' ||
        Number.parseFloat(base) > Number(percentage) ||
        delta?.startsWith('-')
      )
        return false
    } else if (
      ![base, head].every((n) => /^\d+$/.test(n) && Number.isSafeInteger(Number(n))) ||
      Number(delta ?? 0) !== Number(head) - Number(base)
    )
      return false
    metrics.set(key, [Number.parseFloat(base), Number.parseFloat(head)])
  }
  const totals = metrics.get('Lines'),
    hits = metrics.get('Hits'),
    misses = metrics.get('Misses'),
    coverage = metrics.get('Coverage')
  if (!totals || !hits || !misses || !coverage || !metrics.has('Files')) return false
  for (const i of [0, 1]) {
    if (
      totals[i] <= 0 ||
      hits[i] + misses[i] + (metrics.get('Partials')?.[i] ?? 0) !== totals[i] ||
      Math.abs((hits[i] * 100) / totals[i] - coverage[i]) >= 0.01 ||
      coverage[i] > 100
    )
      return false
  }
  return BigInt(hits[1]) * BigInt(totals[0]) >= BigInt(hits[0]) * BigInt(totals[1])
}

function compactReport(text: string, item: InboxThread, pr: Activity) {
  const [heading, patch, project, space, ...diff] = text.trimEnd().split(/\r?\n/)
  const repo = 'https://app.codecov.io/gh/' + item.repo
  if (
    !item.number ||
    heading !== `## [Codecov](${repo}/pull/${item.number}?dropdown=coverage&src=pr&el=h1) Report` ||
    patch !== ':white_check_mark: All modified and coverable lines are covered by tests.' ||
    space !== ''
  )
    return
  const prefix = /^:white_check_mark: Project coverage is (\d{1,3}\.\d{2})%\. Comparing base /.exec(
    project,
  )
  if (!prefix || !coverageDiff(diff, item.number, prefix[1])) return
  const link = (sha: string) =>
    '([`' + sha + '`](' + repo + '/commit/' + sha + '?dropdown=coverage&el=desc))'
  for (const length of [7, 40]) {
    const base = pr.baseRefOid.slice(0, length),
      head = pr.headRefOid.slice(0, length)
    if (base !== head && project === prefix[0] + link(base) + ' to head ' + link(head) + '.')
      return { base, head }
  }
}

// Resolve shortened commit references against the same repository. Refuse
// ambiguous identifiers and any edit between discovery and this one body read.
export async function inspectCoverage(
  session: GitHubSession,
  item: InboxThread,
  pr: Activity,
  candidate: Comment,
) {
  if (
    !session.foreground?.() ||
    !session.current() ||
    candidate.isMinimized ||
    ((candidate.lastEditedAt || candidate.editor) && candidate.editor?.id !== candidate.author.id)
  )
    return
  const response = z
    .object({
      data: z.object({
        viewer: z.object({ databaseId: z.literal(session.account.id) }),
        node: z.object({
          ...comment.shape,
          body: z.string().check(z.maxLength(65536)),
          pullRequest: z.object({
            id: z.literal(pr.id),
            headRefOid: z.literal(pr.headRefOid),
            baseRefOid: z.literal(pr.baseRefOid),
            updatedAt: z.literal(pr.updatedAt),
          }),
        }),
      }),
      errors: z.optional(z.array(z.never())),
    })
    .parse(
      await session.graphql(
        `query InboxReport($id:ID!) {
    viewer { databaseId }
    node(id:$id) { ... on IssueComment { ${commentFields} body pullRequest { id headRefOid baseRefOid updatedAt } } }
  }`,
        { id: candidate.id },
        () => session.current() && !!session.foreground?.(),
      ),
    ).data.node
  if (
    !session.current() ||
    !session.foreground() ||
    fingerprint(comment.parse(response)) !== fingerprint(candidate)
  )
    return
  const refs = compactReport(response.body, item, pr)
  if (!refs) return
  if (refs.base.length !== 40) {
    const [owner, repo] = item.repo.split('/')
    z.object({
      data: z.object({
        viewer: z.object({ databaseId: z.literal(session.account.id) }),
        repository: z.object({
          base: z.object({ oid: z.literal(pr.baseRefOid) }),
          head: z.object({ oid: z.literal(pr.headRefOid) }),
        }),
      }),
      errors: z.optional(z.array(z.never())),
    }).parse(
      await session.graphql(
        `query InboxComparison($owner:String!,$repo:String!,$base:String!,$head:String!){
        viewer {databaseId}
        repository(owner:$owner,name:$repo) {
          base:object(expression:$base) {oid} head:object(expression:$head) {oid}
        }
      }`,
        { owner, repo, ...refs },
      ),
    )
  }
  return fingerprint(response.body)
}
