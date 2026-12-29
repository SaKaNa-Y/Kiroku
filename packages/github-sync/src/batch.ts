import { threadKey } from 'forges'
import type { SyncError, TargetRef, TargetResult } from '#src/index'

export type Outcome = TargetResult & { ref: TargetRef }
type Deliver = (key: string, result?: Outcome) => void

interface Lookup {
  ref: TargetRef
  consumers: Set<Deliver>
}

type Dispatch = (
  refs: TargetRef[],
  signal: AbortSignal,
  limit: (retryAt?: Date) => void,
) => Promise<ReadonlyMap<string, Outcome>>

const batchSize = 50

// A client owns one FIFO and one active request. Check the allowance between requests.
export function createBatcher(
  recheck: (signal: AbortSignal) => Promise<() => boolean> | undefined,
  dispatch: Dispatch,
  backoffOnLimit = false,
  cooldown = { until: 0 },
) {
  const gates = new WeakMap<Deliver, () => boolean>()
  const pending = new Map<string, Lookup>()
  let active:
    | {
        controller: AbortController
        jobs: Lookup[]
        checks: Set<Promise<void>>
        deferred: Map<() => void, () => boolean>
      }
    | undefined
  let scheduled = false
  let consecutiveLimits = 0

  function schedule() {
    if (scheduled || active || !pending.size) return
    scheduled = true
    queueMicrotask(() => {
      scheduled = false
      void drain()
    })
  }

  // A 401 replay can switch the active request to a waiting caller's credential.
  function joinReplays(deferred: Map<() => void, () => boolean>) {
    for (const [join, sameCredential] of deferred) {
      if (!sameCredential()) continue
      deferred.delete(join)
      join()
    }
  }

  function cancelUnused(reason?: unknown) {
    if (active) joinReplays(active.deferred)
    if (!active || active.checks.size || active.jobs.some((job) => job.consumers.size)) return
    const { controller, jobs, deferred } = active
    active = undefined
    for (const job of jobs) pending.delete(threadKey(job.ref))
    controller.abort(reason)
    for (const resume of deferred.keys()) resume()
    schedule()
  }

  function finish(key: string, job: Lookup, result?: Outcome) {
    pending.delete(key)
    for (const deliver of job.consumers)
      deliver(key, job.consumers.size > 1 ? structuredClone(result) : result)
  }

  function block() {
    for (const [key, job] of pending) {
      const error: SyncError = { code: 'rate_limited', message: 'GitHub rate limit reached.' }
      if (cooldown.until > Date.now()) error.retryAt = new Date(cooldown.until)
      finish(key, job, { ref: job.ref, ok: false, error })
    }
  }

  function allowed(deliver: Deliver) {
    try {
      return gates.get(deliver)?.() ?? true
    } catch {
      // A failed allowance check must not strand other callers in the queue.
      return false
    }
  }

  async function drain() {
    if (!pending.size) return
    if (cooldown.until > Date.now()) return block()
    const batch = new Map<string, Lookup>()
    for (const [key, job] of pending) {
      if (![...job.consumers].some(allowed)) {
        finish(key, job, {
          ref: job.ref,
          ok: false,
          error: { code: 'budget_deferred', message: 'Waiting for the background allowance.' },
        })
        continue
      }
      batch.set(key, job)
      if (batch.size === batchSize) break
    }
    if (!batch.size) return
    const controller = new AbortController()
    const jobs = [...batch.values()]
    const checks = new Set<Promise<void>>()
    const deferred = new Map<() => void, () => boolean>()
    active = { controller, jobs, checks, deferred }
    let limited = false
    let fallback = 0
    function limit(retryAt?: Date) {
      if (controller.signal.aborted) return
      limited = true
      if (retryAt && retryAt.getTime() > Date.now()) {
        cooldown.until = Math.max(cooldown.until, retryAt.getTime())
      } else if (backoffOnLimit) {
        fallback ||= Date.now() + 60000 * 2 ** Math.min(consecutiveLimits, 5)
        cooldown.until = Math.max(cooldown.until, fallback)
      }
    }
    const results = await dispatch(
      jobs.map((job) => job.ref),
      controller.signal,
      limit,
    )
    // Let callers finish verifying their access before releasing the shared jobs.
    while (checks.size) await Promise.all(checks)
    if (controller.signal.aborted) return
    joinReplays(deferred)
    for (const [key, job] of batch) {
      const result = results.get(key)
      if (
        result &&
        !result.ok &&
        result.error.code === 'rate_limited' &&
        result.error.rateLimitResource !== 'core'
      ) {
        limit(result.error.retryAt)
        if (fallback) result.error.retryAt = new Date(cooldown.until)
      }
      finish(key, job, result)
    }
    active = undefined
    for (const join of deferred.keys()) join()
    consecutiveLimits = fallback ? consecutiveLimits + 1 : 0
    if (limited) block()
    else schedule()
  }

  return (targets: Map<string, TargetRef>, signal?: AbortSignal, canDispatch?: () => boolean) =>
    new Promise<Map<string, Outcome>>((resolve, reject) => {
      const results = new Map<string, Outcome>()
      function deliver(key: string, result?: Outcome) {
        if (result) results.set(key, result)
        targets.delete(key)
        if (!targets.size) {
          signal?.removeEventListener('abort', abort)
          resolve(results)
        }
      }
      if (canDispatch) gates.set(deliver, canDispatch)
      let reservation: Promise<void> | undefined
      function abort() {
        reject(signal?.reason)
        if (reservation) active?.checks.delete(reservation)
        active?.deferred.delete(join)
        for (const key of targets.keys()) {
          const job = pending.get(key)
          if (!job) continue
          job.consumers.delete(deliver)
          if (!job.consumers.size && !active?.jobs.includes(job)) pending.delete(key)
        }
        cancelUnused(signal?.reason)
      }
      function join() {
        if (signal?.aborted) return
        for (const [key, ref] of targets) {
          const job = pending.get(key) ?? { ref, consumers: new Set<Deliver>() }
          job.consumers.add(deliver)
          pending.set(key, job)
        }
        schedule()
      }
      if (!targets.size) return resolve(results)
      signal?.addEventListener('abort', abort, { once: true })
      const batch = active
      if (!batch || !batch.jobs.some((job) => targets.has(threadKey(job.ref)))) return join()
      const check = recheck(batch.controller.signal)
      if (!check) return join()
      // A pending verification keeps the transport alive without granting access.
      reservation = check.then(
        (sameCredential) => {
          batch.checks.delete(reservation!)
          if (signal?.aborted) return
          if (sameCredential()) join()
          else {
            batch.deferred.set(join, sameCredential)
            cancelUnused()
          }
        },
        (error) => {
          batch.checks.delete(reservation!)
          signal?.removeEventListener('abort', abort)
          reject(error)
          cancelUnused()
        },
      )
      batch.checks.add(reservation)
    })
}
