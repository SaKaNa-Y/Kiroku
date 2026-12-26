import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { launch } from './launch.mjs'

export function registerGitHub() {
  test('confirms a session token in Settings and signs out', { timeout: 30000 }, async (t) => {
    const home = await mkdtemp(join(tmpdir(), 'kiroku-github-'))
    const profile = join(home, 'profile')
    const app = await launch({
      env: {
        ...Object.fromEntries(
          Object.entries(process.env).filter(([key]) => !/^(GH|GITHUB)_/.test(key)),
        ),
        HOME: home,
        PATH: home,
        GH_CONFIG_DIR: home,
        KIROKU_DATA_DIR: profile,
      },
    })
    t.after(async () => {
      await app.close()
      await rm(home, { recursive: true, force: true })
    })

    const token = 'github_pat_example'
    await app.evaluate((_, token) => {
      globalThis.fetch = async (url, init) => {
        const auth = new Headers(init?.headers).get('authorization')
        if (String(url) !== 'https://api.github.com/user' || !auth?.endsWith(' ' + token))
          throw new Error('Unexpected request')
        return Response.json({ id: 42, login: 'example-reader' })
      }
    }, token)
    const page = await app.firstWindow()
    page.setDefaultTimeout(6000)
    const list = () => page.evaluate(() => window.kiroku.githubAccounts({ action: 'list' }))
    const empty = { status: 'ok', data: { kind: 'accounts', accounts: [] } }
    await page.locator('.gear').click()
    await page.locator('.gh-connect').click()
    await page.locator('.gh-pat').click()
    const field = page.locator('.token-form input[type=password]')
    const remember = page.locator('.token-form input[type=checkbox]')
    assert.equal(await remember.isChecked(), true)
    await field.fill(token)
    await remember.uncheck()
    const position = await field.boundingBox()
    await page.locator('.token-help').click()
    await page.locator('.token-guide').waitFor()
    await page.locator('.token-types button').last().click()
    assert.deepEqual(await field.boundingBox(), position)
    await page.locator('.token-guide-title button').click()
    assert.equal(await field.inputValue(), token)
    assert.equal(await remember.isChecked(), false)

    const submitted = await field.elementHandle()
    await page.locator('.token-form button[type=submit]').click()
    await page.locator('.gh-confirm').waitFor()
    assert.equal(await submitted.evaluate((input) => input.value), '')
    assert.match(await page.locator('body').innerText(), /example-reader/)
    assert.deepEqual(await list(), empty)
    await page.locator('.gh-back').click()
    assert.equal(await remember.isChecked(), false)
    assert.equal(await field.inputValue(), '')
    await field.fill(token)
    await page.locator('.token-form button[type=submit]').click()
    await page.locator('.gh-confirm').click()
    await page.locator('.gh-signout').waitFor()
    const connected = await list()
    assert.deepEqual(
      connected.data.accounts.map(({ login, sessionOnly }) => ({ login, sessionOnly })),
      [{ login: 'example-reader', sessionOnly: true }],
    )
    assert.equal(existsSync(join(profile, 'github-accounts.json')), false)
    await page.locator('.gh-signout').click()
    await page.locator('.gh-remove').click()
    await page.locator('.gh-connect').waitFor()
    assert.deepEqual(await list(), empty)
  })
}
