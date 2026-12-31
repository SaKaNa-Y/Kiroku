import type { Attempt, VerificationCase } from '../bridge'

// Cases already belong to one record and one effective decision.
export function comparisons(attempts: Attempt[], target?: string) {
  const groups = new Map<string, { first: Attempt; lines: number[] }>()
  for (const attempt of attempts) {
    const { build, phase, conditions, status } = attempt
    if (!build || !conditions || (target && target !== build)) continue
    if (status !== 'passed' && status !== 'failed') continue
    const key = JSON.stringify([build, phase, conditions])
    const group = groups.get(key)
    if (!group) groups.set(key, { first: attempt, lines: [] })
    else if (group.first.status !== status && !group.lines.length)
      group.lines.push(group.first.line, attempt.line)
  }
  return groups
}

export function conflicts(attempts: Attempt[], target?: string) {
  for (const group of comparisons(attempts, target).values()) if (group.lines.length) return true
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
