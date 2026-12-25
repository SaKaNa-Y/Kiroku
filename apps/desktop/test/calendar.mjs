import assert from 'node:assert/strict'
import { access, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import electron from 'electron'
import { _electron } from 'playwright-core'

test(
  'Calendar starts only on request and reconnects without overwriting edits',
  { timeout: 35000 },
  async (t) => {
    const home = await realpath(await mkdtemp(join(tmpdir(), 'kiroku-calendar-')))
    const root = join(home, 'Kiroku', 'examples')
    const profile = join(home, 'profile')
    t.after(() => rm(home, { recursive: true, force: true }))
    async function launch() {
      const app = await _electron.launch({
        executablePath: electron,
        args: ['.'],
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
      await page.evaluate(() => {
        window.kiroku.onCollectionChanged(() => {
          window.reconciled = true
        })
      })
      await page.locator('.example').click()
      await page.waitForFunction(() => window.reconciled)
      await page.locator('.refresh-controls button:enabled').first().waitFor()
      await page.locator('.rows [aria-current=true]').filter({ hasText: '001' }).waitFor()
      await page.locator('.collection-switch').filter({ hasText: 'Calendar Example' }).waitFor()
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
      assert.equal(await readFile(record, 'utf8'), text)
      await assert.rejects(access(root + '-3'), { code: 'ENOENT' })
    } finally {
      await next.app.close()
    }
  },
)
