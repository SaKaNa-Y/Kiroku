import { registerActions } from './github-actions.mjs'
import { registerInbox } from './github-inbox.mjs'
import { registerRelated } from './github-related.mjs'
import { registerRelatedAccess } from './github-related-access.mjs'
import { testRelatedRecovery } from './github-related-recovery.mjs'
import { registerReview } from './github-review.mjs'
import { registerReviewDrafts } from './github-review-drafts.mjs'
import { registerReviewStatus } from './github-review-status.mjs'
import { registerChecks } from './github-checks.mjs'
import { registerSync } from './sync.mjs'
import { registerRecap } from './github-recap.mjs'
import { registerWork } from './github-work.mjs'
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, rm, writeFile, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { launch } from './launch.mjs'

async function fixture(t) {
  const home = await mkdtemp(join(tmpdir(), 'kiroku-github-'))
  const profile = join(home, 'profile')
  const env = {
    ...Object.fromEntries(
      Object.entries(process.env).filter(([key]) => !/^(GH|GITHUB)_/.test(key)),
    ),
    HOME: home,
    PATH: home,
    GH_CONFIG_DIR: home,
    KIROKU_DATA_DIR: profile,
  }
  let app = await launch({ env })
  async function restart() {
    await app.close()
    app = await launch({ env })
    return app
  }
  t.after(async () => {
    await app.close()
    await rm(home, { recursive: true, force: true })
  })

  const token = 'github_pat_example'
  await app.evaluate((_, token) => {
    globalThis.fetch = async (url, init) => {
      const auth = new Headers(init?.headers).get('authorization')
      if (
        String(url) !== 'https://api.github.com/user' ||
        (!auth?.endsWith(' ' + token) && !auth?.endsWith(' ghp_other'))
      )
        throw new Error('Unexpected request')
      if (auth.endsWith(' ghp_other')) return Response.json({ id: 43, login: 'different-reader' })
      return Response.json({ id: 42, login: 'example-reader' })
    }
  }, token)

  return { app, token, home, profile, restart }
}

