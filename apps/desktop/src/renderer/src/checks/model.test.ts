import { expect, it } from 'vitest'
import type { Attempt, Job, Progress } from '../../../shared/checks'
import {
  compareJobs,
  focusLine,
  focusedRange,
  initialJob,
  jobLabel,
  nearby,
  needsRefresh,
  extendAt,
  pageRange,
  retryLine,
  sameStep,
  selectedGroup,
} from './model'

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

function compareJob(before: Attempt, after: Attempt, job: Job) {
  return compareJobs(before, after).find((item) => item.job.id === job.id)?.state
}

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

it('only reports omissions for a complete, unambiguous subset in either order', () => {
  const lint = previous.jobs[1]
  const build = { ...first, id: 214, name: 'Build' }
  const before = { ...previous, jobs: [...previous.jobs, build] }
  const test = current.jobs[0]
  const rebuilt = { ...build, id: 224 }
  for (const other of [
    { ...rebuilt, name: 'Build 2' },
    { ...rebuilt, labels: [] },
    { ...rebuilt, labels: ['linux'] },
    { ...test, id: 225 },
  ]) {
    for (const jobs of [
      [test, other],
      [other, test],
    ]) {
      expect(compareJob(before, { ...current, jobs }, lint)).toBe('unknown')
    }
  }
  for (const jobs of [
    [test, rebuilt],
    [rebuilt, test],
  ]) {
    expect(compareJob(before, { ...current, jobs }, lint)).toBe('omitted')
  }
  const renamed = { ...lint, name: 'Lint 2', id: 226 }
  expect(compareJob(previous, { ...current, jobs: [test, renamed] }, lint)).toBe('unknown')
})

it('requires an exact ID or an unambiguous job before showing its steps', () => {
  const linux = { ...first, id: 223, labels: ['linux'] }
  const duplicate = { ...first, id: 224 }
  const variants = { ...current, jobs: [linux, ...current.jobs] }
  expect(initialJob(variants, variants, first.name, 221)).toBe(221)
  expect(initialJob(variants, variants, first.name)).toBeUndefined()
  expect(initialJob(variants, variants, first.name, 999)).toBeUndefined()
  expect(initialJob(current, current, first.name)).toBe(221)
  expect(initialJob(current, current, 'Lint')).toBeUndefined()
  expect(initialJob(variants, previous, first.name, first.id)).toBe(221)
  expect(initialJob(previous, variants, first.name, 221)).toBe(first.id)
  expect(initialJob(previous, variants, first.name, linux.id)).toBeUndefined()
  expect(initialJob(current, previous, 'Lint', 212)).toBeUndefined()
  expect(initialJob(current, undefined, first.name, first.id)).toBeUndefined()
  const ambiguous = { ...variants, jobs: [...variants.jobs, duplicate] }
  expect(initialJob(ambiguous, previous, first.name, first.id)).toBeUndefined()
  expect(initialJob(previous, ambiguous, first.name, 221)).toBeUndefined()
  expect(initialJob({ ...current, partial: true }, previous, first.name, first.id)).toBeUndefined()
  expect(jobLabel(linux)).toBe('Test · linux · #223')
  expect(jobLabel(duplicate)).toBe('Test · macos · #224')
  expect(jobLabel({ ...first, labels: [] })).toBe('Test · #210')
})

it('starts an explicit reread at line one while retry keeps the last chosen position', () => {
  const complete = { ...progress, phase: 'complete' as const }
  expect(focusLine(complete, retryLine(true, 24, 15))).toBe(1)
  expect(focusLine({ ...complete, errors: [] }, retryLine(true, 24, 15))).toBe(1)
  expect(focusLine(complete, retryLine(false, 24, 15))).toBe(24)
  expect(focusLine(complete, retryLine(false, undefined, 15))).toBe(15)
  expect(focusLine(complete, retryLine(false, undefined))).toBe(15)
  expect(focusLine({ ...complete, errors: [] }, retryLine(false, undefined))).toBe(23)
})

it('pages inside an explicit group around the selected error and starts adjacent pages at the actual clipped edges', () => {
  const group = { name: 'Tests', start: 1, end: 451 }
  const data = {
    ...progress,
    lines: 500,
    groups: [group, { name: 'Other', start: 452, end: 500 }],
    errors: [{ start: 299, end: 303 }],
  }
  const excerpt = { ...nearby, mode: 'group' as const }
  const range = focusedRange(data, 299, excerpt, false, false)
  expect(range).toEqual({ start: 1, end: 451 })
  expect(pageRange(range, 299, 1)).toEqual({ start: 200, count: 200, focus: 299 })
  expect(pageRange(range, 299, 1, { direction: 'earlier', line: 295 })).toEqual({
    start: 96,
    count: 200,
    focus: 295,
  })
  expect(pageRange(range, 299, 1, { direction: 'later', line: 303 })).toEqual({
    start: 303,
    count: 149,
    focus: 303,
  })
  expect(pageRange(range, 299, 284)).toEqual({ start: 284, count: 168, focus: 299 })
  expect(selectedGroup(data, 452, 452)?.name).toBe('Other')
  expect(focusedRange(data, 452, { ...excerpt, groupStart: 452 }, false, false)).toEqual({
    start: 452,
    end: 500,
  })
  expect(focusedRange(data, 299, { ...nearby, before: 260, after: 200 }, false, false)).toEqual({
    start: 34,
    end: 500,
  })
  expect(pageRange(focusedRange(progress, 15, nearby, true, false), 15, 1)).toEqual({
    start: 1,
    count: 32,
    focus: 15,
  })
})

it('refreshes the current attempt after the reader selects it again and leaves earlier attempts in place', () => {
  const pending = { ...current, state: 'running' as const }
  expect(needsRefresh(current.run, undefined, pending)).toBe(true)
  expect(needsRefresh(current.run, 1, pending)).toBe(false)
  expect(needsRefresh(current.run, 2, pending)).toBe(true)
  expect(needsRefresh(current.run, 2, current)).toBe(false)
  expect(needsRefresh(current.run, 2, { ...current, partial: true })).toBe(true)
})

it('anchors extensions at the adjacent line when ten long rows cannot fit in one page', () => {
  const down = pageRange({ start: 45, end: 65 }, 50, 1, extendAt(55, 'later'))
  const up = pageRange({ start: 35, end: 55 }, 50, 1, extendAt(45, 'earlier'))
  expect(down).toEqual({ start: 45, count: 21, focus: 56 })
  expect(up).toEqual({ start: 35, count: 21, focus: 44 })
})

it('keeps an evicted selection visible in a full step or group while the memory window advances', () => {
  const step = { start: 1, end: 620 }
  expect(pageRange(step, 50, 109, undefined, true)).toEqual({ start: 50, count: 0, focus: 50 })
  expect(pageRange(step, 50, 109, { direction: 'later', line: 120 }, true)).toMatchObject({
    start: 120,
    focus: 120,
  })
  expect(pageRange(step, 50, 109)).toMatchObject({ start: 109, focus: 109 })
})
