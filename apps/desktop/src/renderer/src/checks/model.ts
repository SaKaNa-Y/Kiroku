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
  groupStart?: number
}
export const nearby: Excerpt = { mode: 'nearby', radius: 5, before: 0, after: 0 }

export function focusLine(data: Progress, selection?: number) {
  return (
    selection ??
    data.errors[0]?.start ??
    (data.phase === 'complete' ? Math.max(1, data.lines - 9) : 1)
  )
}

export function retryLine(fromStart: boolean, choice: number | undefined, previous?: number) {
  return fromStart ? 1 : (choice ?? previous)
}

export function selectedGroup(data: Progress, line: number, start?: number) {
  return data.groups.find(
    (item) =>
      item.start <= line && item.end >= line && (start === undefined || start === item.start),
  )
}

export function focusedRange(
  data: Progress,
  line: number,
  view: Excerpt,
  full: boolean,
  tail: boolean,
): Block {
  if (full) return { start: 1, end: data.lines }
  const group = view.mode === 'group' && selectedGroup(data, line, view.groupStart)
  const block = data.errors.find((item) => item.start === line)
  const radius = view.mode === 'compact' || group || tail ? 0 : view.radius
  const start = group ? group.start : line
  const end = group ? group.end : tail ? data.lines : (block?.end ?? line)
  return {
    start: Math.max(1, start - radius - view.before),
    end: Math.min(data.lines, end + radius + view.after),
  }
}

export type Page = { line: number; direction: 'earlier' | 'later' | 'expand' }

// Keep the previous passage when it fits. When the text budget splits a
// ten-line extension, guarantee that its nearest line is on the new page.
export function extendAt(edge: number, side: 'earlier' | 'later'): Page {
  return { line: edge + (side === 'earlier' ? -1 : 1), direction: 'expand' }
}

// The excerpt describes what is open. Only page through the part that
// fits in one reply. Anchor subsequent pages at the last visible edge
// so that a shorter byte-limited page cannot skip a line.
export function pageRange(
  range: Block,
  selected: number,
  first: number,
  page?: Page,
  keepSelection = false,
) {
  // The rolling buffer can move while a long group or full step is open.
  // Keep the passage already displayed until the reader chooses to continue.
  const requested = page?.line ?? selected
  if (keepSelection && requested < first) return { start: requested, focus: requested, count: 0 }
  const lower = Math.max(first, range.start)
  const upper = range.end
  if (lower > upper) return { start: lower, count: 0, focus: lower }
  const focus = Math.max(lower, Math.min(page?.line ?? selected, upper))
  const limit = page?.direction === 'earlier' ? focus : upper
  const start =
    page?.direction === 'later' ? focus : Math.max(lower, Math.min(focus - 99, limit - 199))
  return { start, count: Math.min(200, limit - start + 1), focus }
}

export function needsRefresh(run: RunRef, chosen: number | undefined, loaded: Attempt | undefined) {
  if (chosen !== undefined && chosen !== run.attempt) return false
  return !loaded || loaded.partial || loaded.state === 'running' || loaded.state === 'unknown'
}

export function jobLabel(job: Job) {
  return [job.name, job.labels.join(', '), '#' + job.id].filter(Boolean).join(' · ')
}

// The main process sorts runner labels. Job IDs identify one execution only.
function jobKey(job: Job) {
  return job.name && job.labels.length ? JSON.stringify([job.name, job.labels]) : ''
}

function uniqueJobs(jobs: Job[]) {
  const index = new Map<string, Job | undefined>()
  for (const job of jobs) {
    const key = jobKey(job)
    index.set(key, key && !index.has(key) ? job : undefined)
  }
  return index
}

export function initialJob(
  result: Attempt,
  source: Attempt | undefined,
  name: string,
  id?: number,
) {
  if (id !== undefined && result.jobs.some((job) => job.id === id)) return id
  if (
    !source ||
    result.partial ||
    source.partial ||
    source.run.id !== result.run.id ||
    source.run.sha !== result.run.sha
  )
    return
  const matches = source.jobs.filter((job) =>
    id === undefined ? job.name === name : job.id === id,
  )
  if (matches.length !== 1) return
  if (source.run.attempt === result.run.attempt) return matches[0].id
  const key = jobKey(matches[0])
  if (uniqueJobs(source.jobs).get(key)) return uniqueJobs(result.jobs).get(key)?.id
}

export function compareJobs(previous: Attempt, current: Attempt) {
  const comparable =
    previous.run.id === current.run.id &&
    previous.run.sha === current.run.sha &&
    previous.run.attempt < current.run.attempt &&
    !previous.partial &&
    !current.partial
  const before = uniqueJobs(previous.jobs)
  const after = uniqueJobs(current.jobs)
  // An extra or renamed job can also explain a missing name. Check the entire
  // listing before describing any job as absent from a partial rerun.
  const subset =
    comparable &&
    (current.state === 'passed' || current.state === 'failed') &&
    current.jobs.length > 0 &&
    current.jobs.length < previous.jobs.length &&
    current.jobs.every((job) => before.get(jobKey(job)) && after.get(jobKey(job)))
  const names = new Set(current.jobs.map((job) => job.name))
  return previous.jobs.map((job): { job: Job; state: Job['state'] | 'omitted' } => {
    const key = jobKey(job)
    if (!comparable || !before.get(key)) return { job, state: 'unknown' }
    const match = after.get(key)
    return {
      job,
      state: match?.state ?? (subset && !names.has(job.name) ? 'omitted' : 'unknown'),
    }
  })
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
