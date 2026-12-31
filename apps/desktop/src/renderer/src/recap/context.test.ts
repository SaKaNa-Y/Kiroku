import { it, expect } from 'vitest'
import { prior, related, verification } from './context'
import type { Reading } from '../../../shared/bridge'
import type { PullFacts } from '@kiroku/github-sync/work'

it('matches only a resolved predecessor in the same scope', () => {
  const before = {
    id: 'route',
    day: '2026-01-01',
    choice: 'selected',
    line: 12,
    end: 154,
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

it('groups each delivery ahead of a wait and preserves only unambiguous record choices across scans', () => {
  const item = { repo: 'sample/route', number: 4, pull: {} as PullFacts }
  const links = (viewId: string, sourceId = 'trips') =>
    related(
      {
        collection: { sourceId, label: 'Transit' },
        projects: [],
        recordLinks: ['reference', 'fix', 'reproduction', 'alternative'].map((role, line) => ({
          number: '008',
          projectId: 'route',
          recordRef: viewId + line,
          uuid: line ? 'id-' + line : undefined,
          archived: false,
          repo: item.repo,
          pull: true,
          target: 4,
          url: 'https://github.com/sample/route/pull/4',
          roles: [
            { role: 'wait', line: 1 },
            { role, line: 2 },
          ],
        })),
      },
      item,
    )
  const before = links('one')
  expect(before.map((r) => r.primary)).toEqual(['fix', 'alternative', 'reproduction', 'wait'])
  const next = links('two')
  expect(next[2].selection).toBe(before[2].selection)
  expect(next[2].recordRef).not.toBe(before[2].recordRef)
  expect(next[3].selection).not.toBe(before[3].selection)
  expect(links('two', 'other')[2].selection).not.toBe(before[2].selection)
})
