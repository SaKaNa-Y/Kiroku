import type { Attempt, VerificationCase } from '../bridge'

// Cases already belong to one record and one effective decision.
export function conflicts(attempts: Attempt[], target?: string) {
  const seen = new Map<string, string>()
  for (const { build, phase, conditions, status } of attempts) {
    if (!build || !conditions || (target && target !== build)) continue
    if (status !== 'passed' && status !== 'failed') continue
    const key = JSON.stringify([build, phase, conditions])
    if (seen.has(key) && seen.get(key) !== status) return true
    seen.set(key, status)
  }
  return false
}

export function statusFor(row: VerificationCase, target?: string) {
  if (conflicts(row.attempts, target)) return 'conflict'
  if (!target)
    return row.attempts.length === 1
      ? row.attempts[0].status
      : row.attempts.length
        ? 'unknown'
        : 'noCheck'
  const outcomes = new Set(row.attempts.filter((a) => a.build === target).map((a) => a.status))
  if (outcomes.size > 1) return 'unknown'
  if (outcomes.size === 1) return [...outcomes][0]
  return row.reuses.some((r) => r.target === target && !r.pending) ? 'reused' : 'noCheck'
}

export function progressFor(rows: VerificationCase[], target: string) {
  let passed = 0
  let reused = 0
  let failed = 0
  let conflict = 0
  for (const row of rows) {
    const status = statusFor(row, target)
    if (status === 'passed') passed++
    if (status === 'reused') reused++
    if (status === 'failed') failed++
    if (status === 'conflict') conflict++
  }
  return { passed, reused, failed, conflict }
}
