import { expect, it } from 'vitest'
import { references } from './references'

const target = { repo: 'demo/transit', number: 81, id: 'P_81', pull: true }

it('reads GitHub shorthand even when the comment has no hash or URL', () => {
  const { found } = references(target, '', [
    { id: 'C1', body: 'See GH-92. GH-81 GH-0 GH-2147483648 tagGH-93 GH-94abc `GH-95`' },
  ])
  expect([...found.values()]).toEqual([{ repo: target.repo, number: 92, comment: 'C1' }])
})

it('recognizes mentions and bare GitHub URLs next to CJK punctuation', () => {
  const { found } = references(
    target,
    '详见 #92。另见（sample/guide#8）、GH-93，https://github.com/demo/transit/pull/94。',
    [],
  )
  expect([...found.keys()]).toEqual([
    'demo/transit#92',
    'sample/guide#8',
    'demo/transit#93',
    'demo/transit#94',
  ])
})

it('only follows absolute GitHub destinations in Markdown links and definitions', () => {
  const { found } = references(
    target,
    [
      '[GH-1](#92) [#2](sample/guide#93) [jump][local] [file][relative]',
      '[#3](https://github.com/sample/guide/issues/96) [more][remote]',
      '',
      '[local]: #94',
      '[relative]: sample/guide#95',
      '[remote]: https://github.com/demo/transit/pull/97#issuecomment-123',
    ].join('\n'),
    [],
  )
  expect([...found.keys()]).toEqual(['sample/guide#96', 'demo/transit#97'])
})
