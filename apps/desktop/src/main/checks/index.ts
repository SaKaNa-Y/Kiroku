import { lstat, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import writeFileAtomic from 'write-file-atomic'
import type {
  Attempt,
  ChecksOutput,
  ChecksRequest,
  ChecksOverview,
  RunRef,
} from '../../shared/checks'
import { GitHubFailure, type GitHubSession } from '../github-session'
import { LogPool } from './body'
import { AccessDenied } from '../work-access'
import {
  JobDenied,
  attempt,
  history,
  overview,
  sourceFile,
  stepStream,
  verifiedStepPath,
  type Target,
  type HistoryState,
} from './metadata'
import { Transfer } from './transfer'
import { listRuns, notificationRuns } from './runs'
import { notificationForChecks } from '../inbox'

const pool = new LogPool()

async function preference(session: GitHubSession, value?: boolean) {
  const path = join(session.directory, 'log-storage.json')
  if (value !== undefined) {
    await writeFileAtomic(path, JSON.stringify({ version: 1, memoryOnly: value }), { mode: 0o600 })
    return value
  }
  try {
    const file = await lstat(path)
    if (!file.isFile() || file.size > 128) return true
    const saved = JSON.parse(await readFile(path, 'utf8'))
    return !(saved?.version === 1 && saved.memoryOnly === false)
  } catch (error) {
    // A damaged or inaccessible preference must not silently enable disk use.
    return (error as NodeJS.ErrnoException)?.code !== 'ENOENT'
  }
}

interface OpenStep {
  key: string
  run: RunRef
  job: number
  step: number
  transfer: Transfer
  readers: number
  ready: boolean
}

class Reader {
  target: Target
  readonly revisions = new Set<string>()
  currentOverview?: ChecksOverview
  history?: HistoryState
  paging = 0
  notification?: {
    thread: string
    activity: string
    actionsPage: boolean
    runs: RunRef[]
    restricted?: boolean
  }
  readonly snapshots = new Map<string, ChecksOverview>()
  readonly runs = new Map<number, RunRef>()
  readonly attempts = new Map<string, Attempt>()
  readonly views = new Map<string, OpenStep>()
  readonly unconfirmed = new Map<string, object>()
  readonly pending = new Map<string, { run: RunRef; job: number }>()
  readonly loading = new Map<string, object>()
  generation = 0
  constructor(
    target: Target,
    readonly openedAt: number,
  ) {
    this.target = target
  }

  authorized(session: GitHubSession) {
    const origin = this.notification
    return !origin || !!notificationForChecks(session, origin.thread, origin.activity)
  }

  remember(data: ChecksOverview) {
    this.revisions.add(data.sha)
    this.snapshots.set(data.sha, data)
    if (this.snapshots.size > 8) this.snapshots.delete(this.snapshots.keys().next().value!)
    for (const { run } of data.checks) if (run) this.rememberRun(run)
  }

  rememberRun(run: RunRef) {
    const prior = this.runs.get(run.id)
    if (!prior || (prior.sha === run.sha && run.attempt > prior.attempt)) this.runs.set(run.id, run)
  }

  run(id: number, attempt: number) {
    const ref = this.runs.get(id)
    if (!ref || attempt > ref.attempt) throw new GitHubFailure(409)
    return { ...ref, attempt }
  }
}

// Nothing is keyed by a renderer-supplied handle alone. The host owns this
// lifetime and ends it on frame replacement or credential retirement.
class Scope {
  readonly readers = new Map<string, Reader>()
  readonly open = new Map<string, OpenStep>()
  private readonly totals = new Map<string, number>()
  readonly version: string
  constructor(session: GitHubSession) {
    this.version = session.account.version
    session.lifetime.addEventListener(
      'abort',
      () => {
        for (const id of this.readers.keys()) void this.release(id)
        this.totals.clear()
      },
      { once: true },
    )
  }

  async close(reader: Reader, view: string) {
    reader.pending.delete(view)
    reader.unconfirmed.delete(view)
    const step = reader.views.get(view)
    if (!step) return
    reader.views.delete(view)
    if (--step.readers) return
    this.open.delete(step.key)
    this.totals.set(step.key, step.transfer.progress().cumulative)
    if (this.totals.size > 128) this.totals.delete(this.totals.keys().next().value!)
    await step.transfer.close()
  }

  async release(id: string) {
    const reader = this.readers.get(id)
    if (!reader) return
    this.readers.delete(id)
    reader.pending.clear()
    await Promise.all([...reader.views.keys()].map((view) => this.close(reader, view)))
  }

  // A PR denial withdraws all data learned through the PR. Runs confirmed
  // separately through the Inbox keep their own attempts and open steps.
  async retainNotification(reader: Reader, runs: RunRef[]) {
    reader.target = { repo: reader.target.repo }
    reader.generation++
    reader.paging++
    reader.history = undefined
    reader.currentOverview = undefined
    reader.snapshots.clear()
    reader.revisions.clear()
    reader.runs.clear()
    for (const run of runs) reader.rememberRun(run)
    const keep = (run: RunRef) => {
      const known = reader.runs.get(run.id)
      return (
        known &&
        known.sha === run.sha &&
        known.number === run.number &&
        known.attempt >= run.attempt
      )
    }
    for (const [key, value] of reader.attempts) if (!keep(value.run)) reader.attempts.delete(key)
    for (const [key, value] of reader.pending) if (!keep(value.run)) reader.pending.delete(key)
    const closes = []
    for (const [view, step] of reader.views)
      if (!keep(step.run)) closes.push(this.close(reader, view))
    await Promise.all(closes)
  }

  async revokeJob(run: RunRef, job: number) {
    const key = run.id + '/' + run.attempt
    const closes = []
    for (const reader of this.readers.values()) {
      reader.loading.delete(key)
      const snapshot = reader.attempts.get(key)
      if (snapshot) {
        const jobs = snapshot.jobs.filter((item) => item.id !== job)
        if (jobs.length) reader.attempts.set(key, { ...snapshot, partial: true, jobs })
        else reader.attempts.delete(key)
      }
      for (const [view, entry] of reader.pending)
        if (entry.job === job && entry.run.id === run.id) reader.pending.delete(view)
      for (const [view, entry] of reader.views)
        if (entry.job === job && entry.run.id === run.id) closes.push(this.close(reader, view))
    }
    await Promise.all(closes)
  }

  async revoke(run: RunRef, selected?: OpenStep) {
    const closes = []
    for (const reader of this.readers.values()) {
      if (!selected) {
        reader.loading.delete(run.id + '/' + run.attempt)
        reader.attempts.delete(run.id + '/' + run.attempt)
        for (const [view, entry] of reader.pending)
          if (entry.run.id === run.id && entry.run.attempt === run.attempt)
            reader.pending.delete(view)
      }
      for (const [view, step] of reader.views) {
        if (
          selected ? step === selected : step.run.id === run.id && step.run.attempt === run.attempt
        )
          closes.push(this.close(reader, view))
      }
    }
    await Promise.all(closes)
  }

  async verify(session: GitHubSession, reader: Reader, view: string, step: OpenStep) {
    const { run, job } = step
    const ticket = {}
    reader.unconfirmed.set(view, ticket)
    try {
      const path = await verifiedStepPath(session, reader.target, run, job, step.step)
      if (reader.views.get(view) !== step) throw new GitHubFailure(409)
      await session.verifyLog(path)
    } catch (error) {
      if (reader.views.get(view) === step && accessChanged(error)) await this.revoke(run, step)
      throw error
    }
    // A newer check owns this view. A stale success is not a denial.
    if (reader.unconfirmed.get(view) !== ticket) throw new GitHubFailure(0)
    reader.unconfirmed.delete(view)
  }

  async start(
    session: GitHubSession,
    reader: Reader,
    request: Extract<ChecksRequest, { kind: 'open' }>,
  ): Promise<ChecksOutput> {
    const { view, job, step } = request
    const run = reader.run(request.run, request.attempt)
    const verified = reader.attempts.get(run.id + '/' + run.attempt)
    if (
      !verified?.jobs
        .find((item) => item.id === job)
        ?.steps.some((item) => item.number === step && item.completed)
    )
      throw new GitHubFailure(409)
    if (
      reader.views.has(view) ||
      reader.pending.has(view) ||
      reader.views.size + reader.pending.size >= 8
    )
      return { kind: 'error', reason: 'busy' }
    const ticket = { run, job }
    reader.pending.set(view, ticket)
    try {
      const memoryOnly = await preference(session)
      if (reader.pending.get(view) !== ticket || !session.current()) throw new GitHubFailure(409)
      const key = [reader.target.repo.toLowerCase(), run.sha, run.id, run.attempt, job, step].join(
        '/',
      )
      const existing = this.open.get(key)
      if (existing) {
        if (!existing.ready) return { kind: 'error', reason: 'busy' }
        existing.readers++
        reader.views.set(view, existing)
        try {
          await this.verify(session, reader, view, existing)
          const result = await existing.transfer.serial(async () => existing.transfer.progress())
          if (reader.views.get(view) !== existing) throw new GitHubFailure(409)
          return result
        } catch (error) {
          await this.close(reader, view)
          throw error
        }
      }
      const body = pool.allocate(memoryOnly)
      if (!body) return { kind: 'error', reason: 'busy' }
      const transfer = new Transfer(body, pool.limits, memoryOnly, this.totals.get(key))
      const opened = { key, run, job, step, transfer, readers: 1, ready: false }
      this.open.set(key, opened)
      reader.views.set(view, opened)
      try {
        const result = await transfer.serial(() =>
          transfer.begin((signal) => stepStream(session, reader.target, run, job, step, signal)),
        )
        opened.ready = true
        return result
      } catch (error) {
        await this.close(reader, view)
        throw error
      }
    } finally {
      if (reader.pending.get(view) === ticket) reader.pending.delete(view)
    }
  }
}

const scopes = new WeakMap<AbortSignal, Scope>()

export async function denyChecks(
  lifetime: AbortSignal,
  denied: AccessDenied['scope'],
  order?: number,
) {
  const scope = scopes.get(lifetime)
  if (!scope) return
  const waits = []
  for (const [id, reader] of scope.readers) {
    const { target, openedAt, notification } = reader
    if (order !== undefined && openedAt > order) continue
    if (target.repo.toLowerCase() !== denied.repo.toLowerCase()) continue
    if (denied.number !== undefined && target.number !== denied.number) continue
    if (denied.number !== undefined && notification) {
      notification.restricted = true
      waits.push(scope.retainNotification(reader, notification.runs))
    } else waits.push(scope.release(id))
  }
  await Promise.all(waits)
}
export function verifiedRun(
  session: GitHubSession,
  reader: string,
  runId: number,
  attempt: number,
  forRerun = false,
) {
  const scope = scopes.get(session.lifetime)
  if (
    !session.current() ||
    session.lifetime.aborted ||
    session.account.state !== 'connected' ||
    scope?.version !== session.account.version
  )
    return
  const active = scope.readers.get(reader)
  const data = active?.attempts.get(runId + '/' + attempt)
  if (!active || !data || active.notification || !active.target.number) return
  // Keep historical reads available, but revoke rerun eligibility as soon
  // as this reader observes a different head, a newer attempt or lost jobs.
  if (forRerun) {
    const current = active.currentOverview
    if (
      !current ||
      data.partial ||
      data.state !== 'failed' ||
      current.sha !== data.run.sha ||
      active.runs.get(runId)?.attempt !== attempt ||
      !current.checks.some(
        ({ run, state }) => run?.id === runId && run.attempt === attempt && state === 'failed',
      )
    )
      return
  }
  // The caller must check the latest GitHub state again before any write.
  return { repo: active.target.repo, number: active.target.number, run: data.run, jobs: data.jobs }
}

type OpenExternal = (url: string) => Promise<void>

async function dispatch(
  scope: Scope,
  session: GitHubSession,
  reader: Reader,
  request: Exclude<ChecksRequest, { kind: 'preference' | 'release' }>,
  openExternal?: OpenExternal,
): Promise<ChecksOutput> {
  const { target } = reader
  switch (request.kind) {
    case 'notification': {
      const item = notificationForChecks(session, request.thread, request.activity)
      if (!item || item.repo !== target.repo || reader.notification?.activity !== request.activity)
        throw new GitHubFailure(409)
      const generation = ++reader.generation
      const result = await notificationRuns(session, item)
      if (reader.generation !== generation || !reader.authorized(session))
        throw new GitHubFailure(409)
      reader.notification.actionsPage = result.actionsPage
      if (reader.notification.restricted) delete result.pull
      if (reader.notification.runs.length) await scope.retainNotification(reader, result.runs)
      reader.notification.runs = result.runs
      reader.target.number = result.pull
      for (const run of result.runs) reader.rememberRun(run)
      return result
    }
    case 'overview':
    case 'revision': {
      if (!target.number) throw new GitHubFailure(409)
      const revision = request.kind === 'revision' ? request.sha : undefined
      if (revision && !reader.revisions.has(revision)) throw new GitHubFailure(409)
      const generation = revision ? undefined : ++reader.generation
      const data = await overview(session, target, revision)
      if (
        reader.target !== target ||
        (generation !== undefined && generation !== reader.generation)
      )
        throw new GitHubFailure(409)
      if (generation !== undefined) reader.currentOverview = data
      reader.remember(data)
      return data
    }
    case 'history': {
      const previous = request.earlier ? reader.history : undefined
      if (!target.number || (request.earlier && !previous?.cursor)) throw new GitHubFailure(409)
      const page = ++reader.paging
      const result = await history(session, target, previous)
      if (page !== reader.paging) throw new GitHubFailure(409)
      reader.history = result
      for (const sha of result.data.commits) reader.revisions.add(sha)
      if (result.data.changed) reader.currentOverview = undefined
      return result.data
    }
    case 'runs': {
      if (!reader.revisions.has(request.sha)) throw new GitHubFailure(409)
      const { runs, partial } = await listRuns(session, target.repo, { sha: request.sha })
      if (reader.target !== target) throw new GitHubFailure(409)
      for (const run of runs) reader.rememberRun(run)
      return { kind: 'runs', sha: request.sha, runs, partial }
    }
    case 'attempt': {
      const run = reader.run(request.run, request.attempt)
      const key = run.id + '/' + run.attempt
      const ticket = {}
      reader.loading.set(key, ticket)
      try {
        const data = await attempt(session, target, run)
        // A superseded read establishes nothing about the other jobs'
        // permissions. Leave their open tabs and positions alone.
        if (reader.loading.get(key) !== ticket) return { kind: 'done' }
        const current = reader.run(run.id, run.attempt)
        if (current.sha !== run.sha || current.number !== run.number) throw new GitHubFailure(409)
        reader.attempts.set(key, data)
        if (reader.attempts.size > 12) reader.attempts.delete(reader.attempts.keys().next().value!)
        return data
      } catch (error) {
        if (accessChanged(error)) await scope.revoke(run)
        throw error
      } finally {
        if (reader.loading.get(key) === ticket) reader.loading.delete(key)
      }
    }
    case 'actionsPage':
    case 'browser':
    case 'source': {
      let url: string | undefined
      if (request.kind === 'actionsPage') {
        if (reader.notification?.actionsPage) url = 'https://github.com/' + target.repo + '/actions'
      } else if (request.kind === 'browser') {
        const run = reader.run(request.run, request.attempt)
        url =
          'https://github.com/' +
          target.repo +
          '/actions/runs/' +
          run.id +
          '/attempts/' +
          run.attempt
      } else {
        const note = reader.snapshots
          .get(request.sha)
          ?.checks.find((check) => check.id === request.check)?.annotations[request.index]
        if (note?.path !== request.path || note.line !== request.line)
          return { kind: 'error', reason: 'source' }
        const file = await sourceFile(session, target, request.sha, note)
        if (!file || reader.target !== target) return { kind: 'error', reason: 'source' }
        if (!request.browse) return file.preview
        url = file.url
      }
      if (!url || !openExternal) return { kind: 'error', reason: 'source' }
      if (
        !session.current() ||
        session.lifetime.aborted ||
        scope.readers.get(request.reader) !== reader
      )
        throw new GitHubFailure(401)
      await openExternal(url)
      return { kind: 'done' }
    }
    case 'open':
      return scope.start(session, reader, request)
    case 'close':
      await scope.close(reader, request.view)
      return { kind: 'done' }
  }
  const step = reader.views.get(request.view)
  if (!step) throw new GitHubFailure(409)
  const { transfer, run, job } = step
  if (request.kind === 'verify') {
    await scope.verify(session, reader, request.view, step)
    return { kind: 'done' }
  }
  const readable = () =>
    reader.views.get(request.view) === step && !reader.unconfirmed.has(request.view)
  if (!readable()) throw new GitHubFailure(409)
  if (request.kind === 'cancel') return transfer.cancel()
  const result = await transfer
    .serial<ChecksOutput>(async () => {
      if (!readable()) throw new GitHubFailure(409)
      switch (request.kind) {
        case 'advance':
          return transfer.advance(request.approve === true, session.signal)
        case 'rows':
          return transfer.index.rows(request.start, request.count, session.signal, request.focus)
        case 'find':
          return transfer.index.find(request.query, request.start, session.signal)
        case 'retry':
          return transfer.begin(
            (signal) => stepStream(session, target, run, job, step.step, signal),
            request.fromStart,
          )
      }
    })
    .catch(async (error) => {
      // If the step can no longer be verified, invalidate every lease of
      // this body without removing the still-authorized check summary.
      if (request.kind === 'retry' && reader.views.get(request.view) === step) {
        if (accessChanged(error)) await scope.revoke(run, step)
        else reader.unconfirmed.set(request.view, {})
      }
      throw error
    })
  if (!readable()) throw new GitHubFailure(409)
  return result
}

function accessChanged(error: unknown) {
  return error instanceof GitHubFailure && [403, 404, 409, 410].includes(error.status)
}

export async function runChecks(
  session: GitHubSession,
  request: ChecksRequest,
  openExternal?: OpenExternal,
): Promise<ChecksOutput> {
  const denied = { kind: 'error', reason: 'account' } as const
  if (!session.current() || session.lifetime.aborted || session.account.state !== 'connected')
    return denied
  let scope = scopes.get(session.lifetime)
  if (!scope) {
    scope = new Scope(session)
    scopes.set(session.lifetime, scope)
  }
  if (scope.version !== session.account.version) return denied
  try {
    if (request.kind === 'preference')
      return { kind: 'preference', memoryOnly: await preference(session, request.memoryOnly) }
    const id = request.reader
    if (request.kind === 'release') {
      await scope.release(id)
      return { kind: 'done' }
    }
    let reader = scope.readers.get(id)
    if (request.kind === 'overview') {
      if (reader?.notification?.restricted) return { kind: 'error', reason: 'access' }
      if (
        reader &&
        (reader.target.repo !== request.repo || reader.target.number !== request.number)
      )
        return denied
      if (!reader) {
        if (scope.readers.size >= 8) return { kind: 'error', reason: 'busy' }
        reader = new Reader({ repo: request.repo, number: request.number }, session.readOrder ?? 0)
        scope.readers.set(id, reader)
      }
    }
    if (request.kind === 'notification') {
      const item = notificationForChecks(session, request.thread, request.activity)
      if (!item || (reader && reader.notification?.activity !== request.activity)) return denied
      if (!reader) {
        if (scope.readers.size >= 8) return { kind: 'error', reason: 'busy' }
        reader = new Reader({ repo: item.repo }, session.readOrder ?? 0)
        reader.notification = {
          thread: request.thread,
          activity: request.activity,
          actionsPage: false,
          runs: [],
        }
        scope.readers.set(id, reader)
      }
    }
    if (!reader) return denied
    if (!reader.authorized(session)) {
      await scope.release(id)
      return denied
    }
    const result = await dispatch(scope, session, reader, request, openExternal)
    if (!session.current() || session.lifetime.aborted || scope.readers.get(id) !== reader)
      return denied
    if (!reader.authorized(session)) {
      await scope.release(id)
      return denied
    }
    return result
  } catch (error) {
    if (!session.current() || session.lifetime.aborted) return denied
    if (error instanceof JobDenied) {
      await scope.revokeJob(error.run, error.job)
      return { kind: 'error', reason: 'access', revokedJob: error.job }
    }
    if (error instanceof AccessDenied) {
      const reader = request.kind === 'preference' ? undefined : scope.readers.get(request.reader)
      const revoked = denyChecks(session.lifetime, error.scope)
      session.denied?.(error.scope)
      await revoked
      if (
        error.scope.number !== undefined &&
        reader?.notification?.restricted &&
        reader.authorized(session)
      )
        return { kind: 'error', reason: 'access' }
      return denied
    }
    const status = error instanceof GitHubFailure ? error.status : 0
    if (status === 429) return { kind: 'error', reason: 'limited' }
    if (
      request.kind !== 'preference' &&
      (status === 401 ||
        ((status === 403 || status === 404) &&
          (request.kind === 'overview' ||
            request.kind === 'notification' ||
            request.kind === 'history' ||
            request.kind === 'revision')))
    ) {
      await scope.release(request.reader)
      return denied
    }
    if (
      (request.kind === 'open' || request.kind === 'retry' || request.kind === 'verify') &&
      status === 410
    )
      return { kind: 'error', reason: 'expired' }
    if (request.kind === 'source' && status === 404) return { kind: 'error', reason: 'source' }
    if (
      (request.kind === 'retry' || request.kind === 'verify' || request.kind === 'attempt') &&
      accessChanged(error)
    )
      return { kind: 'error', reason: 'access' }
    return { kind: 'error', reason: status === 403 ? 'access' : 'unavailable' }
  }
}
