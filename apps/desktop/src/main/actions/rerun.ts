import { isDeepStrictEqual } from 'node:util'
import * as z from 'zod/mini'
import type { ActionStart } from '../../shared/actions'
import type { GitHubSession } from '../github-session'
import { revokeDeniedAttempt, verifiedRun } from '../checks'
import { attempt } from '../checks/metadata'
import {
  ActionError,
  nodeId,
  oid,
  repositoryName,
  type Evidence,
  type ObservedPull,
} from './evidence'

type Rerun = Extract<ActionStart, { kind: 'rerun' }>
const identity = z.object({ node_id: nodeId, full_name: repositoryName })
const latestRun = z.object({
  id: z.int(),
  workflow_id: z.int().check(z.positive()),
  run_number: z.int(),
  run_attempt: z.int(),
  head_sha: oid,
  head_branch: z.string(),
  created_at: z.iso.datetime(),
  repository: identity,
  head_repository: identity,
  status: z.string(),
  conclusion: z.nullable(z.string()),
  event: z.string(),
  pull_requests: z.array(
    z.object({
      number: z.int(),
      head: z.object({ sha: oid }),
      base: z.object({ ref: z.string() }),
    }),
  ),
})

export function currentAttempt(session: GitHubSession, start: Rerun) {
  return verifiedRun(session, start.reader, start.run, start.attempt, true)
}

export async function inspectRerun(
  session: GitHubSession,
  pull: ObservedPull,
  start: Rerun,
): Promise<Evidence> {
  const verified = currentAttempt(session, start)
  const { destination, repoId, sourceId, role } = pull
  if (
    !verified ||
    verified.run.sha !== destination.head ||
    verified.repo.toLowerCase() !== destination.repo.toLowerCase() ||
    verified.number !== destination.number
  )
    throw new ActionError('stale')
  const { run, jobs } = verified
  // The initial run is attempt 1. GitHub permits 50 further attempts.
  if (run.attempt > 50) throw new ActionError('blocked')
  if (!session.readPage || session.account.method === 'fine-grained')
    throw new ActionError('denied')
  // Only a failed read of this run can revoke its logs. A missing write
  // permission or a rejected POST still leaves the reader usable.
  async function readFailed(error: unknown): Promise<never> {
    if (await revokeDeniedAttempt(session, run, error)) throw new ActionError('attemptDenied')
    throw error
  }
  const fresh = await attempt(session, destination, run).catch(readFailed)
  if (
    fresh.partial ||
    fresh.state !== 'failed' ||
    !isDeepStrictEqual(jobs, fresh.jobs) ||
    jobs.some((job) => job.state === 'unknown' || job.state === 'running')
  )
    throw new ActionError('stale')
  const failed = jobs.filter((job) => job.state === 'failed').map((job) => job.name)
  if (!failed.length) throw new ActionError('blocked')

  // This endpoint has no expected-attempt input. Read the latest attempt last
  // and never convert a failed log download or a historical job into a rerun.
  const { data, headers } = await session
    .readPage('/repos/' + destination.repo + '/actions/runs/' + run.id, session.current)
    .catch(readFailed)
  // A repository writer can use a read-only token. Check the current credential
  // on both reads. GitHub's accepted permissions describe the endpoint, not the token.
  const scopes = headers.get('x-oauth-scopes')
  if (!scopes?.split(',').some((scope) => scope.trim() === 'repo')) throw new ActionError('denied')
  const latest = latestRun.parse(data)
  if (
    latest.id !== run.id ||
    latest.run_number !== run.number ||
    latest.run_attempt !== run.attempt ||
    latest.repository.node_id !== repoId ||
    latest.repository.full_name.toLowerCase() !== destination.repo.toLowerCase() ||
    latest.head_repository.node_id !== sourceId ||
    latest.head_repository.full_name.toLowerCase() !== destination.source.toLowerCase() ||
    latest.head_sha !== run.sha ||
    latest.head_branch !== destination.branch ||
    (latest.event === 'pull_request' && latest.pull_requests.length !== 1) ||
    latest.pull_requests.some(
      (pr) =>
        pr.number !== destination.number ||
        pr.head.sha !== run.sha ||
        pr.base.ref !== pull.pr.baseRefName,
    ) ||
    (latest.event === 'push' && sourceId !== repoId) ||
    latest.status !== 'completed' ||
    (latest.conclusion !== 'failure' && latest.conclusion !== 'timed_out')
  )
    throw new ActionError('stale')
  if (latest.event !== 'pull_request' && latest.event !== 'push') throw new ActionError('blocked')
  const created = Date.parse(latest.created_at)
  const runExpiry = created + 30 * 24 * 60 * 60 * 1000
  if (!Number.isFinite(created) || created > Date.now() || Date.now() >= runExpiry)
    throw new ActionError('expired')
  return {
    repoId,
    sourceId,
    policy: { latest, role, baseName: pull.pr.baseRefName },
    rerunJobs: jobs,
    runExpiry,
    plan: { ...destination, kind: 'rerun', run, failed },
  }
}
