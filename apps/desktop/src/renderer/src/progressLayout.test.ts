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
  resizeFrom,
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
  const left = reposition(initialColumns, 'progress', initialColumns[0], true)
  expect(left[1]).toMatchObject({ field: 'progress', side: 'left', width: defaults.progress })
  const center = reposition(left, 'progress', left[2], false)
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
  expect(readingOffset(layout, 520, 508, 298)).toBe(310)
  expect(readingOffset(layout, 520, 472, 298)).toBe(298)
  expect(readingOffset(layout, 520, 480, 0)).toBe(0)
})

it('keeps the starting edge while widening a right freeze past its limit', () => {
  const layout = freeze(initialColumns, 'verification', 'right')
  const column = effectiveColumns(layout, 640).find((c) => c.field === 'verification')!
  const widthAt = resizeFrom(column, 480)
  const preview = changeColumn(layout, column.field, { width: widthAt(459) })
  expect(effectiveColumns(preview, 640).find((c) => c.field === column.field)).toMatchObject({
    side: 'center',
    width: 181,
  })
  expect(widthAt(458)).toBe(182)
  expect(resizeFrom(initialColumns[0], 200)(220)).toBe(220)
})

it.each(['left', 'center'] as const)(
  'drops a %s column before a suspended freeze and restores only the other freeze',
  (side) => {
    const left = freeze(initialColumns, 'progress', 'left')
    const layout = freeze(left, 'verification', side)
    const target = effectiveColumns(layout, 600).find((c) => c.field === 'progress')!
    expect(target.side).toBe('center')
    const next = reposition(layout, 'verification', target, false)
    vi.stubGlobal('localStorage', { getItem: () => JSON.stringify(next) })
    const saved = readLayout('project', false)
    expect(effectiveColumns(saved, 600).map((c) => c.field)).toEqual([
      'record',
      'verification',
      'progress',
      'next',
      'pin',
    ])
    expect(effectiveColumns(saved, 820).map((c) => [c.field, c.side])).toEqual([
      ['record', 'left'],
      ['progress', 'left'],
      ['verification', 'center'],
      ['next', 'center'],
      ['pin', 'center'],
    ])
  },
)
