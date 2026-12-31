import assert from 'node:assert/strict'
import { cp, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

// Run the same UI actions against a test clipboard or a disposable runner's clipboard.
async function checkCopy(systemClipboard, app, page, button, expected) {
  if (systemClipboard) await page.bringToFront()
  await button.click()
  await button.filter({ hasText: /Copied|已复制/ }).waitFor()
  const copied = systemClipboard
    ? await app.evaluate(({ clipboard }) => clipboard.readText())
    : await page.evaluate(() => window.copiedText)
  assert.equal(copied, expected)
}

export function registerEvidenceCopy(launchApp, systemClipboard) {
  test(
    'reads attachments offline and only hands confirmed destinations to the system',
    { timeout: 30000 },
    async (t) => {
      const home = await mkdtemp(join(tmpdir(), 'kiroku-evidence-'))
      const collection = join(home, 'records')
      const folder = join(collection, 'calendar/findings/002-lost-scroll-position')
      const attachment = (name) => join(folder, 'attachments', name)
      const url = 'https://example.org/calendar?sort=day#notes'
      await cp(join(import.meta.dirname, '../../../examples/records/records'), collection, {
        recursive: true,
      })
      const file = join(folder, 'record.md')
      await writeFile(
        file,
        (await readFile(file, 'utf8')) +
          '\n\n![Week view](attachments/week.png) [Log](attachments/replay.log) [Code](attachments/code.md) [Notes](attachments/trace.md) [Calendar site](' +
          url +
          ')\n',
      )
      const source = 'const day: string = "月"'
      await writeFile(
        attachment('code.md'),
        [
          '~~~ts',
          source,
          '~~~',
          '~~~unknown',
          'sample',
          '~~~',
          '~~~',
          'raw',
          '~~~',
          '~~~text',
          'text',
          '~~~',
          '~~~js',
          'x'.repeat(2048),
          '~~~',
        ].join('\n'),
      )
      await writeFile(attachment('replay.log'), 'first line\n' + 'x'.repeat(280000) + '\nlast line')
      await writeFile(
        attachment('trace.md'),
        '# Trace\n\n[Notes](' + url + ') ![remote](https://example.org/remote.png)\n',
      )
      const app = await launchApp({
        env: { ...process.env, HOME: home, KIROKU_DATA_DIR: join(home, 'profile') },
      })
      t.after(async () => {
        await app.close()
        await rm(home, { recursive: true, force: true })
      })
      const page = await app.firstWindow()
      page.setDefaultTimeout(5500)
      if (systemClipboard) {
        // Playwright page.evaluate can itself grant activation. Run from main instead.
        const denied = await app.evaluate(async ({ BrowserWindow, clipboard }) => {
          const window = BrowserWindow.getAllWindows()[0]
          if (!window.isVisible()) await new Promise((resolve) => window.once('show', resolve))
          window.focus()
          const contents = window.webContents
          const before = await clipboard.readText()
          if (!contents.isFocused()) return false
          const result = await contents.executeJavaScript(
            "!document.hasFocus() ? 'unfocused' : navigator.userActivation.isActive ? 'active' : navigator.clipboard.writeText('non-gesture test').then(() => 'allowed', error => error.name)",
          )
          return result === 'NotAllowedError' && (await clipboard.readText()) === before
        })
        assert.equal(denied, true)
      }
      const requests = []
      page.on('request', (request) => {
        if (/^https?:/.test(request.url())) requests.push(request.url())
      })
      await app.evaluate(({ dialog, shell, BrowserWindow }, root) => {
        dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [root] })
        globalThis.actions = []
        shell.openExternal = async (href) => {
          globalThis.actions.push(href)
        }
        shell.showItemInFolder = (path) => globalThis.actions.push(path)
        BrowserWindow.getAllWindows()[0].setSize(1230, 790)
      }, collection)
      const png = await page.evaluate(() => {
        const canvas = document.createElement('canvas')
        canvas.width = 1600
        canvas.height = 900
        canvas.getContext('2d').fillRect(0, 0, 600, 600)
        return canvas.toDataURL().split(',')[1]
      })
      await writeFile(attachment('week.png'), Buffer.from(png, 'base64'))
      const actions = () => app.evaluate(() => globalThis.actions)
      if (!systemClipboard) {
        await page.evaluate(() => {
          navigator.clipboard.writeText = async (text) => {
            window.copiedText = text
          }
        })
      }
      // The initial watcher reconciliation invalidates open confirmation IDs.
      await page.evaluate(() => {
        window.kiroku.onCollectionChanged(() => {
          window.reconciled = true
        })
      })
      await page.getByRole('button', { name: /Open Existing Collection|打开已有集合/ }).click()
      await page.waitForFunction(() => window.reconciled)
      await page.locator('.refresh-controls button:enabled').first().waitFor()
      await page.locator('.rows button').filter({ hasText: '002' }).click()
      const body = page.locator('article .prose')
      await body.locator('.web-link').filter({ hasText: 'Calendar site' }).click()
      assert.equal(await page.locator('.link-popup p').innerText(), url)
      await page.keyboard.press('Escape')
      await page.locator('.link-popup').waitFor({ state: 'hidden' })
      await body.getByRole('button', { name: 'Week view' }).click()
      await page.locator('.image-preview').click()
      const scale = page.locator('.zoom-percent')
      await scale.waitFor()
      await page.keyboard.press('1')
      await scale.filter({ hasText: '100%' }).waitFor()
      await page.keyboard.press('0')
      await scale.filter({ hasText: '100%' }).waitFor({ state: 'hidden' })
      await page.keyboard.press('Escape')
      await page.locator('.image-preview:focus').waitFor()
      await page.locator('.image-meta button').click()
      await page.locator('.image-controls button').last().click()
      await page.locator('.quick-look[data-expanded=true]').waitFor()
      await page.keyboard.press('Space')
      await page.locator('.image-preview:focus').waitFor()
      const select = async (name) => page.locator('.file-entry').filter({ hasText: name }).click()
      await select('replay.log')
      await page.locator('.evidence-omission').waitFor()
      const parts = await page.locator('.evidence-source pre').allTextContents()
      assert.equal(parts.length, 2)
      assert.ok(parts[0].startsWith('first line') && parts[1].endsWith('last line'))
      await select('trace.md')
      const link = page.locator('.document .web-link')
      await link.press('Enter')
      await page.locator('.link-popup').waitFor()
      await checkCopy(systemClipboard, app, page, page.locator('.link-actions button').first(), url)
      assert.equal(
        await page.evaluate(async () => {
          try {
            await navigator.clipboard.readText()
            return 'allowed'
          } catch (error) {
            return error.name
          }
        }),
        'NotAllowedError',
      )
      await page.keyboard.press('Escape')
      await page.locator('.link-popup').waitFor({ state: 'hidden' })
      await link.click()
      assert.deepEqual(await actions(), [])
      await page.locator('.link-actions button').last().click()
      await page.locator('.link-popup').waitFor({ state: 'hidden' })
      assert.deepEqual(await actions(), [url])
      await page.locator('.evidence-original button').click()
      await page.locator('.evidence-original button:enabled').waitFor()
      assert.deepEqual(await actions(), [url, await realpath(attachment('trace.md'))])
      await select('code.md')
      const blocks = page.locator('.document .code-block')
      const keyword = blocks.first().locator('pre code span').first()
      await keyword.waitFor()
      const color = async (colorScheme) => {
        await page.emulateMedia({ colorScheme })
        return keyword.evaluate((element) => getComputedStyle(element).color)
      }
      assert.notEqual(await color('light'), await color('dark'))
      assert.deepEqual(await blocks.locator('code').allTextContents(), [
        source,
        'sample',
        'raw',
        'text',
        'x'.repeat(2048),
      ])
      await checkCopy(systemClipboard, app, page, blocks.first().locator('.code-copy'), source)
      assert.equal(await blocks.locator('.code-plain').count(), 1)
      await blocks.last().locator('.code-plain').hover()
      await page.locator('.code-tip').waitFor()
      await page.keyboard.press('Escape')
      await page.locator('.code-tip').waitFor({ state: 'hidden' })
      await page.mouse.move(5, 5)
      await blocks.last().locator('.code-copy').focus()
      await page.keyboard.press('Shift+Tab')
      await blocks.last().locator('.code-plain:focus').waitFor()
      await page.locator('.code-tip').waitFor()
      await page.keyboard.press('Escape')
      await page.locator('.code-tip').waitFor({ state: 'hidden' })
      await blocks.last().locator('.code-plain:focus').waitFor()
      assert.deepEqual(requests, [])
    },
  )
}

