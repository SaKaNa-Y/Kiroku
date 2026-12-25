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
