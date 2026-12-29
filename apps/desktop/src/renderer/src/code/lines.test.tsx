import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it } from 'vitest'
import { styledLines } from './lines'
import { createTokenizer } from './tokenize'

it('preserves empty rows and tokens across lines without treating code as HTML', async () => {
  const source = ['const name = `Hello', '', '🌍 <img>`', 'return name']
  const tokenize = await createTokenizer()
  const result = await tokenize(source.join('\n'), 'typescript')
  if (typeof result === 'string') throw Error(result)
  const markup = styledLines(source, result).map((line) =>
    renderToStaticMarkup(<code>{line}</code>),
  )
  expect(markup.map((html) => html.replace(/<[^>]+>/g, ''))).toEqual([
    source[0],
    '',
    '🌍 &lt;img&gt;`',
    source[3],
  ])
  expect(markup[0]).toContain('--shiki-light')
  expect(markup[2]).toContain('--shiki-dark')
  expect(markup[3]).toContain('>return</span>')
})
