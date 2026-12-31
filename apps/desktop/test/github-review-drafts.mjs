import assert from 'node:assert/strict'
import { test } from 'node:test'
import { prepareReview } from './github-review.mjs'

export function registerReviewDrafts(fixture) {
  test(
    'recovers a failed final edit after switching PRs and identifies its original base on refresh',
    { timeout: 30000 },
    async (t) => {
      const context = await fixture(t)
      const { app } = context
      const page = await prepareReview(context)
      const button = (name) => page.getByRole('button', { name, exact: true })
      await button('Review changes').click()
      await page.getByRole('combobox', { name: 'Compare changes' }).selectOption('')
      await button('Comment on new line 42').click()
      const input = page.getByRole('textbox', { name: 'Line comment' })
      await input.fill('Check the transfer.')
      await page.locator('.rv-bar').getByText('Encrypted drafts on this device').waitFor()
      const latest = 'Check the transfer after midnight.'
      await app.evaluate(({ safeStorage }, body) => {
        const encrypt = safeStorage.encryptStringAsync
        const barrier = Promise.withResolvers()
        const entered = Promise.withResolvers()
        globalThis.releaseDraft = barrier.resolve
        globalThis.savingDraft = entered.promise
        safeStorage.encryptStringAsync = async (value) => {
          if (!value.includes(body)) return encrypt(value)
          entered.resolve()
          await barrier.promise
          safeStorage.encryptStringAsync = encrypt
          throw new Error('Temporary encryption failure')
        }
      }, latest)
      await input.fill(latest)
      await app.evaluate(() => globalThis.savingDraft)
      await button('Back to conversation').click()
      await page.locator('.work-row').filter({ hasText: '#104' }).click()
      await page.getByText('Skip a single date without changing the rest of the series.').waitFor()
      await page.locator('.work-row').filter({ hasText: '#81' }).click()
      await page.getByText('Please include a case across midnight.').waitFor()
      await button('Review changes').click()
      await page.locator('.rv-full').waitFor()
      await app.evaluate(() => globalThis.releaseDraft())
      await button('Review and submit').click()
      const draft = page.locator('.rv-draft')
      await draft.getByText(latest, { exact: true }).waitFor()
      assert.equal(await draft.locator('input').isEnabled(), true)

      // A fresh read must retain the recovered text even when only the base changed.
      await app.evaluate(() => {
        const pr = globalThis.reviewPR
        pr.baseRefOid = 'd'.repeat(40)
        pr.changes.nodes = [{ createdAt: '2026-05-20T12:34:00Z' }]
      })
      await button('Refresh review').click()
      await page
        .locator('.rv-bar')
        .getByText(/dddddddd → aaaaaaaa/)
        .waitFor()
      await draft.getByText(latest, { exact: true }).waitFor()
      await draft.getByText(/bbbbbbbb → aaaaaaaa/).waitFor()
      assert.equal(await draft.locator('input').isDisabled(), true)
      assert.equal(
        (await page.evaluate(() => JSON.stringify(localStorage))).includes(latest),
        false,
      )
      assert.deepEqual(await app.evaluate(() => globalThis.reviewWrites), [])
    },
  )

  test(
    'retries a failed reply save after checks see a new head without retargeting the reply',
    { timeout: 30000 },
    async (t) => {
      const context = await fixture(t)
      const { app } = context
      const page = await prepareReview(context, true)
      const button = (name) => page.getByRole('button', { name, exact: true })
      await app.evaluate(() => {
        globalThis.reviewPR.baseRefOid = 'd'.repeat(40)
        globalThis.reviewPR.lastReview.nodes = []
      })
      await button('Checks and logs').click()
      await page.locator('.ci-head [data-state="failed"]').waitFor()
      await button('Review discussions').click()
      await page.locator('.rv-excerpts summary').click()
      const input = page.getByRole('textbox', { name: 'Reply to discussion' })
      await app.evaluate(({ safeStorage }) => {
        const encrypt = safeStorage.encryptStringAsync
        safeStorage.encryptStringAsync = async () => {
          safeStorage.encryptStringAsync = encrypt
          throw new Error('Temporary encryption failure')
        }
      })
      const reply = 'The midnight train needs seven minutes.'
      await input.fill(reply)
      await button('Retry local save').waitFor()
      await app.evaluate(() => {
        globalThis.nextHead = true
        const pr = globalThis.reviewPR
        pr.headRefOid = 'b'.repeat(40)
        pr.commits.nodes[1].commit.oid = pr.headRefOid
      })
      await button('Refresh checks').click()
      await page.locator('.work-facts [data-checks="NONE"]').waitFor()
      await button('Retry local save').click()
      await button('Retry local save').waitFor({ state: 'detached' })
      await button('Try refreshing again').click()
      await button('Use on current revision').waitFor()
      assert.equal(await input.inputValue(), reply)
      assert.equal(await button('Preview reply').isDisabled(), true)
      await button('Use on current revision').click()
      assert.equal(await button('Preview reply').isEnabled(), true)
      assert.deepEqual(await app.evaluate(() => globalThis.reviewWrites), [])
    },
  )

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
