import assert from 'node:assert/strict'
import { access, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { launchNative as launchApp, openAndRecheck } from './launch.mjs'

test(
  'Calendar starts only on request and reconnects without overwriting edits',
  { timeout: 35000 },
  async (t) => {
    const home = await realpath(await mkdtemp(join(tmpdir(), 'kiroku-calendar-')))
    const root = join(home, 'Kiroku', 'examples')
    const profile = join(home, 'profile')
    t.after(() => rm(home, { recursive: true, force: true }))
    async function launch() {
      const app = await launchApp({
        env: { ...process.env, HOME: home, KIROKU_DATA_DIR: profile },
      })
      try {
        const page = await app.firstWindow()
        page.setDefaultTimeout(5000)
        await page.locator('.launch .example').waitFor()
        assert.equal(await app.evaluate(() => process.getBuiltinModule('node:os').homedir()), home)
        return { page, app }
      } catch (error) {
        await app.close()
        throw error
      }
    }
    const first = await launch()
    try {
      const { page } = first
      await page.locator('.inlinePrefs .language').waitFor()
      await assert.rejects(access(root), { code: 'ENOENT' })
      await openAndRecheck(page.locator('.example'))
      await page.locator('.rows [aria-current=true]').filter({ hasText: '001' }).waitFor()
      await page.locator('.collection-switch').filter({ hasText: 'Calendar Example' }).waitFor()
      // Reconciliation replaces the first view without dismissing the summary.
      await page.locator('.inbox-baseline').waitFor()
      const overview = page
        .locator('.home-navigation')
        .getByRole('button', { name: /^(Overview|概览)$/ })
      await page.locator('.rows button').filter({ hasText: '004' }).click()
      await page.locator('.rows [aria-current=true]').filter({ hasText: '004' }).waitFor()
      await overview.click()
      const resume = page.locator('.overview-content > .home-link')
      await resume.filter({ hasText: '004' }).waitFor()
      await page.getByRole('button', { name: /^(Archived|已归档) 2$/ }).click()
      await page.locator('.rows button').filter({ hasText: '008' }).waitFor()
      assert.equal(await page.locator('article').count(), 0)
      await overview.click()
      await resume.filter({ hasText: '004' }).click()
      await page
        .locator('article header [data-number]')
        .filter({ hasText: /^004\b/ })
        .waitFor()
      await page.locator('.collection-switch').click()
      await openAndRecheck(page.locator('.connection > button[aria-current=true]'))
      assert.equal(await page.locator('.inbox-baseline').count(), 0)
      await page.locator('.collection-switch').click()
      await page.getByRole('button', { name: /Manage collections|管理集合/ }).click()
      await page.getByRole('button', { name: /(Disconnect|断开连接).*examples/ }).click()
      await page.getByRole('button', { name: /^(Disconnect|断开连接)$/ }).click()
      await page.locator('.launch .example:enabled').waitFor()
      assert.equal(await page.locator('.inlinePrefs').count(), 0)
    } finally {
      await first.app.close()
    }
    const record = join(root, 'calendar/findings/002-lost-scroll-position/record.md')
    const text = (await readFile(record, 'utf8')).replace(/^#.*/, '# Edited heading')
    await writeFile(record, text)
    const next = await launch()
    try {
      const { page } = next
      await page.locator('.example').click()
      await page
        .locator('.example-summary')
        .filter({ hasText: /1 edited|已修改 1 条/ })
        .waitFor()
      await page.locator('.example-dialog .end button').first().click()
      await page.locator('.dest').filter({ hasText: 'examples-2' }).waitFor()
      await mkdir(root + '-2')
      await page.locator('.example-dialog .primary').click()
      await page.locator('.dest').filter({ hasText: 'examples-3' }).waitFor()
      await page.locator('.example-dialog .end button').first().click()
      await page.locator('.example-summary').waitFor()
      await page.locator('.example-dialog .primary').click()
      await page.locator('.rows').getByText('Edited heading').waitFor()
      assert.equal(await page.locator('.inbox-baseline').count(), 0)
      assert.equal(await readFile(record, 'utf8'), text)
      await assert.rejects(access(root + '-3'), { code: 'ENOENT' })
    } finally {
      await next.app.close()
    }
  },
)
