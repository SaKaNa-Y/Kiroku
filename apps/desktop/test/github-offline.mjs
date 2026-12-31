import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fakeStorage, prepareWork } from './github-work.mjs'

export async function prepareOffline(context) {
  const { app } = context
  await fakeStorage(app)
  const page = await prepareWork(context)
  await app.evaluate(() => {
    const upstream = globalThis.fetch
    const entry = globalThis.workNodes[5]
    const page = (nodes) => ({
      totalCount: nodes.length,
      nodes,
      pageInfo: { hasNextPage: false, endCursor: null },
    })
    const reply = {
      id: 'IC_reply',
      author: { login: 'sam' },
      createdAt: entry.updatedAt,
      body: 'Please include a case across midnight.',
    }
    globalThis.offlineReads = []
    globalThis.offlineWrites = []
    globalThis.offlineChange = false
    globalThis.denyCopy = false
    globalThis.fetch = async (url, init) => {
      const path = new URL(url).pathname
      if (path === '/repos/demo/transit/pulls/81/files' && init.method === 'GET') {
        globalThis.offlineReads.push('files')
        return Response.json([
          {
            filename: 'src/schedule.ts',
            sha: 'b'.repeat(40),
            status: 'modified',
            additions: 1,
            deletions: 1,
            patch: '@@ -41 +41 @@\n-return lastDeparture\n+return nextDeparture',
          },
        ])
      }
      const query = path === '/graphql' ? JSON.parse(init.body).query : ''
      if (
        (init.method && init.method !== 'GET' && path !== '/graphql') ||
        query.startsWith('mutation')
      )
        globalThis.offlineWrites.push(path)
      if (query.startsWith('query WorkThread')) {
        const response = await (await upstream(url, init)).json()
        const item = response.data.repository?.issueOrPullRequest
        if (!item || item.number !== entry.number) return Response.json(response)
        item.baseRefOid = 'c'.repeat(40)
        item.reviewCount = { totalCount: 0 }
        item.threadCount = { totalCount: 0 }
        if (globalThis.offlineChange)
          item.comments.nodes.push({
            id: 'IC_2',
            author: reply.author,
            createdAt: entry.updatedAt,
            bodyText: 'Checked the last train.',
          })
        item.comments.totalCount = item.comments.nodes.length
        return Response.json(response)
      }
      if (!query.startsWith('query KirokuOffline')) return upstream(url, init)
      globalThis.offlineReads.push(query.split('(')[0])
      const viewer = { databaseId: 42, login: 'example-reader' }
      if (globalThis.denyCopy)
        return Response.json({
          data: { viewer, repository: null },
          errors: [{ type: 'FORBIDDEN', path: ['repository'] }],
        })
      const comments = page(
        globalThis.offlineChange
          ? [reply, { ...reply, id: 'IC_2', body: 'Checked the last train.' }]
          : [reply],
      )
      const pullRequest = {
        ...entry,
        state: 'OPEN',
        baseRefOid: 'c'.repeat(40),
        changedFiles: 1,
        commentCount: { totalCount: comments.totalCount },
        comments,
        reviewCount: { totalCount: 0 },
        reviews: page([]),
        threadCount: { totalCount: 0 },
        reviewThreads: page([]),
        body: 'Add a regression case for the next departure.',
      }
      return Response.json({
        data: {
          viewer,
          repository: { id: 'R_TRANSIT', nameWithOwner: 'demo/transit', pullRequest },
        },
      })
    }
  })
  await page.locator('.work-entry').click()
  await page.locator('.work-row').filter({ hasText: '#81' }).click()
  await page.locator('.shelf-controls').waitFor()
  return page
}

export async function saveTransit(page) {
  const button = (name) => page.getByRole('button', { name, exact: true })
  await button('Follow on this device').click()
  await button('Stop following').waitFor()
  await button('Save for offline reading').click()
  await page.getByLabel('Include available file changes').check()
  await button('Save encrypted copy').click()
  await button('Saved for offline reading').waitFor()
}

