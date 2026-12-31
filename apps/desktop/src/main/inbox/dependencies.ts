import { isDeepStrictEqual } from 'node:util'
import { diff, gt, valid } from 'semver'
import { parse } from 'yaml'
import * as z from 'zod/mini'
import type { InboxThread, Signals } from '../../shared/inbox'
import type { GitHubSession } from '../github-session'
import { fingerprint, type Activity } from './activity'

const query = `query InboxDependency($owner:String!, $repo:String!, $number:Int!, $old:String!, $next:String!, $policy:String!) {
  viewer {databaseId}
  repository(owner:$owner,name:$repo) {
    id defaultBranchRef { name target {oid} }
    pullRequest(number:$number) {
      id baseRefOid headRefOid updatedAt
      files(first:1) { totalCount nodes { path } }
    }
    previous:object(expression:$old){ ... on Blob { isTruncated text } }
    current:object(expression:$next){ ... on Blob { isTruncated text } }
    policy:object(expression:$policy){ ... on Blob { isTruncated text } }
    vulnerabilityAlerts(first:100) {
      totalCount pageInfo { hasNextPage }
      nodes { dependabotUpdate { pullRequest { id } } }
    }
  }
}`

const text = z.string().check(z.maxLength(128 * 1024))
const blob = z.object({ isTruncated: z.literal(false), text })
const alerts = z.object({
  totalCount: z.int(),
  pageInfo: z.object({ hasNextPage: z.boolean() }),
  nodes: z.array(
    z.object({
      dependabotUpdate: z.nullable(
        z.object({ pullRequest: z.nullable(z.object({ id: z.string() })) }),
      ),
    }),
  ),
})
const manifest = z.record(z.string(), z.unknown())
const versions = z.record(z.string(), z.string())
const metadata = z.object({
  'updated-dependencies': z.array(
    z.object({
      'dependency-name': z.string(),
      'dependency-group': z.string(),
      'update-type': z.string(),
    }),
  ),
})
// Accept exact package names and the all-packages wildcard. Unknown
// selectors cannot prove that the signed group covers every change.
const selectors = z.array(z.string().check(z.regex(/^(?:\*|[@a-z0-9._/-]+)$/)))
const config = z.strictObject({
  version: z.literal(2),
  updates: z.array(
    // Unsupported update filters (including allow and ignore) may
    // exclude a member even when it matches the named group.
    z.strictObject({
      'package-ecosystem': z.string(),
      directory: z.string(),
      schedule: z.optional(z.unknown()),
      labels: z.optional(z.array(z.string())),
      'commit-message': z.optional(z.unknown()),
      groups: z.optional(
        z.record(
          z.string(),
          z.strictObject({
            patterns: z.optional(selectors),
            'exclude-patterns': z.optional(selectors),
            'update-types': z.optional(z.array(z.enum(['patch', 'minor', 'major']))),
            'applies-to': z.optional(z.enum(['security-updates', 'version-updates'])),
          }),
        ),
      ),
    }),
  ),
})

function exactIncrease(before: string, after: string) {
  for (const version of [before, after])
    if (!/^[1-9]\d*\.\d+\.\d+$/.test(version) || valid(version) !== version) return
  if (gt(after, before)) return diff(before, after)
}

function changes(previous: string, current: string) {
  // The JSON schema rejects duplicate keys. Do not resolve YAML aliases.
  const read = (body: string) => manifest.parse(parse(body, { schema: 'json', maxAliasCount: 0 }))
  const base = read(previous),
    head = read(current)
  const members = new Map<string, string>()
  let unknown = false
  for (const key of ['dependencies', 'devDependencies', 'optionalDependencies']) {
    const before = versions.parse(base[key] ?? {}),
      after = versions.parse(head[key] ?? {})
    for (const name of new Set([...Object.keys(before), ...Object.keys(after)])) {
      if (before[name] === after[name]) continue
      const kind = exactIncrease(before[name], after[name])
      if (!kind || members.has(name)) unknown = true
      else members.set(name, kind)
    }
    delete base[key]
    delete head[key]
  }
  if (!isDeepStrictEqual(base, head) || !members.size) unknown = true
  return { members, unknown }
}

// A commit's semver marker also appears on security fixes. Only use the
// signed group ID with its unambiguous policy at the generation base.
function purpose(message: string, policy: unknown, changes: Map<string, string>) {
  const fragments = [...message.matchAll(/^---\n([^]*?)^\.\.\.$/gm)]
  if (fragments.length !== 1) return
  const updates = metadata.parse(parse(fragments[0][1], { maxAliasCount: 0 }))[
    'updated-dependencies'
  ]
  const group = updates[0]?.['dependency-group']
  if (
    !group ||
    changes.size !== updates.length ||
    new Set(updates.map((row) => row['dependency-name'])).size !== updates.length ||
    updates.some(
      (row) =>
        row['dependency-group'] !== group ||
        !changes.has(row['dependency-name']) ||
        row['update-type'] !== 'version-update:semver-' + changes.get(row['dependency-name']),
    )
  )
    return
  const policies = config
    .parse(parse(blob.parse(policy).text, { maxAliasCount: 0 }))
    .updates.filter((row) => row['package-ecosystem'] === 'npm')
  if (policies.length !== 1 || policies[0].directory !== '/') return
  const groups = policies[0].groups
  if (!groups || !Object.hasOwn(groups, group)) return
  const intent = groups[group]['applies-to'] ?? 'version-updates'
  for (const [name, kind] of changes) {
    const matches = (values: string[]) => values.includes('*') || values.includes(name)
    // Require a unique matching group for each member. Never infer
    // priority from the enumeration order of parsed YAML keys.
    const eligible = Object.entries(groups).filter(
      ([, rule]) =>
        (rule['applies-to'] ?? 'version-updates') === intent &&
        (!rule.patterns || matches(rule.patterns)) &&
        !matches(rule['exclude-patterns'] ?? []) &&
        (!rule['update-types'] || rule['update-types'].some((type) => type === kind)),
    )
    if (eligible.length !== 1 || eligible[0][0] !== group) return
  }
  return intent === 'security-updates' ? 'security' : 'routine'
}

