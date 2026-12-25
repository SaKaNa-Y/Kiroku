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
export function createBatcher(recheck: () => Promise<void> | undefined, dispatch: Dispatch) {
  const pending = new Map<string, Lookup>()
  let active: { controller: AbortController; jobs: Lookup[] } | undefined
  let scheduled = false
  let blockedUntil = 0

  function schedule() {
    if (scheduled || active || !pending.size) return
    scheduled = true
    queueMicrotask(() => {
      scheduled = false
      void drain()
    })
  }

  function finish(key: string, job: Lookup, result?: Outcome) {
    pending.delete(key)
    for (const deliver of job.consumers)
      deliver(key, job.consumers.size > 1 ? structuredClone(result) : result)
  }

  function block() {
    for (const [key, job] of pending) {
      const error: SyncError = { code: 'rate_limited', message: 'GitHub rate limit reached.' }
      if (blockedUntil > Date.now()) error.retryAt = new Date(blockedUntil)
      finish(key, job, { ref: job.ref, ok: false, error })
    }
  }

  async function drain() {
    if (!pending.size) return
    if (blockedUntil > Date.now()) return block()
    const batch = new Map<string, Lookup>()
    for (const [key, job] of pending) {
      batch.set(key, job)
      if (batch.size === batchSize) break
    }
    const controller = new AbortController()
    const jobs = [...batch.values()]
    active = { controller, jobs }
    let limited = false
    function limit(retryAt?: Date) {
      if (controller.signal.aborted) return
      limited = true
      if (retryAt && retryAt.getTime() > blockedUntil) blockedUntil = retryAt.getTime()
    }
    const results = await dispatch(
      jobs.map((job) => job.ref),
      controller.signal,
      limit,
    )
    if (controller.signal.aborted) return
    for (const [key, job] of batch) {
      const result = results.get(key)
      if (result && !result.ok && result.error.code === 'rate_limited') limit(result.error.retryAt)
      finish(key, job, result)
    }
    active = undefined
    if (limited) block()
    else schedule()
  }

  return (targets: Map<string, TargetRef>, signal?: AbortSignal) =>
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
      function abort() {
        reject(signal?.reason)
        for (const key of targets.keys()) {
          const job = pending.get(key)
          if (!job) continue
          job.consumers.delete(deliver)
          if (!job.consumers.size && !active?.jobs.includes(job)) pending.delete(key)
        }
        if (active && active.jobs.every((job) => !job.consumers.size)) {
          const { controller, jobs } = active
          active = undefined
          for (const job of jobs) pending.delete(threadKey(job.ref))
          controller.abort(signal?.reason)
          schedule()
        }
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
      const check = active?.jobs.some((job) => targets.has(threadKey(job.ref))) && recheck()
      if (!check) return join()
      check.then(join, (error) => {
        signal?.removeEventListener('abort', abort)
        reject(error)
      })
    })
}
