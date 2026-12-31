import assert from 'node:assert/strict'
import { test } from 'node:test'
import { join } from 'node:path'
import { readFile, writeFile } from 'node:fs/promises'
import { fakeStorage, prepareWork } from './github-work.mjs'

export async function prepareInbox(context) {
  await fakeStorage(context.app)
  const page = await prepareWork(context)
  await context.app.evaluate(() => {
    const request = globalThis.fetch
    const active = [5, 0, 6, 4, 2].map((position, index) => {
      const entry = globalThis.workNodes[position]
      const repo = entry.repository.nameWithOwner
      const base = 'https://api.github.com/repos/' + repo
      const reason = ['mention', 'ci_activity', 'assign', 'review_requested', 'subscribed'][index]
      return {
        id: String(5301 + index),
        updated_at: entry.updatedAt,
        reason,
        unread: index !== 4,
        repository: { full_name: repo },
        subject: {
          type: entry.__typename,
          title: entry.title,
          url: base + (entry.__typename === 'Issue' ? '/issues/' : '/pulls/') + entry.number,
          latest_comment_url: base + '/issues/comments/' + (index === 1 ? '122' : '121'),
        },
      }
    })
    const done = []
    globalThis.notificationRequests = []
    globalThis.fetch = async (url, init) => {
      const { pathname, searchParams } = new URL(url)
      if (!pathname.startsWith('/notifications')) return request(url, init)
      if (!new Headers(init?.headers).get('authorization')?.endsWith(' github_pat_example'))
        throw Error('Unexpected reader')
      const method = init.method ?? 'GET'
      globalThis.notificationRequests.push(method + ' ' + pathname)
      if (pathname === '/notifications' && method === 'GET')
        return Response.json(searchParams.get('is_done') === 'true' ? done : active, {
          headers: { 'x-poll-interval': '120' },
        })
      const item = active.find((row) => pathname === '/notifications/threads/' + row.id)
      if (!item) throw Error('Unexpected notification')
      if (method === 'GET') return Response.json(item)
      if (method === 'PATCH') {
        item.unread = false
        return new Response(null, { status: 205 })
      }
      if (method === 'DELETE') {
        done.push(...active.splice(active.indexOf(item), 1))
        return new Response(null, { status: 204 })
      }
      throw Error('Unsupported write')
    }
  })
  await page.getByRole('button', { name: 'Inbox', exact: true }).click()
  await page.getByLabel('Read account notifications').check()
  await page.locator('.triage-open').first().waitFor()
  return page
}

