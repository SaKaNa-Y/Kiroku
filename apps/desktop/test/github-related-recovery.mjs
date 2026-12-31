import assert from 'node:assert/strict'
import { test } from 'node:test'
import { prepareRelated } from './github-related.mjs'

export function testRelatedRecovery(fixture) {
  test('a rejected related request hides other work in the same repository', async (t) => {
    const context = await fixture(t)
    const page = await prepareRelated(context)
    const row = (number) => page.locator('.work-row').filter({ hasText: '#' + number })
    for (const number of [81, 32, 27, 104]) await row(number).waitFor()
    await context.app.evaluate(() => {
      const request = globalThis.fetch
      globalThis.fetch = async (url, init) => {
        if (init?.body && JSON.parse(init.body).query?.includes('KirokuRelated'))
          return new Response(null, { status: 403 })
        return request(url, init)
      }
    })
    await page.getByRole('button', { name: 'Related work', exact: true }).click()
    await page.locator('.work-notice[role=alert]').waitFor()
    for (const number of [81, 32, 27]) assert.equal(await row(number).count(), 0)
    assert.equal(await page.locator('.work-reader').count(), 0)
    assert(await row(104).isVisible())
  })

  test('retries a failed return to the original comment without losing the current layer', async (t) => {
    const context = await fixture(t)
    const page = await prepareRelated(context)
    const button = (name) => page.getByRole('button', { name, exact: true })
    await button('Related work from this comment').click()
    await button('Toward top #86').click()
    await page.getByText('Stack 3 / 3').waitFor()
    const origin = page.locator('.work-row').filter({ hasText: '#81' })
    const recent = page.locator('.github-work option').filter({ hasText: '#81' })
    const adjacent = button('Toward base #81')
    await origin.waitFor()
    await adjacent.waitFor()
    await context.app.evaluate(() => {
      const request = globalThis.fetch
      let attempts = 0
      globalThis.fetch = async (url, init) => {
        if (init?.body && JSON.parse(init.body).query?.includes('ResumeThread')) {
          if (++attempts === 1) return new Response(null, { status: 503 })
          globalThis.fetch = request
          return Response.json({ errors: [{ type: 'FORBIDDEN', message: 'Unavailable' }] })
        }
        return request(url, init)
      }
    })
    await button('Original comment').click()
    await page.locator('.work-notice[role=alert]').waitFor()
    assert.match(await page.locator('.work-reader h2').innerText(), /Cover transfers/)
    assert.equal(await recent.count(), 1)
    assert(await origin.isVisible())
    assert(await adjacent.isVisible())
    await button('Original comment').click()
    await page
      .locator('.work-notice[role=alert]')
      .filter({ hasText: 'could not confirm access' })
      .waitFor()
    assert.equal(await recent.count(), 0)
    assert.equal(await origin.count(), 0)
    assert.equal(await adjacent.count(), 0)
    assert.match(await page.locator('.work-reader h2').innerText(), /Cover transfers/)
    await button('Original comment').click()
    await page.locator('[data-comment="IC_reply"][data-selected="true"]').waitFor()
    assert.equal(await page.evaluate(() => document.activeElement.dataset.comment), 'IC_reply')
    assert.equal(await page.locator('.work-notice[role=alert]').count(), 0)
  })
}