export function registerSettingsCopy(launchApp, systemClipboard) {
  test(
    'protects damaged preferences and copies only the inspected session snapshot',
    { timeout: 25000 },
    async (t) => {
      const home = await mkdtemp(join(tmpdir(), 'kiroku-settings-'))
      const profile = join(home, 'profile')
      const path = join(profile, 'workspace', 'preferences.json')
      const marker = 'private-stack /Users/test/token=fictional'
      await mkdir(join(profile, 'workspace'), { recursive: true })
      await writeFile(path, marker)
      const app = await launchApp({
        env: { ...process.env, HOME: home, KIROKU_DATA_DIR: profile },
      })
      t.after(async () => {
        await app.close()
        await rm(home, { recursive: true, force: true })
      })
      const page = await app.firstWindow()
      page.setDefaultTimeout(5000)
      const gear = page.locator('.gear.has-warning')
      await gear.click()
      const dialog = page.locator('.preferences')
      assert.equal(
        await dialog.getByRole('combobox', { name: /^(Language|语言)$/ }).isDisabled(),
        true,
      )
      await dialog.locator('.retry').click()
      await dialog.locator('.again').waitFor()
      await page.keyboard.press('Escape')
      await gear.click()
      await dialog.locator('.entry').click()
      await dialog.getByText('×2', { exact: true }).waitFor()
      await dialog.locator('.cta').click()
      const text = dialog.locator('textarea')
      const preview = await text.inputValue()
      assert.match(preview, /DAMAGED_PREFERENCES ×2/)
      assert.doesNotMatch(preview, /private-stack|fictional/)
      await page.evaluate(() => window.kiroku.preferences({ kind: 'read' }))
      await dialog.locator('.clear').waitFor()
      if (!systemClipboard)
        await page.evaluate(() => {
          navigator.clipboard.writeText = async (value) => {
            window.copiedText = value
          }
        })
      await checkCopy(systemClipboard, app, page, dialog.locator('.cta'), preview)
      await dialog.locator('.clear').click()
      assert.match(await text.inputValue(), /DAMAGED_PREFERENCES ×3/)
      await dialog.locator('.back').click()
      await dialog.locator('.clear').click()
      await dialog.locator('.empty').waitFor()
      await dialog.locator('.active').waitFor()
      await dialog.locator('.back').click()
      await dialog.locator('.reset').click()
      await page.keyboard.press('Escape')
      await page.getByRole('alertdialog').waitFor({ state: 'hidden' })
      assert.equal(await readFile(path, 'utf8'), marker)
      await dialog.locator('.reset').click()
      await page.getByRole('alertdialog').locator('.primary').click()
      await dialog.locator('.notice').waitFor({ state: 'hidden' })
      assert.deepEqual(JSON.parse(await readFile(path, 'utf8')), {
        version: 1,
        language: 'system',
        appearance: 'system',
      })
      assert.equal(await gear.count(), 0)
    },
  )
}
