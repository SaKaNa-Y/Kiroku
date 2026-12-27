import { defaultRetryDelays } from '#src/sync-retry'

type Commit = { type: 'status' | 'archive'; sha: string }
type Outcome = { status: string; commits: readonly Commit[] }
type Cancelled = { status: 'cancelled'; scope: 'caller' | 'sync'; commits: Commit[] }

export interface RoundRequest {
  /** Changes with the working copy, account, destination or permissions. */
  authorization: string
  /** Omit for a full round. */
  targets?: readonly string[]
  signal?: AbortSignal
}

export interface ScheduledRound extends RoundRequest {
  signal: AbortSignal
  automatic: boolean
  retryDelays: readonly number[]
  verified(commit: Commit): void
}

type Release = () => void | Promise<void>

export interface SchedulerHost<Result, Snapshot, Preview> {
  /** Hold continuous ownership until released. Undefined means another owner. */
  acquire(id: string): Promise<Release | undefined>
  authorization(id: string): string | undefined
  /** Absolute time including shared limits. Omit while ineligible. */
  due(id: string): number | undefined
  /** Revalidate access, persist the next deadline before returning and report verified commits. */
  run(id: string, round: ScheduledRound): Promise<Result>
  snapshot(id: string): Snapshot
  /** Verify access and the current preview ID before returning any file contents. */
  preview?(id: string, previewId: string): Promise<Preview | undefined>
  /** A background round can cover fewer targets than an explicit refresh. */
  automaticTargets?(id: string): readonly string[] | undefined
  retryDelays?: readonly number[]
  onError?(id: string, error: unknown): void
}

interface Job<Result> {
  authorization: string
  targets?: readonly string[]
  controller: AbortController
  automatic: boolean
  commits: Commit[]
  consumers: Set<(outcome: Result | Cancelled | PromiseLike<never>) => void>
}

function job<Result>(authorization: string, targets?: readonly string[]): Job<Result> {
  return {
    authorization,
    targets,
    controller: new AbortController(),
    automatic: false,
    commits: [],
    consumers: new Set(),
  }
}

function covers<Result>(active: Job<Result>, request: RoundRequest) {
  if (active.controller.signal.aborted || active.authorization !== request.authorization)
    return false
  const targets = active.targets
  return !targets || request.targets?.every((target) => targets.includes(target))
}

function cancelled(scope: Cancelled['scope'], commits: Commit[] = []): Cancelled {
  return { status: 'cancelled', scope, commits: [...commits] }
}

export class SyncScheduler<Result extends Outcome, Snapshot, Preview = never> {
  private readonly host: SchedulerHost<Result, Snapshot, Preview>
  private readonly delays: readonly number[]
  private readonly observers = new Map<string | undefined, Set<(id: string) => void>>()
  private readonly queues = new Map<string, Job<Result>[]>()
  private readonly owners = new Map<string, Promise<Release | undefined>>()
  private readonly enabled = new Set<string>()
  private readonly failed = new Set<string>()
  private paused = false
  private timer?: ReturnType<typeof setTimeout>

  constructor(host: SchedulerHost<Result, Snapshot, Preview>) {
    this.host = host
    const delays = host.retryDelays ?? defaultRetryDelays
    if (delays.some((delay) => !Number.isSafeInteger(delay) || delay < 0))
      throw new RangeError('Invalid retry delay')
    this.delays = Object.freeze([...delays])
  }

  getSnapshot(id: string) {
    return this.host.snapshot(id)
  }

  async getPreview(id: string, previewId: string) {
    const authorization = this.host.authorization(id)
    if (authorization === undefined) return
    const preview = await this.host.preview?.(id, previewId)
    if (authorization === this.host.authorization(id)) return preview
  }

  subscribe(id: string | undefined, listener: (changed: string) => void) {
    const listeners = this.observers.get(id) ?? new Set<(id: string) => void>()
    this.observers.set(id, listeners)
    listeners.add(listener)
    return () => {
      if (listeners.delete(listener) && !listeners.size) this.observers.delete(id)
    }
  }

  /** Notify this collection's observers. A budget change can affect other deadlines. */
  invalidate(id?: string) {
    if (id !== undefined) this.failed.delete(id)
    this.arm()
    if (id !== undefined) this.notify(id)
  }

  private notify(id: string) {
    for (const listener of [
      ...(this.observers.get(id) ?? []),
      ...(this.observers.get(undefined) ?? []),
    ]) {
      try {
        listener(id)
      } catch (error) {
        this.host.onError?.(id, error)
      }
    }
  }

  async start(id: string) {
    const ownership = this.owners.get(id) ?? this.host.acquire(id)
    this.owners.set(id, ownership)
    try {
      const release = await ownership
      if (!release || ownership !== this.owners.get(id)) return false
      this.enabled.add(id)
      this.arm()
      return true
    } finally {
      if (!this.enabled.has(id) && ownership === this.owners.get(id)) this.owners.delete(id)
    }
  }

