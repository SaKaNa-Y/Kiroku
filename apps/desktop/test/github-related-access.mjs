import assert from 'node:assert/strict'
import { test } from 'node:test'
import { prepareReview } from './github-review.mjs'

export function registerRelatedAccess(fixture) {
  for (const older of [true, false])
    test(
      older
        ? 'a delayed related denial closes older review discussions and logs after a refresh'
        : 'a delayed related denial preserves review discussions and logs opened after a refresh',
      { timeout: 30000 },
      async (t) => {
        const context = await fixture(t)
        const { app } = context
        const page = await prepareReview(context, true)
        const button = (name) => page.getByRole('button', { name, exact: true })
        const input = page.getByRole('textbox', { name: 'Reply to discussion' })
        const log = page.locator('.ci-log')
        async function openDiscussion() {
          await button('Review discussions').click()
          await page.locator('.rv-excerpts summary').click()
          await input.waitFor()
        }
        async function openReaders() {
          await openDiscussion()
          await button('Checks and logs').click()
          await button('Jobs and steps').click()
          await button('View log').click()
          await page.getByText('End of step confirmed', { exact: true }).waitFor()
          await log.getByText('Received 5 minutes').waitFor()
        }

        if (older) await openReaders()
        await app.evaluate(() => {
          const previous = globalThis.fetch
          const started = Promise.withResolvers()
          const pending = Promise.withResolvers()
          globalThis.relatedStarted = started.promise
          globalThis.denyRelated = () => pending.resolve(new Response(null, { status: 403 }))
          globalThis.fetch = async (url, init) => {
            if (!init?.body || !JSON.parse(init.body).query?.includes('KirokuRelated'))
              return previous(url, init)
            globalThis.fetch = previous
            started.resolve()
            return pending.promise
          }
        })
        await button('Related work').click()
        await app.evaluate(() => globalThis.relatedStarted)
        await button('Refresh conversation').click()
        await page.locator('.related-content').waitFor({ state: 'detached' })
        if (!older) await openReaders()
        await page.locator('.ci-head [data-state="failed"]').waitFor()
        await page.evaluate(() => {
          window.denied = new Promise((resolve) => {
            const off = window.kiroku.onGitHubAccessDenied(() => {
              off()
              resolve()
            })
          })
        })
        await app.evaluate(() => globalThis.denyRelated())
        await page.evaluate(() => window.denied)
        await page.getByText('Please include a case across midnight.').waitFor()
        if (older) {
          await page.locator('.rv-excerpts').waitFor({ state: 'detached' })
          await log.waitFor({ state: 'detached' })
          await openReaders()
        }

        // Exercise both handles after the denial, including a saved local edit.
        await page.getByRole('searchbox', { name: 'Find exact text' }).fill('Received 5 minutes')
        await button('Find').click()
        await page.getByText('Matching lines · 1').waitFor()
        const reply = 'The midnight train needs seven minutes.'
        await input.fill(reply)
        await page.locator('.work-row').filter({ hasText: '#104' }).click()
        await page.locator('.work-reader h2').filter({ hasText: 'Support exceptions' }).waitFor()
        await page.locator('.work-row').filter({ hasText: '#81' }).click()
        await page.locator('.work-reader h2').filter({ hasText: 'Recalculate' }).waitFor()
        await openDiscussion()
        assert.equal(await input.inputValue(), reply)
      },
    )
}
