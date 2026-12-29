import { expect, it } from 'vitest'
import { rows, lineText, suggestion } from './lines'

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
