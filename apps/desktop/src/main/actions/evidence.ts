import { validBranchName } from '@kiroku/github-sync'
import * as z from 'zod/mini'
import { AccessDenied, checkAccess } from '../work-access'
import { GitHubFailure, type GitHubSession } from '../github-session'
import type { Job } from '../../shared/checks'
import type { ActionFailure, ActionPlan, ActionTarget, ActionStart } from '../../shared/actions'

export class ActionError extends Error {
  constructor(readonly reason: ActionFailure) {
    super('The requested GitHub action is unavailable.')
  }
}

export const oid = z.string().check(z.regex(/^(?!0{40}$)[0-9a-f]{40}$/))
export const nodeId = z.string().check(z.regex(/^[\w+/=-]{1,256}$/))
export const repositoryName = z
  .string()
  .check(z.regex(/^[a-z\d][a-z\d_-]{0,38}\/(?!\.{1,2}$)[a-z\d_.-]{1,100}$/i))
// Only complete branch names can form a ref or a path segment. Reject ambiguous
// display controls as well as invalid Git path components.
const branchName = z.string().check(z.refine(validBranchName))
const identity = { id: nodeId, nameWithOwner: repositoryName }
const permission = z.nullable(z.enum(['READ', 'TRIAGE', 'WRITE', 'MAINTAIN', 'ADMIN']))
export const project = z.object({
  ...identity,
  viewerPermission: permission,
  isArchived: z.boolean(),
  isLocked: z.boolean(),
  isDisabled: z.boolean(),
})
export function canWrite(role: z.infer<typeof permission>) {
  return role !== null && ['WRITE', 'MAINTAIN', 'ADMIN'].includes(role)
}
export function requireWrite(repo: z.infer<typeof project>) {
  if (repo.isArchived || repo.isLocked || repo.isDisabled) throw new ActionError('blocked')
  if (!canWrite(repo.viewerPermission)) throw new ActionError('denied')
}
export const ref = z.object({
  name: branchName,
  prefix: z.literal('refs/heads/'),
  repository: z.object({ id: nodeId }),
  target: z.object({ oid }),
})
export const total = z.object({ totalCount: z.int().check(z.nonnegative()) })
const basic = z.object({
  ...project.shape,
  pullRequest: z.object({
    id: nodeId,
    number: z.int(),
    state: z.enum(['OPEN', 'MERGED', 'CLOSED']),
    merged: z.boolean(),
    headRefName: branchName,
    headRefOid: oid,
    headRepository: z.nullable(z.object(identity)),
    headRef: z.nullable(ref),
    baseRepository: z.object({ id: nodeId }),
    baseRefName: branchName,
    baseRefOid: oid,
    commits: z.object({
      nodes: z.array(z.object({ commit: z.object({ oid }) })).check(z.length(1)),
    }),
  }),
})

export type Evidence = {
  plan: ActionPlan
  repoId: string
  sourceId: string
  // A change to any of these checked facts invalidates the confirmation.
  policy: unknown
  runExpiry?: number
  rerunJobs?: Job[]
}

export const repoFields = 'id nameWithOwner viewerPermission isArchived isDisabled isLocked'
export const refFields = 'name prefix target { oid } repository { id }'

export async function query(
  session: GitHubSession,
  target: ActionTarget & { source?: true },
  document: string,
  variables: Record<string, unknown>,
) {
  if (!session.current() || session.signal.aborted) throw new ActionError('denied')
  const [owner, name] = target.repo.split('/')
  const raw = z.looseObject({}).parse(
    await session
      .graphql(document, { owner, name, ...variables }, session.current)
      .catch((error) => {
        // An HTTP denial cannot establish that the repository is still visible.
        // This also applies to a source lookup, which has no PR number of its own.
        if (error instanceof GitHubFailure && (error.status === 403 || error.status === 404))
          throw new AccessDenied({ repo: target.repo })
        throw error
      }),
  )
  try {
    checkAccess(raw, target, session.account.id)
  } catch (error) {
    // The fork can have an unrelated PR with the same number. A policy
    // query there can only establish a repository-wide loss of access.
    if (target.source && error instanceof AccessDenied && error.scope.number !== undefined)
      throw new ActionError('denied')
    throw error
  }
  const { data } = z
    .object({
      errors: z.optional(z.array(z.unknown()).check(z.length(0))),
      data: z.object({
        viewer: z.object({ databaseId: z.int(), login: z.string() }),
        repository: z.looseObject({ ...identity }),
      }),
    })
    .parse(raw)
  if (
    !session.current() ||
    session.signal.aborted ||
    data.viewer.databaseId !== session.account.id ||
    data.viewer.login.toLowerCase() !== session.account.login.toLowerCase() ||
    data.repository.nameWithOwner.toLowerCase() !== target.repo.toLowerCase()
  )
    throw new ActionError('denied')
  return data.repository
}

