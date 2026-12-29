import assert from 'node:assert/strict'
import { test } from 'node:test'
import { prepareWork } from './github-work.mjs'

export async function prepareRelated(context) {
  const page = await prepareWork(context)
  await context.app.evaluate(() => {
    const nodes = globalThis.workNodes
    const root = nodes.find((x) => x.number === 81)
    const sample = (number, title) => ({
      ...root,
      id: 'P_' + number,
      number,
      title,
      url: root.url.replace('/81', '/' + number),
    })
    const previous = nodes.find((x) => x.number === 32)
    const next = sample(86, 'Cover transfers across midnight')
    const issue = nodes.find((x) => x.number === 27)
    const note = sample(92, 'Keep evening services in local time')
    nodes.push(next, note)
    globalThis.relatedRequests = []
    const request = globalThis.fetch
    globalThis.fetch = async (url, init) => {
      if (!init?.body) return request(url, init)
      const { query, variables } = JSON.parse(init.body)
      if (!query.startsWith('query ')) throw Error('Unexpected operation')
      const viewer = { databaseId: 42 }
      if (query.includes('KirokuRelated')) {
        const number = variables.number
        globalThis.relatedRequests.push(number)
        const item = nodes.find((x) => x.number === number)
        const pageInfo = { hasNextPage: false, hasPreviousPage: false }
        const group = (nodes) => ({ nodes, pageInfo })
        const fields = {
          ...item,
          body: '',
          comments: group(number === 81 ? [{ id: 'IC_reply', body: 'Check #27 and #92' }] : []),
          timelineItems: group([]),
        }
        if (item.__typename === 'PullRequest') {
          fields.closingIssuesReferences = group(number === 81 ? [issue] : [])
          fields.stack =
            number === 92
              ? null
              : {
                  size: 3,
                  baseRefName: 'main',
                  entries: group(
                    [previous, root, next].map((pullRequest, i) => ({
                      position: i + 1,
                      pullRequest,
                    })),
                  ),
                }
        } else fields.closedByPullRequestsReferences = group([root])
        return Response.json({
          data: {
            viewer,
            repository: {
              ...item.repository,
              [item.__typename === 'PullRequest' ? 'pullRequest' : 'issue']: fields,
            },
          },
        })
      }
      if (query.includes('KirokuMentions')) {
        if (variables.i0 !== 92 || variables.i1) throw Error('Unexpected mention')
        return Response.json({ data: { viewer, r0: { issueOrPullRequest: note } } })
      }
      const response = await request(url, init)
      if (query.includes('ResumeThread') || query.includes('WorkThread')) {
        const { data } = await response.json()
        const item = data.node ?? data.repository?.issueOrPullRequest
        if (item?.number === 81)
          item.comments.nodes[0].bodyText = 'Check #27 and #92 before changing the transfer window.'
        return Response.json({ data })
      }
      return response
    }
  })
  await page.locator('.work-entry').click()
  await page.locator('.work-row').filter({ hasText: '#81' }).click()
  await page.getByText(/Check #27 and #92/).waitFor()
  return page
}

export function registerRelated(fixture) {
  test(
    'follows verified stack order and returns to the original comment across repeated visits',
    { timeout: 30000 },
    async (t) => {
      const context = await fixture(t)
      const page = await prepareRelated(context)
      const reader = page.locator('.work-reader')
      const button = (name) => reader.getByRole('button', { name, exact: true })
      const heading = (title) => reader.locator('h2').filter({ hasText: title }).waitFor()
      const links = reader.locator('.related')
      const open = () => button('Related work').click()
      assert.deepEqual(await context.app.evaluate(() => globalThis.relatedRequests), [])
      await button('Related work from this comment').click()
      await reader.getByText('Stack 2 / 3').click()
      const stack = reader.locator('.related-stack')
      const layer = await stack.locator('section').boundingBox()
      const bounds = await stack.boundingBox()
      assert(layer.width > bounds.width * 0.9)
      assert.deepEqual(await reader.locator('.related-stack strong').allTextContents(), [
        'Cover transfers across midnight',
        'Recalculate night transfers',
        'Show the last departure',
      ])
      assert.equal(await links.getByText('Keep evening services in local time').isVisible(), false)
      await links.getByText('Mentions (1)').click()
      await links.getByText('Keep evening services in local time').waitFor()
      await links.getByText('Prepare a record').click()
      const handoff = await links.locator('pre').innerText()
      assert.match(handoff, /https:\/\/github.com\/demo\/transit\/pull\/81#issuecomment-121/)
      assert(!handoff.includes('Check #27'))
      await button('Toward top #86').click()
      await heading('Cover transfers')
      await open()
      await reader.getByText('Stack 3 / 3').waitFor()
      assert(await button('Toward top').isDisabled())
      await button('Toward base #81').click()
      await heading('Recalculate night transfers')
      await open()
      await links.getByText('Show the date for overnight transfers', { exact: true }).click()
      await heading('Show the date')
      await open()
      await links.getByText('May close this issue').waitFor()
      await button('Back one visit').click()
      await heading('Recalculate')
      await button('Back one visit').click()
      await heading('Cover transfers')
      await button('Forward one visit').click()
      await heading('Recalculate')
      await button('Original comment').click()
      await reader.locator('[data-comment="IC_reply"][data-selected="true"]').waitFor()
      assert(await button('Back one visit').isDisabled())
      assert.deepEqual(
        await context.app.evaluate(() => globalThis.relatedRequests),
        [81, 86, 81, 27],
      )
    },
  )
}
