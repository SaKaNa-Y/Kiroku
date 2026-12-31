import type { Attempt, Build, Reading } from '../../../shared/bridge'

// A missing build ID belongs to one result only. Two checks on the same
// date, or links to the same report, do not identify a shared build.
function attemptKey(attempt: Attempt) {
  return attempt.build ?? 'line:' + attempt.line
}

export function historyFor(reading: Reading, head?: string, selected?: string) {
  const options = new Map<string, Build | Attempt>()
  const cases = [...reading.cases, ...(reading.previous?.cases ?? [])]
  for (const build of [...reading.builds, ...(reading.previous?.builds ?? [])])
    options.set(build.id, build)
  if (head) options.set(head, { id: head, label: head.slice('commit:'.length) })
  for (const row of cases)
    for (const attempt of row.attempts)
      if (!attempt.build) options.set(attemptKey(attempt), attempt)

  const build = selected && options.has(selected) ? selected : options.keys().next().value
  const rows = cases.flatMap((row, index) => {
    const attempts = row.attempts.filter((a) => attemptKey(a) === build)
    const reuses = row.reuses.filter((reuse) => reuse.target === build)
    const reuseGaps = row.reuseGaps?.filter((gap) => gap.target === build)
    if (!attempts.length && !reuses.length && !reuseGaps?.length) return []
    return [
      {
        row: {
          ...row,
          attempts,
          reuses,
          reuseGaps,
          reviewHold: attempts.some((a) => a.reviewHold),
        },
        former: index >= reading.cases.length,
      },
    ]
  })
  return { options, build, rows }
}
