import * as z from 'zod/mini'
import type { MergeMethod } from '../../shared/actions'
import type { GitHubSession } from '../github-session'
import {
  ActionError,
  canWrite,
  oid,
  project,
  query,
  ref,
  refFields,
  repoFields,
  requireWrite,
  total,
  type Evidence,
  type ObservedPull,
} from './evidence'

const mergeSettings = z.object({
  mergeCommitAllowed: z.boolean(),
  squashMergeAllowed: z.boolean(),
  rebaseMergeAllowed: z.boolean(),
  pullRequest: z.object({
    isDraft: z.boolean(),
    mergeable: z.string(),
    canBeRebased: z.nullish(z.boolean()),
    mergeStateStatus: z.string(),
    reviewDecision: z.nullable(z.string()),
    reviewRequests: total,
    isInMergeQueue: z.boolean(),
    isMergeQueueEnabled: z.boolean(),
    mergeQueueEntry: z.nullable(z.object({})),
    autoMergeRequest: z.nullable(z.object({})),
    stack: z.nullable(z.object({})),
    stackEntry: z.nullable(z.object({})),
    baseRef: z.extend(ref, {
      branchProtectionRule: z.nullable(z.object({ requiresLinearHistory: z.boolean() })),
      associatedPullRequests: total,
    }),
    commits: z.object({
      nodes: z
        .array(
          z.object({
            commit: z.object({
              statusCheckRollup: z.nullable(z.object({ state: z.string() })),
            }),
          }),
        )
        .check(z.length(1)),
    }),
  }),
})

const rule = z.object({
  type: z.string(),
  parameters: z.nullish(
    z.object({
      allowed_merge_methods: z.optional(z.array(z.enum(['merge', 'squash', 'rebase']))),
      required_approving_review_count: z.optional(z.int().check(z.nonnegative())),
    }),
  ),
})
const rulesPath = (repo: string, name: string) =>
  '/repos/' + repo + '/rules/branches/' + encodeURIComponent(name)

async function mergeRules(session: GitHubSession, path: string) {
  if (!session.readPage) throw new ActionError('unavailable')
  const rules: z.infer<typeof rule>[] = []
  // Build every page from the verified branch. Never follow a URL from Link.
  // A full default page can also mean the pagination header went missing.
  for (let page = 1; page <= 10; page++) {
    const { data, headers } = await session.readPage(
      page === 1 ? path : path + '?page=' + page,
      session.current,
    )
    const batch = z.array(rule).parse(data)
    rules.push(...batch)
    if (batch.length < 30 && !/\brel="next"/i.test(headers.get('link') ?? '')) return rules
  }
  throw new ActionError('unavailable')
}

export async function inspectMerge(session: GitHubSession, pull: ObservedPull): Promise<Evidence> {
  const { pr, destination, repoId, sourceId, role } = pull
  const settings = mergeSettings.parse(pull.raw)
  const ready = settings.pullRequest
  const base = ready.baseRef
  if (
    ready.isInMergeQueue ||
    ready.isMergeQueueEnabled ||
    ready.mergeQueueEntry ||
    ready.autoMergeRequest ||
    ready.stack ||
    ready.stackEntry ||
    base.associatedPullRequests.totalCount
  )
    throw new ActionError('automatic')
  if (
    base.target.oid !== pr.baseRefOid ||
    base.name !== pr.baseRefName ||
    base.repository.id !== repoId
  )
    throw new ActionError('stale')
  const rollup = ready.commits.nodes[0].commit.statusCheckRollup
  if (
    ready.isDraft ||
    ready.mergeable !== 'MERGEABLE' ||
    ready.mergeStateStatus !== 'CLEAN' ||
    ready.reviewRequests.totalCount > 0 ||
    (ready.reviewDecision !== null && ready.reviewDecision !== 'APPROVED') ||
    (rollup && rollup.state !== 'SUCCESS')
  )
    throw new ActionError('blocked')
  // A branch can be the base of another open PR without belonging to a
  // GitHub stack. Check this in its source repository, including a fork.
  const source = await query(
    session,
    { repo: destination.source, number: pr.number, source: true },
    'query ActionSourceDependents($owner:String!,$name:String!,$branch:String!){' +
      'viewer {databaseId login} repository(owner:$owner,name:$name){id nameWithOwner viewerPermission deleteBranchOnMerge ' +
      'pullRequests(first:1,states:[OPEN],baseRefName:$branch){totalCount}}}',
    { branch: destination.branch },
  )
  if (source.id !== sourceId) throw new ActionError('stale')
  if (total.parse(source.pullRequests).totalCount) throw new ActionError('automatic')
  // For fork PRs GitHub uses the source repository's setting and the
  // merger's permission there. Recheck both even if the result is unchanged.
  const deletion = z
    .object({
      viewerPermission: project.shape.viewerPermission,
      deleteBranchOnMerge: z.boolean(),
    })
    .parse(source)
  if (!deletion.viewerPermission) throw new ActionError('denied')
  const methods: MergeMethod[] = []
  if (settings.mergeCommitAllowed && !base.branchProtectionRule?.requiresLinearHistory)
    methods.push('MERGE')
  if (settings.squashMergeAllowed) methods.push('SQUASH')
  if (settings.rebaseMergeAllowed && ready.canBeRebased) methods.push('REBASE')
  const active = await mergeRules(session, rulesPath(destination.repo, base.name))
  for (const entry of active) {
    if (entry.type === 'merge_queue') throw new ActionError('automatic')
    if (entry.type === 'required_linear_history' && methods.includes('MERGE'))
      methods.splice(methods.indexOf('MERGE'), 1)
    if (entry.type !== 'pull_request') continue
    const allowed = entry.parameters?.allowed_merge_methods
    if (
      !entry.parameters ||
      ((entry.parameters.required_approving_review_count ?? 0) > 0 &&
        ready.reviewDecision !== 'APPROVED')
    )
      throw new ActionError('blocked')
    if (allowed)
      for (const method of [...methods]) {
        if (!allowed.some((value) => value.toUpperCase() === method))
          methods.splice(methods.indexOf(method), 1)
      }
  }
  if (!methods.length) throw new ActionError('blocked')
  return {
    repoId,
    sourceId,
    policy: { role, settings, active, deletion },
    plan: {
      ...destination,
      kind: 'merge',
      base: pr.baseRefOid,
      baseName: pr.baseRefName,
      methods,
      automaticDeletion: deletion.deleteBranchOnMerge && canWrite(deletion.viewerPermission),
    },
  }
}

