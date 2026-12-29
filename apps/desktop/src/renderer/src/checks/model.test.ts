import { expect, it } from 'vitest'
import type { Attempt, Job, Progress } from '../../../shared/checks'
import { compareJob, focusLine, focusedRange, nearby, sameStep } from './model'

const progress: Progress = {
  kind: 'progress',
  phase: 'reading',
  storage: 'temporary',
  bytes: 1024,
  cumulative: 1024,
  first: 1,
  lines: 32,
  errors: [{ start: 15, end: 18 }],
  groups: [{ name: 'Walk', start: 11, end: 20 }],
  truncated: false,
  verifying: false,
}
const first: Job = {
  name: 'Test',
  id: 210,
  labels: ['macos'],
  state: 'failed',
  steps: [{ number: 3, name: 'Verify', completed: true, state: 'failed' }],
}
const previous: Attempt = {
  kind: 'attempt',
  run: { number: 428, id: 922, name: 'CI', attempt: 1, sha: 'a'.repeat(40) },
  state: 'failed',
  partial: false,
  jobs: [first, { ...first, id: 212, name: 'Lint' }],
}
const current: Attempt = {
  ...previous,
  run: { ...previous.run, attempt: 2 },
  state: 'passed',
  jobs: [{ ...first, id: 221, state: 'passed' }],
}

it('centers five lines around the complete block and expands only the chosen side', () => {
  expect(focusLine(progress)).toBe(15)
  expect(focusedRange(progress, 15, nearby, false, false)).toEqual({ start: 10, end: 23 })
  expect(focusedRange(progress, 15, { ...nearby, before: 10 }, false, false)).toEqual({
    start: 1,
    end: 23,
  })
  expect(focusedRange(progress, 15, { ...nearby, after: 10 }, false, false)).toEqual({
    start: 10,
    end: 32,
  })
  expect(focusedRange(progress, 15, { ...nearby, mode: 'compact' }, false, false)).toEqual({
    start: 15,
    end: 18,
  })
  expect(focusedRange(progress, 15, { ...nearby, mode: 'group' }, false, false)).toEqual({
    start: 11,
    end: 20,
  })
  expect(
    focusedRange({ ...progress, groups: [] }, 15, { ...nearby, mode: 'group' }, false, false),
  ).toEqual({ start: 10, end: 23 })
})

it('keeps a manual position on a later error and identifies the tail only at confirmed EOF', () => {
  const before = { ...progress, errors: [] }
  expect(focusLine(before)).toBe(1)
  expect(focusLine(progress, 7)).toBe(7)
  expect(focusLine({ ...before, phase: 'complete' })).toBe(23)
  expect(focusedRange(before, 23, nearby, false, true)).toEqual({ start: 23, end: 32 })
  expect(focusLine({ ...before, phase: 'interrupted' })).toBe(1)
  expect(focusLine({ ...before, phase: 'complete', lines: 7 })).toBe(1)
})

it('keeps job results apart from omitted, ambiguous and unknown cases', () => {
  expect(compareJob(previous, current, first)).toBe('passed')
  const lint = previous.jobs[1]
  expect(compareJob(previous, current, lint)).toBe('omitted')
  for (const modified of [
    { ...current, state: 'running' as const },
    { ...current, state: 'cancelled' as const },
    { ...current, jobs: [] },
    { ...current, jobs: [{ ...first, name: 'Other' }] },
  ])
    expect(compareJob(previous, modified, lint)).toBe('unknown')
  expect(compareJob(previous, { ...current, partial: true }, lint)).toBe('unknown')
  expect(compareJob(previous, { ...current, jobs: [...current.jobs, first] }, first)).toBe(
    'unknown',
  )
  expect(compareJob(previous, { ...current, jobs: [{ ...first, labels: ['linux'] }] }, first)).toBe(
    'unknown',
  )
  expect(
    compareJob(previous, { ...current, run: { ...current.run, sha: 'b'.repeat(40) } }, first),
  ).toBe('unknown')
  const step = first.steps[0]
  const tab = { view: 't', job: first, run: previous.run, step, manual: false }
  expect(sameStep(tab, previous.run, first, step)).toBe(true)
  expect(sameStep(tab, current.run, first, step)).toBe(false)
})
