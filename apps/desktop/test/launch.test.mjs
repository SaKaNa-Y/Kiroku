import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import electron from 'electron'
import { _electron } from 'playwright-core'

test('the built window runs offline in its own profile', { timeout: 45000 }, async (t) => {
  const home = await mkdtemp(join(tmpdir(), 'kiroku-test-'))
  const profile = join(home, 'profile')
  const application = await _electron.launch({
    executablePath: electron,
    args: ['.'],
    env: {
      ...process.env,
      HOME: home,
      KIROKU_DATA_DIR: profile,
      ELECTRON_RENDERER_URL: 'http://127.0.0.1:1',
    },
  })
  t.after(async () => {
    await application.close()
    await rm(home, { recursive: true, force: true })
  })
  const page = await application.firstWindow()
  page.setDefaultTimeout(6000)
  await page.getByRole('heading', { name: 'Kiroku' }).waitFor()
  assert.match(page.url(), /^file:/)

  const state = await application.evaluate(({ app, BrowserWindow }) => {
    const prefs = BrowserWindow.getAllWindows()[0].webContents.getLastWebPreferences()
    return {
      profile: app.getPath('userData'),
      session: app.getPath('sessionData'),
      sandbox: prefs.sandbox,
      isolated: prefs.contextIsolation,
      node: prefs.nodeIntegration,
    }
  })
  assert.deepEqual(state, { profile, session: profile, sandbox: true, isolated: true, node: false })
  assert.equal(await page.evaluate(() => typeof window.require), 'undefined')
  assert.deepEqual(await page.evaluate(() => Object.keys(window.kiroku)), ['getSystemLanguage'])
  const language = await page.evaluate(() => window.kiroku.getSystemLanguage())
  assert.equal(language.ok, true)
  assert.equal(await page.locator('html').getAttribute('lang'), language.data)
  assert.deepEqual(await page.evaluate(() => window.kiroku.getSystemLanguage('unexpected')), {
    ok: false,
    error: 'invalid-request',
  })

  const radio = (name) => page.getByRole('radio', { name, exact: true })
  await radio('English').click()
  await page.getByRole('radiogroup', { name: 'Language' }).waitFor()
  await radio('Light').click()
  const background = () =>
    page.locator('main').evaluate((element) => getComputedStyle(element).backgroundColor)
  const light = await background()
  await radio('English').press('ArrowRight')
  await page.getByRole('radiogroup', { name: '外观' }).waitFor()
  assert.equal(await page.locator('html').getAttribute('lang'), 'zh-Hans')
  assert.equal(
    await radio('简体中文').evaluate((element) => element === document.activeElement),
    true,
  )
  await radio('深色').click()
  assert.notEqual(await background(), light)
  assert.equal(await radio('深色').getAttribute('aria-checked'), 'true')
  await page
    .getByRole('radiogroup', { name: '语言' })
    .getByRole('radio', { name: '跟随系统' })
    .click()
  await page.waitForFunction((value) => document.documentElement.lang === value, language.data)

  assert.equal(
    await application.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].isVisible()),
    true,
  )
  await assert.rejects(
    application.evaluate(({ session }) => session.defaultSession.fetch('http://127.0.0.1:5173/')),
    /ERR_BLOCKED_BY_CLIENT/,
  )
  assert.equal(await page.evaluate(() => window.open('about:blank') === null), true)
  assert.equal(
    await application.evaluate(({ BrowserWindow }) => {
      const contents = BrowserWindow.getAllWindows()[0].webContents
      return new Promise((resolve) => {
        contents.once('will-navigate', (event) => resolve(event.defaultPrevented))
        void contents.executeJavaScript("location.assign('blocked.html')")
      })
    }),
    true,
  )
  assert.equal(application.windows().length, 1)
  await page.close()
  assert.equal(page.isClosed(), true)
})
