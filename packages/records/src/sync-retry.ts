export const defaultRetryDelays = Object.freeze([5000, 15000, 30000, 60000, 300000])

interface Timing {
  attempts: number
  retryDelays?: readonly number[]
  /** Earliest instant allowed by the provider, shared across affected collections. */
  retryAt?: number
  manual: boolean
  previous?: number
  interval?: number
  partial?: boolean
  now?: number
}

/** Use absolute deadlines so a restart or another caller cannot extend a wait. */
export function planNextSync(problems: readonly { reason: string }[], timing: Timing) {
  const {
    manual,
    attempts,
    previous,
    interval,
    retryDelays = defaultRetryDelays,
    now = Date.now(),
  } = timing
  const regular = interval === undefined ? undefined : now + interval
  const reasons = new Set(problems.map((item) => item.reason))
  const network = reasons.has('network_error') || reasons.has('timeout')
  const limited = reasons.has('rate_limited') || (timing.retryAt ?? 0) > now
  const deferred = reasons.has('budget_deferred')
  const busy = reasons.has('sync-busy')
  const success = !problems.length && !limited
  const delay = network ? retryDelays[attempts] : undefined
  const rapid = delay !== undefined
  const automatic = !manual && interval !== undefined
  const local = rapid ? now + delay : regular
  const provider = limited ? timing.retryAt : undefined
  const allowed =
    limited && provider !== undefined && !network
      ? provider
      : Math.max(provider ?? 0, local ?? 0) || undefined
  const retryable = limited || network || deferred || busy
  const reset = success && !timing.partial
  const next = reset ? regular : manual || timing.partial ? previous : allowed
  return {
    attempts: reset ? 0 : attempts + Number(automatic && rapid),
    next,
    retry: retryable
      ? { attempt: attempts, retryAt: allowed, scheduled: automatic && next !== undefined }
      : undefined,
  }
}
