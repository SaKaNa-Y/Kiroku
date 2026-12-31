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
}
