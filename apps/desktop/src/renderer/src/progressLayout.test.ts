import { afterEach, expect, it, vi } from 'vitest'
import {
  baseLayoutKey,
  changeColumn,
  defaults,
  effectiveColumns,
  fits,
  freeze,
  initialColumns,
  readLayout,
  readingOffset,
  reposition,
} from './progressLayout'

afterEach(() => vi.unstubAllGlobals())

it('suspends the inner freezes first, preserves Record and restores saved sides', () => {
  const left = freeze(initialColumns, 'progress', 'left')
  const both = freeze(freeze(left, 'pin', 'right'), 'verification', 'right')
  function frozen(width: number) {
    return effectiveColumns(both, width)
      .filter((c) => c.side !== 'center')
      .map((c) => c.field)
  }
  expect(frozen(820)).toEqual(['record', 'progress', 'verification', 'pin'])
  expect(frozen(734)).toEqual(['record', 'progress', 'pin'])
  expect(frozen(600)).toEqual(['record', 'pin'])
  expect(frozen(480)).toEqual(['record'])
  expect(frozen(410)).toEqual([])
  expect(frozen(820)).toEqual(['record', 'progress', 'verification', 'pin'])
  const more = changeColumn(both, 'delivery', { hidden: false })
  expect(fits(freeze(more, 'delivery', 'left'), 734)).toBe(false)
})

it('moves across boundaries and restores scrolling without changing column widths', () => {
  const left = reposition(initialColumns, 'progress', 'record', true)
  expect(left[1]).toMatchObject({ field: 'progress', side: 'left', width: defaults.progress })
  const center = reposition(left, 'progress', 'verification', false)
  expect(center).toEqual(initialColumns)
  expect(freeze(left, 'progress', 'center')).toEqual(center)
})

it('isolates All projects and overrides from project defaults and rejects broken saved data', () => {
  const global = changeColumn(initialColumns, 'delivery', { hidden: false })
  const custom = changeColumn(initialColumns, 'progress', { width: 222 })
  const storage = new Map([
    [baseLayoutKey, JSON.stringify(global)],
    ['one', JSON.stringify(custom)],
  ])
  vi.stubGlobal('localStorage', { getItem: (k: string) => storage.get(k) })
  expect(readLayout('one', false)).toEqual(custom)
  expect(readLayout('two', false)).toEqual(global)
  expect(readLayout('all', true)).toEqual(initialColumns)
  storage.delete('one')
  expect(readLayout('one', false)).toEqual(global)
  storage.set('one', JSON.stringify(changeColumn(global, 'record', { hidden: true })))
  expect(() => readLayout('one', false)).toThrow()
})

it('keeps Next action fully visible as Pin starts scrolling', () => {
  const layout = freeze(initialColumns, 'pin', 'right')
  expect(readingOffset(layout, 520, 472, 299)).toBe(299)
  expect(readingOffset(layout, 520, 480, 0)).toBe(0)
})