const mergeRecord = z.object({
  mergedAt: z.iso.datetime(),
  mergeCommit: z.object({ oid }),
  viewerCanDeleteHeadRef: z.boolean(),
  timelineItems: z.object({
    nodes: z
      .array(
        z.object({
          __typename: z.string(),
          createdAt: z.optional(z.string()),
          commit: z.optional(z.nullable(z.object({ oid }))),
          mergeRefName: z.optional(z.string()),
        }),
      )
      .check(z.length(1)),
  }),
})
// Check both directions. A PR based on this branch lives in the source
// repository. A PR with this branch as its head may target another repository.
const sourceQuery =
  'query ActionSource($owner:String!,$name:String!,$ref:String!,$branch:String!){' +
  'viewer {databaseId login} repository(owner:$owner,name:$name){' +
  repoFields +
  ' defaultBranchRef {name} pullRequests(first:1,states:[OPEN],baseRefName:$branch){totalCount} ' +
  'ref(qualifiedName:$ref){' +
  refFields +
  ' branchProtectionRule {id} refUpdateRule {pattern} associatedPullRequests(first:1,states:[OPEN]){totalCount}}}}'
const sourceDetails = z.extend(project, {
  defaultBranchRef: z.object({ name: z.string().check(z.minLength(1)) }),
  pullRequests: total,
  ref: z.nullable(
    z.extend(ref, {
      branchProtectionRule: z.nullable(z.object({})),
      refUpdateRule: z.nullable(z.object({})),
      associatedPullRequests: total,
    }),
  ),
})
const branchDetails = z.object({
  name: z.string(),
  protected: z.boolean(),
  commit: z.object({ sha: oid }),
})

export async function inspectCleanup(
  session: GitHubSession,
  pull: ObservedPull,
): Promise<Evidence> {
  const { pr, destination, repoId, sourceId } = pull
  const { head, source, branch } = destination
  const record = mergeRecord.parse(pull.raw.pullRequest)
  const event = record.timelineItems.nodes[0]
  if (!record.viewerCanDeleteHeadRef) throw new ActionError('denied')
  // Reject a deletion, restoration or force push after merge, even if the ref
  // currently has the same name and object ID as the merged PR.
  if (
    event.__typename !== 'MergedEvent' ||
    event.createdAt !== record.mergedAt ||
    event.mergeRefName !== pr.baseRefName ||
    event.commit?.oid !== record.mergeCommit.oid
  )
    throw new ActionError('stale')
  const raw = await query(session, { repo: source, number: pr.number, source: true }, sourceQuery, {
    ref: 'refs/heads/' + branch,
    branch,
  })
  const current = sourceDetails.parse(raw)
  requireWrite(current)
  if (!current.ref) throw new ActionError('missing')
  if (
    current.id !== sourceId ||
    current.ref.repository.id !== sourceId ||
    current.ref.name !== branch ||
    current.ref.target.oid !== head
  )
    throw new ActionError('stale')
  if (
    current.defaultBranchRef.name === branch ||
    current.ref.branchProtectionRule ||
    current.ref.refUpdateRule
  )
    throw new ActionError('protected')
  if (current.pullRequests.totalCount || current.ref.associatedPullRequests.totalCount)
    throw new ActionError('shared')
  const rules = z.array(z.unknown()).parse(await session.read(rulesPath(source, branch)))
  if (rules.length) throw new ActionError('protected')
  const live = branchDetails.parse(
    await session.read('/repos/' + source + '/branches/' + encodeURIComponent(branch)),
  )
  if (live.name !== branch || live.commit.sha !== head) throw new ActionError('stale')
  if (live.protected) throw new ActionError('protected')
  return {
    repoId,
    sourceId,
    policy: { record, current },
    plan: {
      ...destination,
      kind: 'cleanup',
      mergedAt: record.mergedAt,
      mergeCommit: record.mergeCommit.oid,
    },
  }
}
