import * as z from 'zod/mini'
import type { NotificationRuns, RunRef } from '../../shared/checks'
import type { InboxThread } from '../../shared/inbox'
import { GitHubFailure, type GitHubSession } from '../github-session'

const positive = z.int().check(z.positive())
const oid = z.string().check(z.regex(/^[a-f0-9]{40}$/))
const repository = z.object({ full_name: z.string() })
const workflow = z.object({
  id: positive,
  name: z.nullish(z.string()),
  head_sha: oid,
  run_number: positive,
  run_attempt: positive,
  check_suite_id: z.optional(positive),
  url: z.optional(z.string()),
  repository,
  pull_requests: z.optional(z.array(z.unknown())),
})
const pull = z.object({ number: positive, url: z.string() })
const page = z.object({
  total_count: z.int().check(z.nonnegative()),
  workflow_runs: z.array(z.unknown()).check(z.maxLength(100)),
})

function candidate(repo: string, raw: unknown) {
  const result = workflow.safeParse(raw)
  if (!result.success) return
  const {
    id,
    name,
    head_sha,
    run_number,
    run_attempt,
    check_suite_id,
    repository,
    url,
    pull_requests,
  } = result.data
  const api = 'https://api.github.com/repos/' + repo.toLowerCase()
  if (
    repository.full_name.toLowerCase() !== repo.toLowerCase() ||
    (url !== undefined && url.toLowerCase() !== api + '/actions/runs/' + id)
  )
    return
  const associated = pull_requests?.length === 1 && pull.safeParse(pull_requests[0])
  const number =
    associated &&
    associated.success &&
    associated.data.url.toLowerCase() === api + '/pulls/' + associated.data.number
      ? associated.data.number
      : undefined
  const run: RunRef = {
    id,
    name: name?.slice(0, 256) ?? '',
    sha: head_sha,
    number: run_number,
    attempt: run_attempt,
  }
  return { run, pull: number, suite: check_suite_id }
}

// Rollup contexts can omit older workflows on the same SHA. GitHub caps a
// filtered Actions search at 1,000 results, independently of PR pagination.
export async function listRuns(
  session: GitHubSession,
  repo: string,
  filter: { sha: string } | { suite: number },
) {
  const query = 'sha' in filter ? 'head_sha=' + filter.sha : 'check_suite_id=' + filter.suite
  const runs: RunRef[] = []
  const seen = new Set<number>()
  let partial = false
  let total: number | undefined
  let pull: number | undefined
  for (let i = 1; i <= 10; i++) {
    const path = '/repos/' + repo + '/actions/runs?' + query + '&per_page=100&page=' + i
    const raw = await session.read(path).catch((error) => {
      if (i === 1 || (error instanceof GitHubFailure && error.status > 0 && error.status < 500))
        throw error
    })
    const result = page.safeParse(raw)
    if (!result.success) break
    const { total_count, workflow_runs } = result.data
    total ??= total_count
    partial ||= total !== total_count
    for (const row of workflow_runs) {
      const item = candidate(repo, row)
      if (
        !item ||
        seen.has(item.run.id) ||
        ('sha' in filter ? item.run.sha !== filter.sha : item.suite !== filter.suite)
      ) {
        partial = true
        continue
      }
      seen.add(item.run.id)
      runs.push(item.run)
      pull = item.pull
    }
    if (runs.length >= total || workflow_runs.length < 100) {
      partial ||= runs.length !== total || runs.length >= 1000
      return { runs, partial, pull: runs.length === 1 && !partial ? pull : undefined }
    }
  }
  return { runs, partial: true }
}

export async function notificationRuns(
  session: GitHubSession,
  thread: InboxThread,
): Promise<NotificationRuns> {
  const { ciDestination: target, repo } = thread
  const base = '/repos/' + repo
  try {
    if (target?.kind === 'actions/runs') {
      const match = candidate(repo, await session.read(base + '/actions/runs/' + target.id))
      if (match && match.run.id === target.id) {
        return {
          kind: 'notification',
          runs: [match.run],
          partial: false,
          actionsPage: true,
          pull: match.pull,
          // A run's run_attempt describes the latest attempt at read time.
          // Only a numbered destination can identify the original one.
          attempt:
            target.attempt && target.attempt <= match.run.attempt ? target.attempt : undefined,
        }
      }
    } else if (target?.kind === 'check-suites') {
      const result = await listRuns(session, repo, { suite: target.id })
      if (result.runs.length) return { kind: 'notification', ...result, actionsPage: true }
    }
  } catch (error) {
    if (!(error instanceof GitHubFailure) || ![403, 404, 410].includes(error.status)) throw error
  }
  const response = repository.safeParse(await session.read(base))
  const actionsPage =
    response.success && response.data.full_name.toLowerCase() === repo.toLowerCase()
  return { kind: 'notification', runs: [], partial: true, actionsPage }
}
