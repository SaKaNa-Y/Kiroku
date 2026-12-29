import { expect, it } from 'vitest'
import { rows, lineText, suggestion } from './lines'
import { validRange } from '../../../shared/review'

const hunk = {
  oldStart: 8,
  newStart: 20,
  header: '@@ -8,3 +20,4 @@',
  lines: [' before', '-remove', '+first', '+second', ' after', '\\ No newline at end of file'],
}

it('keeps the same file coordinates in unified and split diffs', () => {
  const coordinates = (split: boolean) =>
    rows(hunk, split).map(({ left, right }) => [left?.line, right?.line])
  expect(coordinates(true)).toEqual([
    [8, 20],
    [9, 21],
    [undefined, 22],
    [10, 23],
  ])
  expect(coordinates(false)).toEqual([
    [8, 20],
    [9, undefined],
    [undefined, 21],
    [undefined, 22],
    [10, 23],
  ])
})

it('starts a suggestion with the selected new lines and protects embedded fences', () => {
  const text = lineText(hunk, {
    id: 'draft',
    revision: { base: 'base', head: 'head' },
    path: 'test.md',
    body: '',
    side: 'RIGHT',
    start: 21,
    line: 22,
  })
  expect(text).toBe('first\nsecond')
  const code = '\x60\x60\x60'
  const fence = code + '\x60'
  expect(suggestion(code + 'ts\n' + text + '\n' + code)).toBe(
    fence + 'suggestion\n' + code + 'ts\nfirst\nsecond\n' + code + '\n' + fence,
  )
})

it('permits context on the new side only and checks both old-side range endpoints', () => {
  const patch = {
    oldStart: 40,
    newStart: 50,
    header: '@@ -40,4 +50,3 @@',
    lines: [' before', '-removed', '-deleted', '+added', ' after'],
  }
  expect(validRange(patch, { side: 'LEFT', start: 40, line: 41 })).toBe(false)
  expect(validRange(patch, { side: 'LEFT', start: 41, line: 41 })).toBe(true)
  expect(validRange(patch, { side: 'LEFT', start: 41, line: 42 })).toBe(true)
  expect(validRange(patch, { side: 'LEFT', start: 41, line: 43 })).toBe(false)
  expect(validRange(patch, { side: 'RIGHT', start: 50, line: 52 })).toBe(true)
  expect(validRange(patch, { side: 'RIGHT', start: 49, line: 52 })).toBe(false)
  expect(validRange(patch, { side: 'RIGHT', start: 52, line: 51 })).toBe(false)
})

it.each([true, false])('distinguishes adding and removing a final newline in split=%s', (split) => {
  const base = { oldStart: 1, newStart: 1, header: '@@ -1 +1 @@' }
  const marker = '\\ No newline at end of file'
  const side = (lines: string[]) =>
    rows({ ...base, lines }, split)
      .flatMap((row) => [row.left, row.right])
      .filter((cell) => cell?.noNewline)
      .map((cell) => [cell?.side, cell?.line])
  expect(side(['-same', marker, '+same'])).toEqual([['LEFT', 1]])
  expect(side(['-same', '+same', marker])).toEqual([['RIGHT', 1]])
  expect(side([' same', marker])).toEqual([
    ['LEFT', 1],
    ['RIGHT', 1],
  ])
})

it('handles blank lines and an empty side without inventing a comment anchor', () => {
  const addition = {
    oldStart: 1,
    newStart: 1,
    header: '@@ -0,0 +1,2 @@',
    lines: ['+', '+const train = "<img>"'],
  }
  expect(rows(addition, true).map(({ left, right }) => [left, right?.line, right?.text])).toEqual([
    [undefined, 1, ''],
    [undefined, 2, 'const train = "<img>"'],
  ])
  expect(rows({ ...addition, header: '@@ -0,0 +1,3 @@' }, false)).toEqual([])
})
