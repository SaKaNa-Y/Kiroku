import * as z from 'zod/mini'
import type { MergeMethod } from '../../shared/actions'
import { GitHubFailure, type GitHubSession } from '../github-session'
import { ActionError, oid, type Evidence } from './evidence'

const mergeMutation =
  'mutation ActionMerge($input:MergePullRequestInput!){result:mergePullRequest(input:$input){' +
  'clientMutationId pullRequest {id state merged headRefOid baseRefName mergeCommit {oid}}}}'
const deleteMutation =
  'mutation ActionDelete($input:UpdateRefsInput!){result:updateRefs(input:$input){clientMutationId}}'
const requestDenied = z.strictObject({
  errors: z
    .array(
      z.object({
        type: z.enum(['INSUFFICIENT_SCOPES', 'UNAUTHORIZED', 'FORBIDDEN', 'NOT_FOUND']),
        message: z.string(),
      }),
    )
    .check(z.minLength(1)),
  extensions: z.optional(z.unknown()),
})

export async function applyAction(
  session: GitHubSession,
  evidence: Evidence,
  ticket: string,
  method: MergeMethod | undefined,
  permitted: () => boolean,
) {
  const { plan, sourceId } = evidence
  if (!permitted()) throw new ActionError('stale')
  try {
    if (plan.kind === 'rerun') {
      const path = '/repos/' + plan.repo + '/actions/runs/' + plan.run.id + '/rerun-failed-jobs'
      const raw = await session.write('POST', path, undefined, permitted)
      // The transport also enforces the endpoint's 201 status.
      if (raw !== null) z.strictObject({}).parse(raw)
      return
    }
    // GraphQL binds a merge to the reviewed PR head, and atomically checks the
    // previous object ID before deleting exactly one remote ref.
    const input =
      plan.kind === 'merge'
        ? {
            pullRequestId: plan.id,
            expectedHeadOid: plan.head,
            mergeMethod: method,
            clientMutationId: ticket,
          }
        : {
            repositoryId: sourceId,
            clientMutationId: ticket,
            refUpdates: [
              { name: 'refs/heads/' + plan.branch, beforeOid: plan.head, afterOid: '0'.repeat(40) },
            ],
          }
    const raw = await session.write(
      'POST',
      '/graphql',
      {
        query: plan.kind === 'merge' ? mergeMutation : deleteMutation,
        variables: { input },
      },
      permitted,
    )
    if (requestDenied.safeParse(raw).success) throw new ActionError('denied')
    const result = z
      .object({
        errors: z.optional(z.array(z.unknown()).check(z.length(0))),
        data: z.object({ result: z.looseObject({ clientMutationId: z.literal(ticket) }) }),
      })
      .parse(raw).data.result
    if (plan.kind === 'merge')
      z.object({
        id: z.literal(plan.id),
        state: z.literal('MERGED'),
        merged: z.literal(true),
        headRefOid: z.literal(plan.head),
        baseRefName: z.literal(plan.baseName),
        mergeCommit: z.object({ oid }),
      }).parse(result.pullRequest)
  } catch (error) {
    if (error instanceof ActionError) throw error
    if (
      error instanceof GitHubFailure &&
      (!error.dispatched || [400, 401, 403, 404, 409, 422, 429].includes(error.status))
    )
      throw error
    throw new ActionError('uncertain')
  }
}