export function registerInbox(fixture) {
  test(
    'keeps the Inbox filter and retires earlier permissions on CLI rotation',
    { timeout: 30000 },
    async (t) => {
      const context = await fixture(t)
      const page = await prepareInbox(context)
      const button = (name) => page.getByRole('button', { name, exact: true })
      await page.keyboard.press('Escape')
      await page.locator('.gear').click()
      await button('Inbox rules').click()
      await page.getByLabel('Enable noise reduction').check()
      await button('Apply changes').click()
      await button('Cancelled CI runs · Preview access').click()
      await page.getByLabel('Remember this authorization on this Mac').check()
      await button('Allow this rule for new activity').click()
      await button('Cancelled CI runs · Revoke access').waitFor()
      await page.locator('.triage-reader-bar button').first().click()
      await page.locator('.triage-nav button[aria-pressed]').filter({ hasText: 'Unread' }).click()
      await page.getByRole('searchbox').fill('night')
      await writeFile(join(context.home, 'gh'), '#!/bin/sh\necho github_pat_renewed\n', {
        mode: 0o700,
      })
      await context.app.evaluate(() => {
        const original = globalThis.fetch
        globalThis.fetch = async (url, init) => {
          const headers = new Headers(init?.headers)
          if (headers.get('authorization')?.endsWith(' github_pat_renewed'))
            headers.set('authorization', 'Bearer github_pat_example')
          return original(url, { ...init, headers })
        }
      })
      await page.evaluate(async () => {
        const { accounts } = (await window.kiroku.githubAccounts({ action: 'list' })).data
        await window.kiroku.githubAccounts({ action: 'recheck', version: accounts[0].version })
      })
      await button('Review automatic Done access').waitFor()
      assert.equal(await page.getByRole('searchbox').inputValue(), 'night')
      assert.equal(await button('Unread').getAttribute('aria-pressed'), 'true')
      await button('Review automatic Done access').click()
      await button('Cancelled CI runs · Preview access').waitFor()
      assert.equal(await button('Cancelled CI runs · Revoke access').count(), 0)
      assert.deepEqual(
        await context.app.evaluate(() =>
          globalThis.notificationRequests.filter((row) => !row.startsWith('GET')),
        ),
        [],
      )
    },
  )

  test(
    'preserves the selected Records group during a refresh and restores Inbox on relaunch',
    { timeout: 35000 },
    async (t) => {
      const { app, home, restart } = await fixture(t)
      const page = await app.firstWindow()
      page.setDefaultTimeout(7500)
      await app.evaluate(({ BrowserWindow }) => {
        BrowserWindow.getAllWindows()[0].webContents.isFocused = () => true
      })
      await page.evaluate(() => window.kiroku.preferences({ kind: 'set', language: 'en' }))
      await page.locator('.first .example:enabled').click()
      await page.locator('.inbox-baseline').waitFor()
      await page.locator('.toolbar .inbox-entry').click()
      const path = join(home, 'Kiroku/examples/calendar/improvements/005-return-to-today/record.md')
      const original = await readFile(path, 'utf8')
      const add = async (steps) =>
        writeFile(
          path,
          original.replace(
            '## 2001-03-16',
            steps.map((text) => '- **Next action** `now` ' + text + '\n').join('') +
              '\n## 2001-03-16',
          ),
        )
      const actions = ['Check shortcut hints.', 'Try an external keyboard.']
      await add(actions)
      const row = page.locator('.triage-open').filter({ hasText: 'Return to today' })
      await row.click()
      const mark = page.getByRole('button', { name: 'Mark 2 as read' })
      await mark.waitFor()
      await add([...actions, 'Check another layout.'])
      const arrivals = page.getByRole('button', { name: 'New notices (1)' })
      await arrivals.waitFor()
      assert.equal(await row.count(), 1)
      assert.ok(await mark.isVisible())
      await arrivals.click()
      assert.equal(await row.count(), 2)
      await mark.click()
      await page.locator('.triage-open .triage-dot').waitFor()
      const due = await page.evaluate(() => {
        const key = Object.keys(localStorage).find((k) => k.startsWith('kiroku.record-inbox.v1.'))
        const history = JSON.parse(localStorage.getItem(key))
        const item = history.events.at(-1)
        item.remindAt = Date.now() - 1000
        localStorage.setItem(key, JSON.stringify(history))
        return item.id
      })
      const next = await restart()
      const restored = await next.firstWindow()
      await restored.locator('.inbox-window .triage-open').first().waitFor({ timeout: 7500 })
      assert.equal(await restored.locator('.triage-open').count(), 2)
      assert.equal(await restored.locator('.triage-open .triage-dot').count(), 1)
      assert.equal(await restored.locator('.inbox-baseline').count(), 0)
      await restored.getByRole('button', { name: 'Records reminders due (1) · View' }).click()
      await restored.waitForFunction((id) => document.activeElement?.dataset.notice === id, due)
      await restored.keyboard.press('Enter')
      await restored
        .locator('.recap-preview pre mark')
        .filter({ hasText: 'Try an external keyboard.' })
        .waitFor({ timeout: 4000 })
    },
  )
  test(
    'drops a private recent visit when Inbox loses access after the workspace closes',
    { timeout: 30000 },
    async (t) => {
      const context = await fixture(t)
      const page = await prepareInbox(context)
      const closeInbox = async () => {
        await page.locator('.inbox-window > header .work-back').click()
        await page.locator('.inbox-window').waitFor({ state: 'hidden' })
      }
      await closeInbox()
      await page.locator('.work-entry').click()
      const title = 'Recalculate night transfers'
      await page.locator('.work-row').filter({ hasText: title }).click()
      await page.locator('.work-reader h2').filter({ hasText: title }).waitFor()
      await page.locator('.work-toolbar .work-back').first().click()
      await page.locator('.github-work').waitFor({ state: 'hidden' })
      await context.app.evaluate(() => {
        const original = globalThis.fetch
        globalThis.fetch = async (url, init) => {
          const variables = init?.body && JSON.parse(init.body).variables
          if (variables?.number === 81)
            return Response.json({
              data: { viewer: { databaseId: 42 }, repository: { issueOrPullRequest: null } },
            })
          const response = await original(url, init)
          if (!variables?.authored) return response
          const data = await response.json()
          data.data.reviews = {
            nodes: [],
            issueCount: 0,
            pageInfo: { hasNextPage: false, endCursor: null },
          }
          return Response.json(data)
        }
      })
      await page.locator('.inbox-entry').click()
      const row = page.locator('.triage-open').filter({ hasText: title })
      await row.click()
      await row.waitFor({ state: 'hidden' })
      await closeInbox()
      await page.locator('.work-entry').click()
      await page.locator('.work-row').first().waitFor()
      assert.doesNotMatch(
        await page.locator('.github-work').textContent(),
        /Recalculate night transfers/,
      )
    },
  )
  test(
    'pages through earlier Inbox comments without repeating the preview or acknowledging it',
    { timeout: 30000 },
    async (t) => {
      const context = await fixture(t)
      const page = await prepareInbox(context)
      await context.app.evaluate(() => {
        const fetch = globalThis.fetch
        globalThis.fetch = async (url, init) => {
          const response = await fetch(url, init)
          if (!String(url).endsWith('/graphql')) return response
          const data = await response.json()
          const comments = data.data?.repository?.issueOrPullRequest?.comments
          if (!comments) return Response.json(data)
          const { query, variables } = JSON.parse(init.body)
          comments.pageInfo = { hasPreviousPage: true, startCursor: 'page-two' }
          if (query.startsWith('query InboxHistory')) {
            const first = comments.nodes[0]
            if (variables.before === 'page-two') {
              comments.nodes = [{ ...first, id: 'IC_first', bodyText: 'Original proposal' }]
              comments.pageInfo = { hasPreviousPage: false, startCursor: null }
            } else
              comments.nodes.unshift({
                ...first,
                id: 'IC_middle',
                bodyText: 'Follow up on the route',
              })
          }
          return Response.json(data)
        }
      })
      await page.locator('.triage-open').filter({ hasText: 'Recalculate night transfers' }).click()
      const older = page.getByRole('button', { name: 'Load earlier comments' })
      await older.click()
      await page.getByText('Follow up on the route').waitFor()
      await older.click()
      await page.getByText('Original proposal').waitFor()
      assert.equal(await older.count(), 0)
      assert.equal(
        await page.getByText('Please include a case across midnight.', { exact: true }).count(),
        1,
      )
      assert.equal(
        await context.app.evaluate(() =>
          globalThis.notificationRequests.some((row) => !row.startsWith('GET')),
        ),
        false,
      )
    },
  )
  test(
    'closes an unsubscribe confirmation when an in-flight refresh loses access',
    { timeout: 25000 },
    async (t) => {
      const context = await fixture(t)
      const page = await prepareInbox(context)
      const manual = page.getByLabel('Allow manual notification actions')
      await manual.check()
      await page.getByRole('button', { name: 'Refresh notifications' }).waitFor()
      await context.app.evaluate(() => {
        const original = globalThis.fetch
        globalThis.fetch = async (url, init) => {
          if (new URL(url).pathname === '/notifications') {
            await new Promise((resolve) => {
              globalThis.finishInboxRefresh = resolve
            })
            return Response.json({ message: 'Forbidden' }, { status: 403 })
          }
          return original(url, init)
        }
      })
      await page.getByRole('button', { name: 'Refresh notifications' }).click()
      const title = 'Recalculate night transfers'
      await page.locator('.triage-row').filter({ hasText: title }).getByRole('checkbox').check()
      await page.locator('.triage-bulk summary').click()
      await page.locator('.triage-bulk button').filter({ hasText: 'Unsubscribe' }).click()
      await page.locator('.triage-panel li').filter({ hasText: title }).waitFor()
      await context.app.evaluate(() => globalThis.finishInboxRefresh())
      await page.locator('.triage-open').first().waitFor({ state: 'detached' })
      assert.equal(await page.locator('.triage-panel').count(), 0)
      assert.equal(await page.getByText(title, { exact: false }).count(), 0)
      assert.deepEqual(
        await context.app.evaluate(() =>
          globalThis.notificationRequests.filter((row) => !row.startsWith('GET')),
        ),
        [],
      )
    },
  )

  test(
    'triages a GitHub notification only after the selected conversation is visible',
    { timeout: 30000 },
    async (t) => {
      const context = await fixture(t)
      const page = await prepareInbox(context)
      const changes = () =>
        context.app.evaluate(() =>
          globalThis.notificationRequests.filter((row) => !row.startsWith('GET')),
        )
      const button = (name) => page.getByRole('button', { name, exact: true })
      const row = (title) => page.locator('.triage-open').filter({ hasText: title })
      await row('Recalculate night transfers').click()
      assert.equal(
        await page
          .locator('.triage-reader-bar')
          .getByRole('button', { name: 'Done', exact: true })
          .isDisabled(),
        true,
      )
      await page.locator('.triage-commands summary').click()
      await button('Save on this device').click()
      await button('Remove bookmark').waitFor()
      await page.getByLabel('Mark as read when I open a conversation').check()
      await page.getByLabel('Allow manual notification actions').check()
      assert.deepEqual(await changes(), [])
      // A hidden Electron window has no native focus. Exercise the actual DOM observer.
      await page.evaluate(() => Object.defineProperty(document, 'hasFocus', { value: () => true }))
      await row('Support exceptions').click()
      await page.getByText('The latest activity could not be verified.', { exact: false }).waitFor()
      assert.deepEqual(await changes(), [])
      await row('Recalculate night transfers').click()
      await page.locator('.triage-embedded [data-comment]').waitFor()
      await row('Recalculate night transfers').locator('.triage-dot').waitFor({ state: 'detached' })
      await page.locator('.triage-commands summary').click()
      await page.locator('.triage-commands[open] summary').press('Alt+KeyX')
      await page.keyboard.press('Shift+Tab')
      await page.locator('.triage-reader-bar button:focus').waitFor()
      await page.keyboard.press('Alt+KeyX')
      await button('Remove bookmark').waitFor()
      await page.locator('.triage-commands summary').click()
      assert.deepEqual(await changes(), ['PATCH /notifications/threads/5301'])
      await page
        .locator('.triage-reader-bar')
        .getByRole('button', { name: 'Done', exact: true })
        .click()
      await row('Recalculate night transfers').waitFor({ state: 'detached' })
      await page.locator('.triage-nav').getByRole('button', { name: 'Done', exact: true }).click()
      await row('Recalculate night transfers').waitFor()
      assert.deepEqual(await changes(), [
        'PATCH /notifications/threads/5301',
        'DELETE /notifications/threads/5301',
      ])
    },
  )

  test(
    'opens notification rules from Settings and keeps bookmarks optional at sign-out',
    { timeout: 30000 },
    async (t) => {
      const context = await fixture(t)
      const page = await prepareInbox(context)
      const button = (name) => page.getByRole('button', { name, exact: true })
      await page.locator('.triage-open').filter({ hasText: 'Recalculate night transfers' }).click()
      await page.locator('.triage-commands summary').click()
      await button('Save on this device').click()
      await button('Remove bookmark').waitFor()
      await page.keyboard.press('Escape')
      await page.locator('.gear').click()
      await button('Inbox rules').click()
      await page.getByLabel('Enable noise reduction').check()
      await page.getByText('Automatic GitHub Done', { exact: true }).first().waitFor()
      await button('Apply changes').click()
      await button('Cancelled CI runs · Preview access').click()
      const remember = page.getByLabel('Remember this authorization on this Mac')
      const away = page.getByLabel(
        'On return, automatically handle notifications received while away',
      )
      assert.equal(await remember.isChecked(), false)
      assert.equal(await away.count(), 0)
      await remember.check()
      assert.equal(await away.isChecked(), false)
      await away.check()
      await button('Allow this rule for new activity').click()
      await button('Cancelled CI runs · Revoke access').waitFor()
      await page
        .locator('.triage-rules button')
        .filter({ hasText: 'Preview access' })
        .first()
        .click()
      assert.equal(await remember.isChecked(), false)
      assert.equal(await away.count(), 0)
      await page.keyboard.press('Escape')
      await page.locator('.gear').click()
      await page.locator('.gh-signout').click()
      const option = page.getByLabel('Delete local GitHub bookmarks (1)')
      assert.equal(await option.isChecked(), false)
      await option.check()
      await page.locator('.gh-remove').click()
      await page.locator('.gh-connect').waitFor()
      assert.deepEqual(
        await context.app.evaluate(() =>
          globalThis.notificationRequests.filter((row) => !row.startsWith('GET')),
        ),
        [],
      )
    },
  )
}
