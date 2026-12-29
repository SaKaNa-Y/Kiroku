import type {
  Attempt,
  Block,
  ChecksOutput,
  ChecksRequest,
  Job,
  Progress,
  RunRef,
  Step,
} from '../../../shared/checks'

type LocalRequest<T> = T extends { reader: string } ? Omit<T, 'reader'> : never
export type Request = LocalRequest<ChecksRequest>
export type Call = (request: Request) => Promise<ChecksOutput>
export type Issue = Extract<ChecksOutput, { kind: 'error' }>['reason']
export type LogTab = { view: string; run: RunRef; job: Job; step: Step; manual: boolean }
export type Excerpt = {
  mode: 'nearby' | 'compact' | 'group'
  radius: number
  before: number
  after: number
}
export const nearby: Excerpt = { mode: 'nearby', radius: 5, before: 0, after: 0 }

export function focusLine(data: Progress, selection?: number) {
  return (
    selection ??
    data.errors[0]?.start ??
    (data.phase === 'complete' ? Math.max(1, data.lines - 9) : 1)
  )
}

export function focusedRange(
  data: Progress,
  line: number,
  view: Excerpt,
  full: boolean,
  tail: boolean,
): Block {
  if (full) return { start: line, end: Math.min(data.lines, line + 199) }
  const group =
    view.mode === 'group' && data.groups.find((item) => item.start <= line && item.end >= line)
  const block = data.errors.find((item) => item.start === line)
  const radius = view.mode === 'compact' || group || tail ? 0 : view.radius
  const start = group ? group.start : line
  const end = group ? group.end : tail ? data.lines : (block?.end ?? line)
  return {
    start: Math.max(1, start - radius - view.before),
    end: Math.min(data.lines, end + radius + view.after),
  }
}

function sameJob(job: Job, other: Job) {
  return (
    job.name === other.name &&
    job.labels.length > 0 &&
    job.labels.length === other.labels.length &&
    job.labels.every((label, i) => label === other.labels[i])
  )
}

export function compareJob(previous: Attempt, current: Attempt, job: Job) {
  if (
    previous.run.id !== current.run.id ||
    previous.run.sha !== current.run.sha ||
    previous.run.attempt >= current.run.attempt ||
    !job.labels.length ||
    previous.partial ||
    current.partial
  )
    return 'unknown'
  const matches = (other: Job) => sameJob(job, other)
  if (previous.jobs.filter(matches).length !== 1) return 'unknown'
  const candidates = current.jobs.filter(matches)
  if (candidates.length === 1) return candidates[0].state
  // An unfinished listing does not prove omission. Same-name variants can
  // represent another matrix entry or have incomplete runner metadata.
  if (
    (current.state !== 'passed' && current.state !== 'failed') ||
    !current.jobs.length ||
    !previous.jobs.some((prior) => sameJob(prior, current.jobs[0])) ||
    current.jobs.some((other) => other.name === job.name)
  )
    return 'unknown'
  return 'omitted'
}

export function sameStep(tab: LogTab, run: RunRef, job: Job, step: Step) {
  return (
    tab.run.id === run.id &&
    tab.run.sha === run.sha &&
    tab.run.attempt === run.attempt &&
    tab.job.id === job.id &&
    tab.step.number === step.number
  )
}

export async function invoke(version: string, request: ChecksRequest): Promise<ChecksOutput> {
  const result = await window.kiroku.githubChecks({ version, request }).catch(() => undefined)
  if (!result) return { kind: 'error', reason: 'unavailable' }
  if (result.status === 'ok') return result.data
  return {
    kind: 'error',
    reason: result.error.code === 'ACCESS_DENIED' ? 'account' : 'unavailable',
  }
}