  async stop(id: string) {
    const ownership = this.owners.get(id)
    this.owners.delete(id)
    this.enabled.delete(id)
    this.failed.delete(id)
    const active = this.queues.get(id)?.[0]
    if (active?.automatic) {
      active.automatic = false
      if (!active.consumers.size) active.controller.abort()
    }
    this.arm()
    // start() reports acquisition errors. Only a successfully acquired lock needs releasing.
    const release = await ownership?.catch(() => undefined)
    await release?.()
  }

  pause() {
    this.paused = true
    this.arm()
  }

  resume() {
    this.paused = false
    this.arm()
  }

  private schedule(id: string) {
    const authorization = this.host.authorization(id)
    if (authorization === undefined || this.failed.has(id)) return
    const active = this.queues.get(id)?.[0]
    if (active?.automatic) return
    const due = this.host.due(id)
    if (due === undefined || !Number.isFinite(due)) return
    const targets = this.host.automaticTargets?.(id)
    if (active && !covers(active, { authorization, targets })) return
    return { due, authorization, targets, active }
  }

  private arm() {
    clearTimeout(this.timer)
    if (this.paused) return
    let earliest = Infinity
    for (const id of this.enabled) {
      const schedule = this.schedule(id)
      if (schedule) earliest = Math.min(earliest, schedule.due)
    }
    if (earliest === Infinity) return
    // Node clamps delays outside the signed 32-bit range to one millisecond.
    this.timer = setTimeout(
      () => this.wake(),
      Math.min(2 ** 31 - 1, Math.max(0, earliest - Date.now())),
    )
  }

  private wake() {
    for (const id of this.enabled) {
      if (this.paused) return
      const schedule = this.schedule(id)
      if (!schedule || schedule.due > Date.now()) continue
      const { active, authorization, targets } = schedule
      if (active) {
        active.automatic = true
        continue
      }
      const automatic = job<Result>(authorization, targets?.slice())
      automatic.automatic = true
      this.queues.set(id, [automatic])
      void this.execute(id, automatic)
    }
    this.arm()
  }

  request(id: string, request: RoundRequest): Promise<Result | Cancelled> {
    if (request.signal?.aborted) return Promise.resolve(cancelled('caller'))
    if (this.host.authorization(id) !== request.authorization)
      return Promise.reject(new Error('access-changed'))
    const queue = this.queues.get(id) ?? []
    const targets = request.targets && [...new Set(request.targets)].sort()
    const existing = queue.find(
      (item, index) =>
        covers(item, request) && (!index || item.targets?.length === targets?.length),
    )
    const round = existing ?? job<Result>(request.authorization, targets)
    if (!existing) {
      queue.push(round)
      this.queues.set(id, queue)
    }
    const result = new Promise<Result | Cancelled>((resolve) => {
      const finish = (outcome: Result | Cancelled | PromiseLike<never>) => {
        request.signal?.removeEventListener('abort', abort)
        round.consumers.delete(finish)
        resolve(outcome)
      }
      const abort = () => {
        if (round.automatic || round.consumers.size > 1) {
          finish(cancelled('caller', round.commits))
        } else if (queue[0] !== round) {
          queue.splice(queue.indexOf(round), 1)
          finish(cancelled('sync'))
        } else {
          // Wait for the actual outcome. An in-progress commit can still succeed.
          round.controller.abort()
        }
      }
      round.consumers.add(finish)
      request.signal?.addEventListener('abort', abort, { once: true })
    })
    if (!existing && queue.length === 1) void this.execute(id, round)
    return result
  }

  private async execute(id: string, round: Job<Result>) {
    try {
      if (this.host.authorization(id) !== round.authorization) throw new Error('access-changed')
      const result = await this.host.run(id, {
        authorization: round.authorization,
        targets: round.targets,
        get automatic() {
          return round.automatic
        },
        signal: round.controller.signal,
        retryDelays: this.delays,
        verified: (commit) => round.commits.push(commit),
      })
      // A full manual sync can replace the expired deadline after a host failure.
      if (
        this.failed.has(id) &&
        !round.targets &&
        this.host.authorization(id) === round.authorization &&
        (this.host.due(id) ?? 0) > Date.now()
      )
        this.failed.delete(id)
      for (const finish of round.consumers)
        finish(result.status === 'cancelled' ? { ...result, scope: 'sync' } : result)
    } catch (error) {
      for (const finish of round.consumers) finish(Promise.reject(error))
      if (round.automatic) {
        // Unexpected host errors have no retry guidance. Wait for a fresh schedule.
        this.failed.add(id)
        this.host.onError?.(id, error)
      }
    } finally {
      const queue = this.queues.get(id)!
      queue.shift()
      if (!queue.length) this.queues.delete(id)
      else void this.execute(id, queue[0])
      this.arm()
      this.notify(id)
    }
  }
}
