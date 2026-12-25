import { renderToStaticMarkup } from 'react-dom/server'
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