const selections = {
  merge: {
    name: 'Merge',
    repo: 'mergeCommitAllowed squashMergeAllowed rebaseMergeAllowed',
    pull:
      'isDraft mergeStateStatus mergeable canBeRebased reviewDecision reviewRequests(first:1){totalCount} isInMergeQueue isMergeQueueEnabled mergeQueueEntry { id } ' +
      'autoMergeRequest(includeStack:true) { enabledAt } stack { id } stackEntry { id } ' +
      'baseRef { ' +
      refFields +
      ' branchProtectionRule {requiresLinearHistory} associatedPullRequests(first:1,states:[OPEN]) { totalCount } }',
    commit: 'statusCheckRollup {state}',
  },
  cleanup: {
    name: 'Cleanup',
    repo: '',
    commit: '',
    pull:
      'mergedAt mergeCommit {oid} viewerCanDeleteHeadRef ' +
      'timelineItems(last:1,itemTypes:[MERGED_EVENT,HEAD_REF_DELETED_EVENT,HEAD_REF_RESTORED_EVENT,HEAD_REF_FORCE_PUSHED_EVENT]) ' +
      '{nodes { __typename ... on MergedEvent { createdAt commit {oid} mergeRefName } }}',
  },
  rerun: { name: 'Rerun', repo: '', pull: '', commit: '' },
}

export async function readPull(session: GitHubSession, target: ActionTarget, start: ActionStart) {
  const fields = selections[start.kind]
  const document =
    'query Action' +
    fields.name +
    '($owner:String!,$name:String!,$number:Int!){' +
    'viewer {databaseId login} repository(owner:$owner,name:$name){' +
    repoFields +
    ' ' +
    fields.repo +
    ' pullRequest(number:$number){ id number state merged headRefName headRefOid headRepository {id nameWithOwner} headRef {' +
    refFields +
    '} ' +
    'baseRepository {id} baseRefName baseRefOid commits(last:1){nodes{commit{oid ' +
    fields.commit +
    '}}} ' +
    fields.pull +
    '}}}'
  const raw = await query(session, target, document, { number: target.number })
  const repo = basic.parse(raw)
  const pr = repo.pullRequest
  if (
    pr.number !== target.number ||
    pr.baseRepository.id !== repo.id ||
    (start.kind !== 'rerun' && (start.id !== pr.id || start.head !== pr.headRefOid)) ||
    pr.commits.nodes[0].commit.oid !== pr.headRefOid
  )
    throw new ActionError('stale')
  if (!pr.headRepository || !pr.headRef) throw new ActionError('missing')
  if (
    (pr.headRepository.id === repo.id) !==
      (pr.headRepository.nameWithOwner.toLowerCase() === repo.nameWithOwner.toLowerCase()) ||
    pr.headRef.repository.id !== pr.headRepository.id ||
    pr.headRef.name !== pr.headRefName ||
    pr.headRef.target.oid !== pr.headRefOid ||
    (pr.headRepository.id === repo.id && pr.headRefName === pr.baseRefName)
  )
    throw new ActionError('stale')
  const merged = start.kind === 'cleanup'
  if (pr.state !== (merged ? 'MERGED' : 'OPEN') || pr.merged !== merged)
    throw new ActionError('stale')
  if (!merged) requireWrite(repo)
  const destination = {
    repo: repo.nameWithOwner,
    number: pr.number,
    id: pr.id,
    head: pr.headRefOid,
    source: pr.headRepository.nameWithOwner,
    branch: pr.headRefName,
  }
  return {
    raw,
    pr,
    destination,
    repoId: repo.id,
    sourceId: pr.headRepository.id,
    role: repo.viewerPermission,
  }
}
export type ObservedPull = Awaited<ReturnType<typeof readPull>>
