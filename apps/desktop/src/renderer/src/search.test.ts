import { expect, it } from 'vitest'
import { searchRecords } from './search'

function record(number: string, title: string, body = '') {
  return {
    recordRef: number,
    number,
    title,
    assessment: 'confirmed' as const,
    type: 'finding' as const,
    decisionPending: false,
    reviewHold: false,
    lifecycle: 'active' as const,
    searchText: '# ' + title + '\n\n' + body,
  }
}

it('keeps conjunctions within one record and ranks the full phrase first', () => {
  const records = [
    record('002', 'scroll', 'restore the position'),
    record('003', 'position'),
    record('001', 'Agenda', 'restore scroll position'),
    record('004', 'scroll position', '恢复'),
  ]
  const ids = (query: string) => searchRecords(records, query).map((hit) => hit.record.number)
  expect(ids('scroll position')).toEqual(['004', '001', '002'])
  expect(ids('"scroll position"')).toEqual(['004', '001'])
  expect(ids('"scroll position" restore')).toEqual(['001'])
  expect(ids('"SCROLL position" 恢复')).toEqual(['004'])
  expect(ids('restore 恢复')).toEqual([])
  expect(ids('""')).toEqual(['002', '003', '001', '004'])
})

it('prioritizes unpadded record numbers while preserving literal results and ties', () => {
  const records = [
    record('160', 'See #60'),
    record('600', 'slow'),
    record('025', '60 seconds'),
    record('060', 'match'),
  ]
  const ids = (query: string) => searchRecords(records, query).map((hit) => hit.record.number)
  expect(ids('60')).toEqual(['060', '160', '025', '600'])
  expect(ids('0060')).toEqual(['060'])
  expect(ids('#60')).toEqual(['160'])
})

it('covers distinct terms before repeats and preserves dated and nested locations', () => {
  const item = record(
    '002',
    'Agenda jumps',
    '## Current summary\n\n- **Next action** Capture scroll\n\n## 2001-03-12\n\n- **Decision** monitor scroll\n  - **Case** restore position',
  )
  const [hit] = searchRecords([item], 'scroll position')
  expect(hit.excerpts.map(({ label, line }) => [label, line])).toEqual([
    ['Next action', 5],
    ['2001-03-12 · Case', 10],
    ['2001-03-12 · Decision', 9],
  ])
  expect(searchRecords([{ ...item, title: 'Scroll' }], 'scroll position')[0].excerpts[0].line).toBe(
    10,
  )
})

it('indexes visible Markdown and identifiers without searching hidden link targets', () => {
  const records = [record('001', 'Keyboard', '[全局快捷键设置](secret.md) **useScrollPosition**')]
  expect(searchRecords(records, '快捷键 SCROLL')[0].excerpts[0].text).toBe(
    '全局快捷键设置 useScrollPosition',
  )
  for (const term of ['secret', 'scrolx', '"scroll position"'])
    expect(searchRecords(records, term)).toEqual([])
})

it('ranks a summary above a repeated history match without reordering equal hits', () => {
  const records = [
    record('001', 'Example', '## 2000-01-02\n\nTest Test Test'),
    record('002', 'Example', '## Current summary\n\nTest'),
    record('003', 'Example', '## Current summary\n\nTest'),
  ]
  expect(searchRecords(records, 'TEST').map((hit) => hit.record.number)).toEqual([
    '002',
    '003',
    '001',
  ])
})
it('distinguishes two matching table cells on one source line', () => {
  const [hit] = searchRecords(
    [record('1', 'Example', '| A | B |\n| --- | --- |\n| train first | train second |')],
    'train',
  )
  expect(hit.excerpts).toHaveLength(2)
  expect(new Set(hit.excerpts.map((b) => b.column)).size).toBe(2)
})
