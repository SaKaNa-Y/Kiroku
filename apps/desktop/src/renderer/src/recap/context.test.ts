import { it, expect } from 'vitest'
import { prior, verification } from './context'
import type { Reading } from '../../../shared/bridge'
import type { PullFacts } from '@kiroku/github-sync/work'

it('matches only a resolved predecessor in the same scope', () => {
  const before = {
    id: 'route',
    day: '2026-01-01',
    choice: 'selected',
    line: 12,
    text: 'Earlier',
    effective: false,
    scope: 'map',
    replaces: undefined,
    by: undefined,
    predecessor: undefined,
  }
  const now = { ...before, id: 'reroute', line: 45, predecessor: 12, replaces: 'route' }
  expect(prior([before], now)).toBe(before)
  expect(prior([before], { ...now, scope: 'other' })).toBeUndefined()
  expect(prior([before], { ...now, predecessor: undefined })).toBeUndefined()
})
it('leaves a target unknown even with a historical pass and passing CI', () => {
  const head = 'b'.repeat(40)
  const item = { repo: 'example/Transit', pull: { head, checks: 'SUCCESS' } as PullFacts }
  const reading: Reading = {
    builds: [],
    implementation: [],
    nextActions: [],
    cases: [
      {
        id: 'five',
        line: 5,
        text: 'Five minutes',
        reviewHold: false,
        reuses: [],
        attempts: [
          {
            line: 26,
            text: 'OK',
            day: '2026-02-02',
            phase: 'patch',
            status: 'passed',
            build: 'commit:example/transit@' + head,
            dispositions: [],
            reviewHold: false,
          },
        ],
      },
    ],
  }
  expect(verification(reading, item)[0]).toMatchObject({
    head: 'passed',
    pending: true,
    result: 'unknown',
  })
  reading.currentBuild = 'local:preview'
  expect(verification(reading, { ...item, repo: 'other/transit' })[0]).toMatchObject({
    head: 'noCheck',
    pending: true,
    result: 'noCheck',
  })
  reading.currentBuild = 'commit:example/transit@' + head
  expect(verification(reading, item)[0]).toMatchObject({
    head: 'passed',
    pending: false,
    result: 'passed',
  })
})
