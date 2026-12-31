import { expect, it } from 'vitest'
import type { Attempt, Reading, VerificationCase } from '../../../shared/bridge'
import { historyFor } from './history'

it('shows every retry on one build and keeps unidentified runs separate from each other and the head', () => {
  const attempt = (line: number, build?: string): Attempt => ({
    line,
    build,
    day: '2026-02-16',
    phase: 'patch',
    status: 'passed',
    text: 'Run',
    reviewHold: false,
    dispositions: [],
  })
  const target = 'local:b'
  const head = 'commit:demo/transit@' + 'a'.repeat(40)
  const row: VerificationCase = {
    line: 8,
    text: 'Check the boundary',
    id: 'walk',
    decisionId: 'walk-now',
    attempts: [attempt(11), attempt(13), attempt(15, target), attempt(17, target)],
    reviewHold: false,
    reuses: [],
  }
  const reading: Reading = {
    cases: [row],
    builds: [{ id: target, label: 'B' }],
    currentBuild: target,
    previous: {
      cases: [{ ...row, decisionId: 'walk-before', line: 4, attempts: [attempt(7, target)] }],
      builds: [],
    },
    implementation: [],
    nextActions: [],
  }
  const history = historyFor(reading, head)
  expect(history.build).toBe(target)
  expect(history.rows).toMatchObject([
    { former: false, row: { decisionId: 'walk-now', attempts: [{ line: 15 }, { line: 17 }] } },
    { former: true, row: { decisionId: 'walk-before', attempts: [{ line: 7 }] } },
  ])
  expect(historyFor(reading, head, head).rows).toEqual([])
  const unknown = [...history.options.keys()].filter((id) => id !== target && id !== head)
  expect(
    unknown.map((id) => historyFor(reading, head, id).rows[0].row.attempts.map((a) => a.line)),
  ).toEqual([[11], [13]])
  expect(historyFor(reading, target).options.size).toBe(3)
  expect(historyFor(reading, target, head).build).toBe(target)
})
