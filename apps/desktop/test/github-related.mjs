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
    next.commits = structuredClone(root.commits)
    next.commits.nodes[0].commit.statusCheckRollup.state = 'FAILURE'
    const issue = nodes.find((x) => x.number === 27)
    const note = sample(92, 'Keep evening services in local time')
    nodes.push(next, note)
    const description = {
      body: 'See [the previous change](https://github.com/demo/transit/pull/32).',
      bodyText: 'See the previous change.',
    }
    const reply = {
      id: 'IC_reply',
      body: 'Check **#27** and #92 before changing the transfer window.',
      bodyText: 'Check #27 and #92 before changing the transfer window.',
    }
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
          body: number === 81 ? description.body : '',
          comments: group(number === 81 ? [{ id: reply.id, body: reply.body }] : []),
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
        if (item?.number === 81) {
          Object.assign(item, description)
          Object.assign(item.comments.nodes[0], reply)
        }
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
    'only jumps to mentions when the visible comment or description still matches',
    { timeout: 30000 },
    async (t) => {
      const context = await fixture(t)
      const page = await prepareRelated(context)
      const reader = page.locator('.work-reader')
      const row = (number) => reader.locator('.related-row').filter({ hasText: '#' + number })
      const source = (number) => row(number).getByRole('button', { name: /Mentioned here/ })
      await reader.getByRole('button', { name: 'Related work', exact: true }).click()
      await source(27).click()
      await reader.locator('[data-comment="IC_reply"]:focus').waitFor()
      await reader.getByText('Stack 2 / 3').click()
      await source(32).click()
      await reader.locator('[data-description]:focus').waitFor()
      await context.app.evaluate(() => {
        const fetch = globalThis.fetch
        globalThis.fetch = async (url, init) => {
          const response = await fetch(url, init)
          if (!init?.body || !JSON.parse(init.body).query?.includes('KirokuRelated'))
            return response
          const { data } = await response.json()
          const item = data.repository.pullRequest
          // The link label still renders as “the previous change”.
          item.body = item.body.replace('pull/32', 'issues/27')
          item.comments.nodes[0].body = 'Check #32 only.'
          return Response.json({ data })
        }
      })
      await reader.getByRole('button', { name: 'Refresh links' }).click()
      await reader.getByText('Stack 2 / 3').click()
      for (const number of [27, 32]) {
        await row(number)
          .getByText(/Refresh the conversation to see the source/)
          .waitFor()
        assert.equal(await source(number).count(), 0)
      }
    },
  )

  test(
    'hides a denied conversation and restores only its visit positions after a later refresh succeeds',
    { timeout: 30000 },
    async (t) => {
      const context = await fixture(t)
      const { app } = context
      const page = await prepareRelated(context)
      const reader = page.locator('.work-reader')
      const button = (name) => reader.getByRole('button', { name, exact: true })
      await button('Related work from this comment').click()
      await button('Toward top #86').waitFor()
      await app.evaluate(() => {
        const fetch = globalThis.fetch
        const links = Promise.withResolvers(),
          refresh = Promise.withResolvers()
        globalThis.links = links.promise
        globalThis.refresh = refresh.promise
        globalThis.fetch = async (url, init) => {
          const { query, variables } = JSON.parse(init.body)
          if (variables.number === 86) {
            if (query.includes('KirokuRelated')) {
              links.resolve()
              return new Promise((resolve) => {
                globalThis.release = () => resolve(new Response(null, { status: 403 }))
              })
            }
            refresh.resolve()
            await new Promise((resolve) => {
              globalThis.unblock = resolve
            })
            globalThis.fetch = fetch
          }
          return fetch(url, init)
        }
      })
      await button('Toward top #86').click()
      await app.evaluate(() => globalThis.links)
      await button('Refresh conversation').click()
      await app.evaluate(() => globalThis.refresh)
      await app.evaluate(() => globalThis.release())
      await reader.locator('h2').waitFor({ state: 'detached' })
      await app.evaluate(() => globalThis.unblock())
      await reader.locator('h2').filter({ hasText: 'Cover transfers' }).waitFor()
      await button('Original comment').click()
      await page.locator('[data-comment="IC_reply"][data-selected="true"]').waitFor()
    },
  )
  test(
    'a delayed related query cannot cancel a later refresh or a new selection',
    { timeout: 30000 },
    async (t) => {
      const context = await fixture(t)
      const page = await prepareRelated(context)
      const { app } = context
      const reader = page.locator('.work-reader')
      const title = reader.locator('h2')
      async function delay(alias) {
        await app.evaluate((_, alias) => {
          const fetch = globalThis.fetch
          const blocked = Promise.withResolvers()
          globalThis.blocked = blocked.promise
          const selected = Promise.withResolvers()
          globalThis.selected = selected.promise
          globalThis.fetch = async (url, init) => {
            const { query, variables } = JSON.parse(init.body)
            if (query.includes(alias ? 'KirokuMentions' : 'KirokuRelated')) {
              blocked.resolve()
              return new Promise((resolve) => {
                globalThis.release = () =>
                  resolve(
                    alias
                      ? Response.json({
                          data: { viewer: { databaseId: 42 }, r0: { issueOrPullRequest: null } },
                        })
                      : new Response(null, { status: 403 }),
                  )
              })
            }
            if (alias && variables.number === 104) {
              selected.resolve()
              await new Promise((resolve) => {
                globalThis.resumeSelection = resolve
              })
            }
            if (variables.number === 104 || (!alias && variables.number === 81))
              globalThis.fetch = fetch
            return fetch(url, init)
          }
        }, alias)
        await reader.getByRole('button', { name: 'Related work', exact: true }).click()
        await app.evaluate(() => globalThis.blocked)
      }
      async function release() {
        await page.evaluate(() => {
          window.revoked = new Promise((resolve) => {
            const off = window.kiroku.onGitHubAccessDenied(() => {
              off()
              resolve()
            })
          })
        })
        await app.evaluate(() => globalThis.release())
        await page.evaluate(() => window.revoked)
      }
      await delay(false)
      await reader.getByRole('button', { name: 'Refresh conversation' }).click()
      await reader.locator('.related-content').waitFor({ state: 'detached' })
      await release()
      await title.filter({ hasText: 'Recalculate night transfers' }).waitFor()
      await delay(true)
      await page.locator('.work-row').filter({ hasText: '#104' }).click()
      await app.evaluate(() => globalThis.selected)
      assert(
        await reader.getByRole('button', { name: 'Related work from this comment' }).isDisabled(),
      )
      await release()
      assert(await reader.getByRole('button', { name: 'Refresh links' }).isDisabled())
      await app.evaluate(() => globalThis.resumeSelection())
      await title.filter({ hasText: 'Support exceptions' }).waitFor()
    },
  )

  test(
    'a late denial in another repository preserves the return path to a comment',
    { timeout: 30000 },
    async (t) => {
      const context = await fixture(t)
      const page = await prepareRelated(context)
      const row = (number) => page.locator('.work-row').filter({ hasText: '#' + number })
      await row(104).click()
      await page.locator('.work-reader h2').filter({ hasText: 'Support exceptions' }).waitFor()
      await context.app.evaluate(() => {
        const fetch = globalThis.fetch
        const blocked = Promise.withResolvers()
        globalThis.blockedRead = blocked.promise
        globalThis.fetch = async (url, init) => {
          if (init?.body && JSON.parse(init.body).variables?.number === 104) {
            globalThis.fetch = fetch
            return new Promise((resolve) => {
              globalThis.denyAccess = () => resolve(new Response(null, { status: 403 }))
              blocked.resolve()
            })
          }
          return fetch(url, init)
        }
      })
      await row(104).click()
      await context.app.evaluate(() => globalThis.blockedRead)
      await row(81).click()
      await page.getByRole('button', { name: 'Related work from this comment' }).click()
      await page.getByRole('button', { name: 'Toward top #86' }).click()
      await page.getByText('Stack 3 / 3').waitFor()
      await context.app.evaluate(() => globalThis.denyAccess())
      await row(104).waitFor({ state: 'detached' })
      await page.getByRole('button', { name: 'Original comment' }).click()
      await page.locator('[data-comment="IC_reply"][data-selected="true"]').waitFor()
    },
  )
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
      assert.deepEqual(await context.app.evaluate(() => globalThis.relatedRequests), [])
      await button('Related work from this comment').click()
      await reader.getByText('Stack 2 / 3').click()
      const stack = reader.locator('.related-stack')
      assert.match(await stack.locator('.related-row').first().innerText(), /Failed/)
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
      await reader.getByText('Stack 3 / 3').waitFor()
      assert.equal(await stack.locator('section').count(), 0)
      assert(await button('Toward top').isDisabled())
      await button('Toward base #81').click()
      await heading('Recalculate night transfers')
      await links.getByText('Show the date for overnight transfers', { exact: true }).click()
      await heading('Show the date')
      await links.getByText('May close this issue').waitFor()
      await button('Back one visit').click()
      await heading('Recalculate')
      await reader.getByText('Stack 2 / 3').waitFor()
      await button('Back one visit').click()
      await heading('Cover transfers')
      await reader.getByText('Stack 3 / 3').waitFor()
      await button('Forward one visit').click()
      await heading('Recalculate')
      await reader.getByText('Stack 2 / 3').waitFor()
      await button('Original comment').click()
      await reader.locator('[data-comment="IC_reply"][data-selected="true"]').waitFor()
      assert(await button('Back one visit').isDisabled())
      assert.deepEqual(
        await context.app.evaluate(() => globalThis.relatedRequests),
        [81, 86, 81, 27, 81, 86, 81],
      )
    },
  )
}
