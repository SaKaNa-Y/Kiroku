import { expect, it } from 'vitest'
import { formatHistory } from '../shared/diagnostics'
import { Diagnostics } from './diagnostics'

it('groups consecutive events only and keeps private report fields out of history and preview', () => {
  const history = new Diagnostics('1.0')
  const marker = 'fixture Project title /Users/test/secret.md token=fictional at stack.ts:2'
  const fail = () =>
    history.observe('openEvidence', { status: 'error', error: { code: 'EVIDENCE_MISSING' } })
  fail()
  fail()
  const frozen = history.snapshot('read')
  history.observe('openCollection', {
    status: 'error',
    error: {
      code: 'IMPORT_FAILED',
      report: {
        root: marker,
        diagnostics: [{ file: marker, code: 'MISSING_RECORD', projectId: marker }],
        ignored: [],
      },
    },
  })
  fail()
  history.observe('openCollection', { status: 'canceled' })
  history.observe('listRecords', { status: 'ok', data: [] })
  const latest = history.snapshot('read')
  expect(latest.groups).toEqual([
    { code: 'EVIDENCE_MISSING', repeats: 1 },
    { code: 'IMPORT_FAILED', repeats: 1 },
    { code: 'EVIDENCE_MISSING', repeats: 2 },
  ])
  expect(JSON.stringify(latest)).not.toContain('fixture')
  expect(formatHistory(latest)).not.toContain('fixture')
  expect(formatHistory(frozen)).not.toContain('IMPORT_FAILED')
  expect(formatHistory(frozen)).toContain('evidence / EVIDENCE_MISSING ×2\n  action: refresh')
  expect(new Diagnostics('1.0').snapshot('read').groups).toEqual([])
})
it('retains only the newest 100 groups until cleared', () => {
  const history = new Diagnostics('1.0')
  history.record('SAVE_FAILED')
  for (let i = 0; i < 50; i++) {
    history.record('WATCH_FAILED')
    history.record('CONNECTION_FAILED')
  }
  const { groups } = history.snapshot('read')
  expect(groups).toHaveLength(100)
  expect(groups.some(({ code }) => code === 'SAVE_FAILED')).toBe(false)
  history.snapshot('clear')
  expect(history.snapshot('read').groups).toEqual([])
})

it('keeps connection errors separate from folder and watcher failures', () => {
  const history = new Diagnostics('test')
  history.observe('openCollection', { status: 'error', error: { code: 'SAVE_FAILED' } })
  history.observe('resumeCollection', { status: 'error', error: { code: 'SAVE_FAILED' } })
  history.observe('openCollection', {
    status: 'error',
    error: { code: 'IMPORT_FAILED', report: { root: 'test', diagnostics: [], ignored: [] } },
  })
  history.observeWatch(true)
  history.observeWatch(false)
  history.observeWatch()
  history.observeWatch('revoked')
  expect(formatHistory(history.snapshot('read')).split('\n').slice(2)).toEqual([
    'connections / SOURCE_REVOKED ×1',
    '  action: locate',
    'watch / WATCH_FAILED ×1',
    '  action: retry',
    'import / IMPORT_FAILED ×1',
    '  action: choose-folder',
    'connections / CONNECTION_FAILED ×2',
    '  action: retry',
  ])
})
