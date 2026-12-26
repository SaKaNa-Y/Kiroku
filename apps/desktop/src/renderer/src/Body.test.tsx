import { renderToStaticMarkup } from 'react-dom/server'
import { I18nextProvider } from 'react-i18next'
import { createTranslations } from './i18n'
import { expect, it } from 'vitest'
import Body from './Body'

it('renders GFM without turning document text into navigation or resource requests', () => {
  const html = renderToStaticMarkup(
    <Body
      text={`| Test | Result |
| --- | --- |
| compact | ~~pass~~ |

- [ ] pending

[local](../../secret) https://example.org ![trace](https://example.org/p.png)
<img src="file:///secret" onerror="alert(1)">`}
    />,
  )
  expect(html).toContain('<table>')
  expect(html).toContain('<del>pass</del>')
  expect(html).toContain('disabled=""')
  expect(html).toContain('trace')
  expect(html).toContain('local')
  expect(html).not.toMatch(/<(?:img|a|script)\b/)
})

it('resolves a reference outside the excerpt and checks both offsets before enabling it', () => {
  const text = '# Notes\n\n## History\n\n[report][r]\n\n## Sources\n\n[r]: sample.md'
  const start = text.indexOf('[report]')
  const render = (end: number) =>
    renderToStaticMarkup(
      <Body
        text={text}
        ranges={[{ start: text.indexOf('## History'), end: text.indexOf('## Sources') }]}
        citations={[
          {
            start,
            end,
            label: 'report',
            name: 'sample.md',
            path: 'sample.md',
            line: 5,
            fileId: 'file',
            citationId: 'report',
          },
        ]}
        choose={() => {}}
      />,
    )
  expect(render(start + '[report][r]'.length)).toContain('data-citation="report"')
  expect(render(start + 1)).not.toContain('data-citation')
  expect(render(start + 1)).not.toContain('Sources')
})

it('shows escaped code immediately and marks only oversized supported blocks', async () => {
  const i18n = await createTranslations('en')
  const large = 'x'.repeat(2048)
  const text = [
    '`inline`',
    '~~~ts\r\n\tconst x = <img>\r\n\treturn x\r\n~~~',
    ...['ts', 'text', 'unknown', ''].map((label) => '~~~' + label + '\n' + large + '\n~~~'),
  ].join('\n\n')
  const html = renderToStaticMarkup(
    <I18nextProvider i18n={i18n}>
      <Body text={text} />
    </I18nextProvider>,
  )
  expect(html).toContain('<code>inline</code>')
  expect(html).toContain('<code>\tconst x = &lt;img&gt;\r\n\treturn x</code>')
  expect(html.match(/Plain text/g)).toHaveLength(1)
  expect(html.match(/>Copy</g)).toHaveLength(5)
  expect(html.split(large)).toHaveLength(5)
})

it('anchors heading, paragraph, list, table and code excerpts at their Markdown lines', async () => {
  const i18n = await createTranslations('en')
  const text = [
    '# Notes',
    '',
    'An **inline** match',
    '',
    '- next step',
    '',
    '| Subject |',
    '| --- |',
    '| Body |',
    '',
    '```js',
    'const n = 1',
    '```',
  ].join('\n')
  const html = renderToStaticMarkup(
    <I18nextProvider i18n={i18n}>
      <Body text={text} />
    </I18nextProvider>,
  )
  for (const line of [1, 3, 7, 9, 11]) expect(html).toContain('data-search-line="' + line + '"')
  expect(html).toContain('data-line="5"')
})