export function registerGitHub() {
  registerWork(fixture)
  registerRelated(fixture)
  registerInbox(fixture)
  registerRelatedAccess(fixture)
  testRelatedRecovery(fixture)
  registerActions(fixture)
  registerReview(fixture)
  registerReviewDrafts(fixture)
  registerReviewStatus(fixture)
  registerChecks(fixture)
  registerRecap(fixture)
  registerSync(fixture)
  test(
    'chooses a named CLI login and keeps it through method changes',
    { timeout: 30000 },
    async (t) => {
      const { app, home, token } = await fixture(t)
      await writeFile(
        join(home, 'gh'),
        `#!/bin/sh
echo "$*" >> "$HOME/requests"
case "$*" in
 "config get user --host github.com") echo terminal-user;;
 "auth status --hostname github.com --json hosts") echo '{"hosts":{"github.com":[{"login":"terminal-user","active":true},{"login":"example-reader","active":false}]}}';;
 "auth token --hostname github.com --user example-reader") echo github_pat_example;;
 *) exit 1;;
esac
`,
        { mode: 0o700 },
      )
      const page = await app.firstWindow()
      page.setDefaultTimeout(6000)
      const click = (selector) => page.locator(selector).first().click()
      const methods = async () =>
        (
          await page.evaluate(() => window.kiroku.githubAccounts({ action: 'list' }))
        ).data.accounts.map((a) => a.method)
      await click('.gear')
      await click('.gh-connect')
      await page.locator('.gh-options .primary').waitFor()
      assert.equal(
        (await readFile(join(home, 'requests'), 'utf8')).trim(),
        'config get user --host github.com',
      )
      await click('.gh-options button:nth-child(2)')
      await page.locator('.gh-options button').filter({ hasText: 'example-reader' }).click()
      await click('.gh-confirm')
      await click('.gh-change')
      assert.deepEqual(await methods(), ['cli'])
      await click('.gh-pat')
      await page.locator('.token-form input[type=password]').fill(token)
      await click('.token-form input[type=checkbox]')
      await click('.token-verify')
      await click('.gh-confirm')
      await click('.gh-change')
      assert.deepEqual(await methods(), ['fine-grained'])
      const bound = page.locator('.gh-options .primary')
      assert.match(await bound.innerText(), /example-reader/)
      await bound.click()
      await click('.gh-confirm')
      await page.locator('.gh-popup').waitFor({ state: 'hidden' })
      assert.deepEqual(await methods(), ['cli'])
      await app.evaluate(() => {
        globalThis.fetch = async () => {
          throw new Error('offline')
        }
      })
      await click('.gh-recheck')
      const alert = page.locator('.gh-settings [role=alert]')
      await alert.filter({ hasText: /Check your connection|请检查网络/ }).waitFor()
      const result = await page.evaluate(() => window.kiroku.githubAccounts({ action: 'list' }))
      const saved = result.data.accounts[0]
      assert.equal(saved.status, 'unreachable')
      assert.equal(saved.state, 'connected')
      assert.ok(saved.verifiedAt > 0)
      const timestamp = await page.evaluate(
        (time) => new Date(time).toLocaleString(),
        saved.verifiedAt,
      )
      assert.ok((await page.locator('.gh-verified').innerText()).includes(timestamp))
      await page.context().setOffline(true)
      await alert.filter({ hasText: /Offline|当前离线/ }).waitFor()
      await page.context().setOffline(false)
      // Network recovery starts a quiet automatic retry after the manual failure.
      const quiet = page.locator('.gh-settings p[role=status]')
      await quiet.filter({ hasText: /Check your connection|请检查网络/ }).waitFor()
      await page.locator('.gh-recheck:enabled').waitFor()
      assert.equal(await alert.count(), 0)
      await page.keyboard.press('Escape')
      await click('.gear')
      await quiet.waitFor()

      if (process.platform === 'darwin') {
        const plan = (window) =>
          window.evaluate(
            async () =>
              (await window.kiroku.githubAccounts({ action: 'list', restore: true })).data.plan,
          )
        const pending = await plan(page)
        assert.equal(pending.retry, 1)
        const next = app.waitForEvent('window', { timeout: 6000 })
        await app.evaluate(({ app, BrowserWindow }) => {
          BrowserWindow.getAllWindows()[0].destroy()
          app.emit('activate')
        })
        const reopened = await next
        reopened.setDefaultTimeout(6000)
        await reopened.locator('.gh-profile').first().waitFor()
        await reopened.locator('.gear').first().click()
        await reopened.locator('.gh-settings p[role=status]').waitFor()
        assert.deepEqual(await plan(reopened), pending)
      }
    },
  )

  test(
    'restores an unfinished offline tutorial without reopening Settings',
    { timeout: 30000 },
    async (t) => {
      const { app, restart } = await fixture(t)
      await app.evaluate(({ BrowserWindow }) => {
        BrowserWindow.getAllWindows()[0].webContents.isFocused = () => true
      })
      const first = await app.firstWindow()
      first.setDefaultTimeout(6000)
      await first.locator('.first .example').click()
      await first.locator('.gh-tip button').click()
      await first.locator('.rows [aria-current=true]').first().waitFor()
      await first.locator('.rows button').filter({ hasText: /002/ }).first().click()
      await first.locator('.gear:visible').first().click()
      await first.locator('.gh-connect').waitFor()
      const restarted = await restart()
      const next = await restarted.firstWindow()
      next.setDefaultTimeout(6000)
      await next.locator('.gh-exit').waitFor()
      assert.match(await next.locator('.rows [aria-current=true]').first().innerText(), /002/)
      assert.equal(await next.locator('.gh-tip,.preferences').count(), 0)
      await restarted.evaluate(({ BrowserWindow }) =>
        BrowserWindow.getAllWindows()[0].setSize(600, 590),
      )
      await next.locator('.back-results').click()
      await next.locator('.rows').first().waitFor()
      const list = await (await restart()).firstWindow()
      list.setDefaultTimeout(6000)
      await list.locator('.rows button').filter({ hasText: /002/ }).first().waitFor()
      assert.equal(await list.locator('.back-results').count(), 0)
      assert.equal(await list.locator('.rows [aria-current=true]').count(), 0)
      await list.locator('.gh-exit').click()
      await list.locator('.gh-launch').waitFor()
    },
  )

  for (const occupied of [false, true])
    test(
      occupied
        ? 'opens Inbox before an occupied Calendar folder and after sign-out'
        : 'opens Inbox after sign-in and starts Calendar only on request',
      { timeout: 30000 },
      async (t) => {
        const { app, token, home } = await fixture(t)
        // The hidden window cannot have native focus. Keep the real transient activation check.
        await app.evaluate(({ BrowserWindow }) => {
          BrowserWindow.getAllWindows()[0].webContents.isFocused = () => true
        })
        const page = await app.firstWindow()
        page.setDefaultTimeout(6000)
        const click = (selector) => page.locator(selector).first().click()
        await click('.gh-launch')
        await click('.gh-back')
        await page.locator('.first .open').first().waitFor()
        const connect = async () => {
          await click('.gh-launch')
          await click('.gh-pat')
          await page.locator('.token-form input[type=password]').fill(token)
          await click('.token-form input[type=checkbox]')
          await click('.token-verify')
          await click('.gh-confirm')
          await page.locator('.inbox-window').waitFor()
          await page.keyboard.press('Escape')
          await page.locator('.inbox-window').waitFor({ state: 'hidden' })
        }
        const path = join(home, 'Kiroku', 'examples')
        if (occupied) await mkdir(path, { recursive: true })
        await connect()
        assert.equal(existsSync(path), occupied)
        await click('.first .example')
        if (occupied) {
          await click('.example-dialog .close')
        } else {
          await page.locator('.gh-tip').waitFor()
          await page.locator('.inbox-baseline').waitFor()
          // Calendar 002 has a hold, but the original retry lacks structured comparison facts.
          assert.deepEqual((await page.locator('.inbox-baseline').innerText()).match(/\d+/g), [
            '2',
            '1',
            '1',
            '0',
          ])
          await click('.inbox-baseline button:last-child')
          const selected = page.locator('.rows [aria-current=true]').first()
          await selected.waitFor()
          assert.match(await selected.innerText(), /001/)
          await click('.gh-tip button')
          await click('nav .gh-profile')
          await page.locator('.gh-signout').waitFor()
          await page.locator('.gh-details .gh-change').click()
          await page.locator('.preferences .gh-recheck').waitFor()
          await page.keyboard.press('Escape')
          await page.locator('.preferences').waitFor({ state: 'hidden' })
          await click('nav .gh-profile')
          await page.locator('.gh-details').waitFor()
          await app.evaluate(({ shell }) => {
            globalThis.profileLinks = []
            shell.openExternal = async (url) => {
              globalThis.profileLinks.push(url)
              if (globalThis.profileLinks.length === 1) throw new Error('Browser unavailable')
            }
            const original = globalThis.fetch
            globalThis.fetch = async () => {
              globalThis.fetch = original
              return new Response(null, { status: 503 })
            }
          })
          await click('.gh-details .gh-recheck')
          const service = page.getByText(/GitHub is temporarily unavailable|GitHub 暂时不可用/)
          const linkError = page.getByText(
            /Could not open the GitHub profile|无法打开 GitHub 个人资料/,
          )
          await service.waitFor()
          await click('.gh-details .gh-link')
          await linkError.waitFor()
          assert.ok(await service.isVisible())
          await click('.gh-details .gh-link')
          await linkError.waitFor({ state: 'hidden' })
          assert.ok(await service.isVisible())

          // The same login now resolves to a different numeric identity.
          await app.evaluate(() => {
            const original = globalThis.fetch
            globalThis.fetch = async () => {
              globalThis.fetch = original
              return Response.json({ id: 43, login: 'example-reader' })
            }
          })
          await click('.gh-details .gh-recheck')
          await page.locator('.gh-details .gh-link').waitFor({ state: 'detached' })
          const denied = await page.evaluate(async () => {
            const { data } = await window.kiroku.githubAccounts({ action: 'list' })
            const { state, version } = data.accounts[0]
            const active = navigator.userActivation.isActive
            const result = await window.kiroku.githubAccounts({ action: 'open-profile', version })
            return [state, active, result.error?.code]
          })
          assert.deepEqual(denied, ['paused', true, 'ACCESS_DENIED'])
          assert.deepEqual(
            await app.evaluate(() => globalThis.profileLinks),
            Array(2).fill('https://github.com/example-reader'),
          )
          await page.keyboard.press('Escape')
          await page.locator('.gh-details').waitFor({ state: 'hidden' })
          assert.match(await selected.innerText(), /001/)
          await click('.gh-exit')
        }
        await page.locator('.first .gh-profile').waitFor()
        assert.equal(existsSync(path), true)
        await click('.first .gh-profile')
        await click('.gh-signout')
        await click('.gh-remove')
        await page.keyboard.press('Escape')
        await rm(path, { recursive: true })
        await connect()
        await page.locator('.first .gh-profile').waitFor()
        assert.equal(existsSync(path), false)
        assert.equal(
          (await page.evaluate(() => window.kiroku.listConnections())).data.items.length,
          0,
        )
      },
    )

  test('confirms a session token in Settings and signs out', { timeout: 30000 }, async (t) => {
    const { app, token, profile } = await fixture(t)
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
    const startChange = async () => {
      await page.locator('.gh-change').click()
      await page.locator('.gh-pat').click()
      await remember.uncheck()
    }
    const verify = async (value) => {
      await field.fill(value)
      await page.locator('.token-form button[type=submit]').click()
    }
    await page.locator('.gh-change').click()
    await page.locator('.gh-options .primary').click()
    assert.match(
      await page.locator('.gh-flow [role=alert]').innerText(),
      /Check GitHub CLI|请检查 GitHub CLI/,
    )
    assert.deepEqual(await list(), connected)
    await page.locator('.gh-pat').click()
    await remember.uncheck()
    await verify('ghp_other')
    await page.locator('.gh-flow [role=alert]').waitFor()
    assert.deepEqual(await list(), connected)
    await verify(token)
    await page.locator('.gh-confirm').waitFor()
    assert.match(await page.locator('.gh-review').innerText(), /token connection|令牌连接/)
    await page.keyboard.press('Escape')
    await page.locator('.gh-popup').waitFor({ state: 'hidden' })
    assert.deepEqual(await list(), connected)
    await startChange()
    await verify(token)
    await page.locator('.gh-confirm').click()
    await page.locator('.gh-popup').waitFor({ state: 'hidden' })
    const updated = (await list()).data.accounts
    assert.equal(updated.length, 1)
    assert.equal(updated[0].id, 42)
    assert.notEqual(updated[0].version, connected.data.accounts[0].version)
    await app.evaluate(() => {
      const original = globalThis.fetch
      const pending = Promise.withResolvers()
      globalThis.fetch = async () => {
        globalThis.fetch = original
        return pending.promise
      }
      globalThis.rejectToken = () => pending.resolve(new Response(null, { status: 401 }))
    })
    await page.locator('.gh-recheck').click()
    await page.locator('.preferences .entry').click()
    await page.locator('.preferences .back').click()
    await page.locator('.gh-settings [role=status]').waitFor()
    assert.equal(await page.locator('.gh-recheck').isDisabled(), true)
    await app.evaluate(() => globalThis.rejectToken())
    assert.match(
      await page.locator('.gh-settings p').innerText(),
      /Kiroku paused access with this token|此令牌暂时无法使用/,
    )
    assert.equal((await list()).data.accounts[0].state, 'paused')
    await startChange()
    await verify(token)
    await page.locator('.gh-confirm').click()
    await page.locator('.gh-popup').waitFor({ state: 'hidden' })
    assert.equal((await list()).data.accounts[0].state, 'connected')
    await page.locator('.gh-signout').click()
    await page
      .locator('.gh-popup')
      .getByText(
        /Unpublished review drafts stay encrypted on this Mac.*this account|未发布的评审草稿仍会加密保存在此 Mac 上.*同一账号/,
      )
      .waitFor()
    await page.locator('.gh-remove').click()
    await page.locator('.gh-connect').waitFor()
    assert.deepEqual(await list(), empty)
  })
}
