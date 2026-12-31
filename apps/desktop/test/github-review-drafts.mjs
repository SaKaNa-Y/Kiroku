import assert from 'node:assert/strict'
import { test } from 'node:test'
import { prepareReview } from './github-review.mjs'

export function registerReviewDrafts(fixture) {
  test(
    'keeps progress for an unchanged file omitted from a partial review',
    { timeout: 30000 },
    async (t) => {
      const context = await fixture(t)
      const { app } = context
      const page = await prepareReview(context)
      const button = (name) => page.getByRole('button', { name, exact: true })
      await app.evaluate(() => {
        const pr = globalThis.reviewPR
        pr.changedFiles = 2
        pr.lastReview.nodes = []
        const previous = globalThis.fetch
        globalThis.fetch = async (url, init) => {
          const response = await previous(url, init)
          if (!String(url).includes('/pulls/81/files?') || globalThis.partialFiles) return response
          const files = await response.json()
          return Response.json([...files, { ...files[0], filename: 'src/transfer.ts' }])
        }
      })
      await button('Review changes').click()
      const viewed = page.getByRole('checkbox', { name: 'Viewed' })
      const transfer = page.locator('.rv-tree').getByTitle('src/transfer.ts')
      await transfer.click()
      await viewed.check()
      await page.getByText('1 of 2 files viewed').waitFor()
      await app.evaluate(() => {
        globalThis.partialFiles = true
      })
      await button('Refresh review').click()
      await page.getByText(/GitHub returned only part/).waitFor()
      await page.locator('.rv-tree').getByTitle('src/route.ts').click()
      await viewed.check()
      await app.evaluate(() => {
        globalThis.partialFiles = false
      })
      await button('Refresh review').click()
      await transfer.click()
      assert.equal(await viewed.isChecked(), true)
      await page.getByText('2 of 2 files viewed').waitFor()
      assert.deepEqual(await app.evaluate(() => globalThis.reviewWrites), [])
    },
  )
}