export async function inspectDependency(
  session: GitHubSession,
  item: InboxThread,
  repositoryId: string,
  pr: Activity,
  signals: Signals,
) {
  const facts = signals.facts
  facts.securityUpdate = item.reason.includes('security')
  signals.caution = 'dependencyUnknown'
  signals.uncertain = true
  const [owner, repo] = item.repo.split('/')
  const raw = await session.graphql(query, {
    owner,
    repo,
    number: item.number,
    old: pr.baseRefOid + ':package.json',
    next: pr.headRefOid + ':package.json',
    policy: pr.baseRefOid + ':.github/dependabot.yml',
  })
  const response = z
    .object({
      data: z.object({
        viewer: z.object({ databaseId: z.literal(session.account.id) }),
        repository: z.object({
          id: z.literal(repositoryId),
          pullRequest: z.object({
            id: z.literal(pr.id),
            headRefOid: z.literal(pr.headRefOid),
            baseRefOid: z.literal(pr.baseRefOid),
            updatedAt: z.literal(pr.updatedAt),
            files: z.object({
              totalCount: z.int(),
              nodes: z.array(z.object({ path: z.string() })),
            }),
          }),
          previous: z.unknown(),
          current: z.unknown(),
          policy: z.unknown(),
          vulnerabilityAlerts: z.unknown(),
          defaultBranchRef: z.unknown(),
        }),
      }),
      errors: z.optional(z.array(z.unknown())),
    })
    .parse(raw)
  const data = response.data.repository
  const links = alerts.safeParse(data.vulnerabilityAlerts).data
  if (links?.nodes.some((row) => row.dependabotUpdate?.pullRequest?.id === pr.id))
    facts.securityUpdate = true
  const { members, unknown } = changes(
    blob.parse(data.previous).text,
    blob.parse(data.current).text,
  )
  facts.majorUpgrade = [...members.values()].includes('major')
  const { files } = data.pullRequest
  const parents = pr.commits.nodes[0]?.commit.parents
  if (
    !session.current() ||
    unknown ||
    response.errors?.length ||
    !links ||
    links.pageInfo.hasNextPage ||
    links.nodes.length !== links.totalCount ||
    files.totalCount !== 1 ||
    files.nodes[0]?.path !== 'package.json' ||
    pr.commits.totalCount !== 1 ||
    parents?.totalCount !== 1 ||
    parents.nodes[0]?.oid !== pr.baseRefOid ||
    !z
      .object({
        name: z.literal(pr.baseRefName),
        target: z.object({ oid: z.literal(pr.baseRefOid) }),
      })
      .safeParse(data.defaultBranchRef).success
  )
    return
  const head = z
    .object({
      sha: z.literal(pr.headRefOid),
      author: z.object({ node_id: z.literal(pr.author.id), type: z.literal(pr.author.__typename) }),
      commit: z.object({ verification: z.object({ verified: z.literal(true) }), message: text }),
    })
    .parse(await session.read('/repos/' + item.repo + '/commits/' + pr.headRefOid))
  const intent = purpose(head.commit.message, data.policy, members)
  if (intent === 'security') facts.securityUpdate = true
  if (intent === 'routine' && /security (?:fix|update)|\b(?:GHSA|CVE)-/i.test(head.commit.message))
    return
  if (!intent || (intent === 'routine' && facts.securityUpdate)) return
  signals.evidenceId = fingerprint([
    signals.evidenceId,
    head.sha,
    intent,
    [...members],
    facts.securityUpdate,
  ])
  // A later notification on the same PR is a separate decision. Even a
  // verified version update says nothing about a later review or reply.
  if (
    item.commentUrl ||
    item.otherComment ||
    pr.comments.totalCount ||
    pr.submitted.totalCount ||
    pr.reviewThreads.totalCount ||
    pr.reviewRequests.totalCount ||
    pr.lastEditedAt ||
    pr.timelineItems.nodes.some(
      (node) => !['PullRequestCommit', 'LabeledEvent'].includes(node.__typename),
    ) ||
    Date.parse(pr.updatedAt) > Date.parse(item.updatedAt) ||
    Date.parse(pr.createdAt) !== Date.parse(item.updatedAt)
  ) {
    signals.caution = 'mixed'
    return
  }
  facts.dependency = facts.securityUpdate ? 'security' : facts.majorUpgrade ? 'major' : 'routine'
  delete signals.caution
  signals.uncertain = false
}