export function registerOffline(fixture) {
  test(
    'reads only the explicit offline copy and deletes it independently of following',
    { timeout: 35000 },
    async (t) => {
      const context = await fixture(t)
      const { app, profile } = context
      const page = await prepareOffline(context)
      const button = (name) => page.getByRole('button', { name, exact: true })
      await saveTransit(page)
      assert.doesNotMatch(
        await readFile(join(profile, 'offline-42.json'), 'utf8'),
        /night transfers|nextDeparture|demo\/transit|across midnight/,
      )
      const requests = () => app.evaluate(() => globalThis.offlineReads.length)
      const before = await requests()
      await page.context().setOffline(true)
      await page.getByText('You’re offline').waitFor()
      const local = await page.evaluate(async () => {
        const { accounts } = (await window.kiroku.githubAccounts({ action: 'list' })).data
        return (
          await window.kiroku.githubOffline({
            version: accounts[0].version,
            request: { kind: 'list' },
          })
        ).data
      })
      assert.deepEqual(local.list.cards[0].follow, { locked: true })
      assert.equal(local.list.cards[0].copy.locked, false)
      await button('Library').click()
      await button('Read saved copy').click()
      const reader = page.locator('.shelf-reader')
      await reader.getByText('Please include a case across midnight.').waitFor()
      await reader.locator('summary').filter({ hasText: 'schedule.ts' }).click()
      const patch = reader.locator('.shelf-patch').filter({ hasText: 'return nextDeparture' })
      await patch.scrollIntoViewIfNeeded()
      for (const side of ['LEFT', 'RIGHT']) {
        const code = patch.locator('code[data-op="' + side + '"]')
        await code.locator('.shiki-token').filter({ hasText: 'return' }).waitFor()
      }
      assert.deepEqual(await patch.locator('.rv-code > span').allTextContents(), [
        '41',
        '',
        '',
        '41',
      ])
      assert.equal(await patch.locator('button, textarea').count(), 0)
      assert.equal(await page.locator('.work-row, .work-reader, .work-link, .ci-head').count(), 0)
      await button('Back to offline copies').click()
      assert.equal(await requests(), before)
      await button('Delete copy').click()
      await button('Cancel').click()
      await button('Read saved copy').waitFor()
      await button('Delete copy').click()
      await button('Delete from this device').click()
      await button('Offline copies 0').waitFor()
      await button('Following 1').click()
      assert.doesNotMatch(
        await page.locator('.shelf-manager').innerText(),
        /night transfers|demo\/transit/,
      )
      assert.equal(await requests(), before)
      await page.context().setOffline(false)
      assert.deepEqual(await app.evaluate(() => globalThis.offlineWrites), [])
    },
  )
  test(
    'resumes foreground follow checks when an in-flight check lost focus',
    { timeout: 35000 },
    async (t) => {
      const context = await fixture(t)
      const page = await prepareOffline(context)
      const { app } = context
      const button = (name) => page.getByRole('button', { name, exact: true })
      await page.evaluate(() => {
        // The test window is hidden. Drive the same focus events as the OS.
        Object.defineProperty(document, 'hidden', { value: false })
        Object.defineProperty(document, 'hasFocus', { value: () => true })
        const schedule = window.setInterval
        window.followTimers = 0
        window.setInterval = (...args) => {
          if (args[1] === 120000) window.followTimers++
          return schedule(...args)
        }
      })
      await app.evaluate(() => {
        const upstream = globalThis.fetch
        const ready = new Promise((resolve) => {
          globalThis.finishFollow = resolve
        })
        globalThis.fetch = async (url, init) => {
          if (String(init.body).includes('KirokuOfflineStatus')) {
            globalThis.fetch = upstream
            await ready
          }
          return upstream(url, init)
        }
      })
      await button('Follow on this device').click()
      await button('Library').click()
      await button('Following 0').waitFor()
      await app.evaluate(() => globalThis.finishFollow())
      await button('Following 1').waitFor()
      await page.waitForFunction(() => window.followTimers > 0)
      await button('Back to workspace').click()
      await app.evaluate(({ BrowserWindow }) => {
        const contents = BrowserWindow.getAllWindows()[0].webContents
        const now = Date.now
        const provider = globalThis.fetch
        Date.now = () => now() + 121000
        globalThis.fetch = async (url, init) => {
          const response = await provider(url, init)
          if (String(init.body).includes('KirokuOfflineStatus')) {
            contents.isFocused = () => false
            globalThis.fetch = provider
          }
          return response
        }
      })
      await page.evaluate(() => window.dispatchEvent(new Event('focus')))
      await page.waitForFunction(() => window.followTimers > 1)
      await app.evaluate(({ BrowserWindow }) => {
        const now = Date.now
        Date.now = () => now() + 121000
        BrowserWindow.getAllWindows()[0].webContents.isFocused = () => true
        globalThis.offlineChange = true
      })
      await page.evaluate(() => window.dispatchEvent(new Event('focus')))
      await page.locator('.shelf-toggle strong').waitFor()
      await page.locator('.shelf-toggle').click()
      await page.locator('.shelf-changes').waitFor()
      assert.deepEqual(await app.evaluate(() => globalThis.offlineWrites), [])
    },
  )
  test(
    'keeps a new comment unread until the updated conversation is displayed',
    { timeout: 35000 },
    async (t) => {
      const context = await fixture(t)
      const { app } = context
      const page = await prepareOffline(context)
      const button = (name) => page.getByRole('button', { name, exact: true })
      await page.evaluate(() => {
        Object.defineProperty(document, 'hidden', { value: false })
        Object.defineProperty(document, 'hasFocus', { value: () => true })
      })
      await button('Follow on this device').click()
      await button('Stop following').waitFor()
      await button('Library').click()
      await app.evaluate(() => {
        globalThis.offlineChange = true
      })
      await button('Check for changes').click()
      await page.locator('.shelf-changes').waitFor()
      await button('Back to workspace').click()
      await button('Stop following').waitFor()
      assert.equal(await page.getByText('Checked the last train.').count(), 0)
      const toggle = page.locator('.shelf-toggle')
      await toggle.locator('strong').waitFor()
      await toggle.click()
      await page.locator('.shelf-changes').waitFor()
      await button('Open conversation').click()
      await page.getByText('Checked the last train.').waitFor()
      await toggle.locator('strong').waitFor({ state: 'detached' })
      await toggle.click()
      await page.getByText('No changes since your last read.').waitFor()
      assert.deepEqual(await app.evaluate(() => globalThis.offlineWrites), [])
    },
  )
  test(
    'conceals ordinary follow previews when the connection drops during decryption',
    { timeout: 35000 },
    async (t) => {
      const context = await fixture(t)
      const { app } = context
      const page = await prepareOffline(context)
      await page.getByRole('button', { name: 'Follow on this device' }).click()
      await page.getByRole('button', { name: 'Stop following' }).waitFor()
      const list = () =>
        page.evaluate(async () => {
          const { accounts } = (await window.kiroku.githubAccounts({ action: 'list' })).data
          return (
            await window.kiroku.githubOffline({
              version: accounts[0].version,
              request: { kind: 'list' },
            })
          ).data.list
        })
      assert.equal((await list()).cards[0].follow.locked, false)
      await app.evaluate(({ net, safeStorage }) => {
        const decrypt = safeStorage.decryptStringAsync
        let connected = true
        net.isOnline = () => connected
        safeStorage.decryptStringAsync = async (value) => {
          connected = false
          return decrypt(value)
        }
      })
      const result = await list()
      assert.equal(result.attention, 0)
      assert.deepEqual(result.cards[0].follow, { locked: true })
      assert.doesNotMatch(JSON.stringify(result), /demo\/transit|night transfers/)
    },
  )

  for (const number of [81, 104])
    test(
      'limits a foreground follow denial to the pending conversation it covers #' + number,
      { timeout: 35000 },
      async (t) => {
        const context = await fixture(t)
        const { app } = context
        const page = await prepareOffline(context)
        await page.getByRole('button', { name: 'Follow on this device' }).click()
        await page.getByRole('button', { name: 'Stop following' }).waitFor()
        await app.evaluate(() => {
          const upstream = globalThis.fetch
          const started = Promise.withResolvers()
          globalThis.waitForConversation = started.promise
          const ready = new Promise((resolve) => {
            globalThis.finishConversation = resolve
          })
          globalThis.fetch = async (url, init) => {
            if (String(init.body).includes('query WorkThread')) {
              started.resolve()
              await ready
            }
            return upstream(url, init)
          }
        })
        if (number === 81) await page.getByRole('button', { name: 'Refresh conversation' }).click()
        else await page.locator('.work-row').filter({ hasText: '#104' }).click()
        await app.evaluate(async () => {
          await globalThis.waitForConversation
          const now = Date.now
          Date.now = () => now() + 121000
          globalThis.denyCopy = true
        })
        const outcome = await page.evaluate(async () => {
          const { accounts } = (await window.kiroku.githubAccounts({ action: 'list' })).data
          const result = await window.kiroku.githubOffline({
            version: accounts[0].version,
            request: { kind: 'check', automatic: true },
          })
          return result.data?.outcome
        })
        assert.equal(outcome, 'denied')
        await app.evaluate(() => globalThis.finishConversation())
        await page.locator('.work-loading').waitFor({ state: 'detached' })
        if (number === 104)
          await page.locator('.work-reader h2').filter({ hasText: 'Support exceptions' }).waitFor()
        else
          await page
            .locator('.work-notice')
            .filter({ hasText: 'could not confirm access' })
            .waitFor()
        assert.equal(
          await page.getByText('Recalculate night transfers', { exact: true }).count(),
          0,
        )
        assert.deepEqual(await app.evaluate(() => globalThis.offlineWrites), [])
      },
    )

  test(
    'locks a saved copy on access denial and rechecks it before revealing the title',
    { timeout: 35000 },
    async (t) => {
      const context = await fixture(t)
      const { app } = context
      const page = await prepareOffline(context)
      const button = (name) => page.getByRole('button', { name, exact: true })
      await saveTransit(page)
      await button('Library').click()
      await app.evaluate(() => {
        globalThis.offlineChange = true
      })
      await button('Check for changes').click()
      await page.locator('.shelf-changes').waitFor()
      await button('Offline copies 1').click()
      await app.evaluate(() => {
        globalThis.denyCopy = true
      })
      await button('Update copy').click()
      await button('Verify access and update').waitFor()
      assert.doesNotMatch(
        await page.locator('.shelf-manager').innerText(),
        /night transfers|demo\/transit/,
      )
      await app.evaluate(() => {
        globalThis.denyCopy = false
      })
      await button('Verify access and update').click()
      await button('Read saved copy').click()
      await page.locator('.shelf-reader').getByText('Checked the last train.').waitFor()
      assert.deepEqual(await app.evaluate(() => globalThis.offlineWrites), [])
    },
  )
}
