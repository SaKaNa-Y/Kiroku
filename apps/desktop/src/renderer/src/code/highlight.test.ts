import { expect, it } from 'vitest'
import { bundledLanguagesInfo } from 'shiki/langs'
import { languageFor, tooLarge } from './highlight'
import { nestedLanguages } from './nested'
import { createTokenizer } from './tokenize'

it('resolves the pinned catalog and display aliases without accepting paths or object keys', () => {
  expect(bundledLanguagesInfo).toHaveLength(261)
  for (const { id, aliases } of bundledLanguagesInfo) {
    for (const label of [id, ...(aliases ?? [])]) expect(languageFor(label)?.id).toBe(id)
  }
  expect(languageFor('  Bash ')).toEqual(languageFor('sh'))
  expect(languageFor('record-relation')?.id).toBe('json')
  expect(languageFor('patch')?.id).toBe('diff')
  for (const label of ['', 'text', '../ts', 'constructor', '__proto__'])
    expect(languageFor(label)).toBeUndefined()
})

it('counts UTF-16 units and treats CRLF as one separator', () => {
  for (const delta of [-1, 0, 1]) {
    expect(tooLarge(('x'.repeat(1023) + '\n').repeat(31) + 'a'.repeat(1024 + delta))).toBe(
      delta > 0,
    )
    expect(tooLarge('\r\n'.repeat(999 + delta))).toBe(delta > 0)
    expect(tooLarge('😀'.repeat(1023) + 'x'.repeat(2 + delta))).toBe(delta >= 0)
  }
})

it('keeps offsets in the original source across tabs, Unicode and mixed line endings', async () => {
  const tokenize = await createTokenizer()
  const source = 'const title = "🗓"\r\n\n\tconst markup = "<img>"\n'
  const result = await tokenize(source, 'typescript')
  if (typeof result === 'string') throw Error(result)
  const keywords = result.ranges.filter(([start, end]) => source.slice(start, end) === 'const')
  expect(keywords).toHaveLength(2)
  expect(keywords[0][2]).toBe(keywords[1][2])
  expect(result.styles[keywords[0][2]]).toEqual({
    '--shiki-light': '#CF222E',
    '--shiki-dark': '#FF7B72',
  })
})

it('loads nested languages on demand and keeps Markdown font styles', async () => {
  const tokenize = await createTokenizer()
  const source = '**bold**\n\n~~~ts\nconst x = 1\n~~~'
  const result = await tokenize(source, 'markdown')
  if (typeof result === 'string') throw Error(result)
  const parts = result.ranges.map(([start, end, style]) => [
    source.slice(start, end),
    result.styles[style],
  ])
  expect(parts).toContainEqual([
    '**bold**',
    expect.objectContaining({ '--shiki-light-font-weight': 'bold' }),
  ])
  expect(parts).toContainEqual(['const', expect.objectContaining({ '--shiki-dark': '#FF7B72' })])
})

it('rejects the whole block only above 2500 merged spans', async () => {
  const tokenize = await createTokenizer()
  for (const count of [2499, 2500, 2501]) {
    const source = Array.from({ length: count }, (_, i) => (i % 500 === 499 ? '1\n' : '1 ')).join(
      '',
    )
    const result = await tokenize(source, 'typescript')
    expect(typeof result === 'string' ? result : result.ranges.length).toBe(
      count > 2500 ? 'size' : count,
    )
  }
})

it('loads quoted fences but skips literal fence examples inside code', () => {
  expect([
    ...nestedLanguages('> ~~~ts\n> const n = 1\n> ~~~\n\n~~~~text\n~~~python\n~~~~'),
  ]).toEqual(['typescript'])
})
