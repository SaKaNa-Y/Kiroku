import type { Account } from './accounts'

export const hour = 60 * 60_000
const retries = [30_000, 120_000, 300_000]

export type VerificationPlan = { due: number; retry: number; exhausted: boolean }

export function nextVerification(
  account: Account,
  manual: boolean,
  previous?: VerificationPlan,
): VerificationPlan {
  const now = Date.now()
  const normal = { due: now + hour, retry: 0, exhausted: false }
  if (account.status === 'rate-limited')
    return {
      ...normal,
      due: account.retryAt && account.retryAt > now ? account.retryAt : now + 60_000,
    }
  if (account.status !== 'unreachable' && account.status !== 'unavailable') return normal
  const retry = previous?.retry ?? 0
  if (manual && previous && retry > 0) return previous
  const exhausted = previous?.exhausted || retry >= retries.length
  if (!manual && retry < retries.length)
    return { due: now + retries[retry], retry: retry + 1, exhausted }
  return { ...normal, exhausted }
}
