import assert from 'node:assert/strict'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { test } from 'node:test'

function pull(repo, number, title, fields = {}) {
  const oid = 'a'.repeat(40)
  return {
    __typename: 'PullRequest',
    id: 'P_' + number,
    number,
    title,
    url: `https://github.com/demo/${repo}/pull/${number}`,
    repository: { nameWithOwner: 'demo/' + repo, viewerPermission: 'WRITE' },
    viewerDidAuthor: true,
    author: { login: 'example-reader' },
    pullState: 'OPEN',
    updatedAt: '2026-06-03T11:15:00Z',
    isDraft: false,
    isInMergeQueue: false,
    reviewDecision: 'APPROVED',
    reviewRequests: { totalCount: 0 },
    mergeStateStatus: 'CLEAN',
    mergeable: 'MERGEABLE',
    headRefOid: oid,
    commits: { nodes: [{ commit: { oid, statusCheckRollup: { state: 'SUCCESS' } } }] },
    ...fields,
  }
}

const issue = {
  __typename: 'Issue',
  id: 'I_27',
  number: 27,
  title: 'Show the date for overnight transfers',
  url: 'https://github.com/demo/transit/issues/27',
  repository: { nameWithOwner: 'demo/transit' },
  viewerDidAuthor: false,
  author: { login: 'sam' },
  issueState: 'OPEN',
  updatedAt: '2026-06-03T10:00:00Z',
}

export async function prepareWork({ app, home }) {
  await writeFile(
    join(home, 'gh'),
    `#!/bin/sh
case "$*" in
 "config get user --host github.com") echo example-reader;;
 "auth token --hostname github.com --user example-reader") echo github_pat_example;;
 *) exit 1;;
esac
`,
    { mode: 0o700 },
  )
  const page = await app.firstWindow()
  page.setDefaultTimeout(6000)
  await page.getByRole('heading', { name: 'Kiroku' }).waitFor()
  await page.evaluate(() => window.kiroku.preferences({ kind: 'set', language: 'en' }))
  await page.evaluate(() => window.kiroku.preferences({ kind: 'set', appearance: 'light' }))
  await page.waitForFunction(() => document.documentElement.lang === 'en')
  const nodes = [
    pull('calendar', 104, 'Support exceptions for repeating events', {
      reviewDecision: 'CHANGES_REQUESTED',
      mergeStateStatus: 'BLOCKED',
      commits: {
        nodes: [{ commit: { oid: 'a'.repeat(40), statusCheckRollup: { state: 'FAILURE' } } }],
      },
    }),
    pull('calendar', 58, 'Keep the chosen time zone when editing an event', {
      reviewDecision: null,
      mergeStateStatus: 'BLOCKED',
    }),
    pull('maps', 42, 'Rank matching stations by distance', {
      repository: { nameWithOwner: 'demo/maps', viewerPermission: 'READ' },
    }),
    pull('maps', 37, 'Export offline maps', { isDraft: true }),
    pull('transit', 32, 'Show the last departure', {
      reviewDecision: 'REVIEW_REQUIRED',
      reviewRequests: { totalCount: 1 },
      mergeStateStatus: 'BLOCKED',
    }),
    pull('transit', 81, 'Recalculate night transfers', {
      viewerDidAuthor: false,
      author: { login: 'noah' },
      reviewRequests: { totalCount: 1 },
    }),
    issue,
    pull('trips', 73, 'Load the next itinerary'),
  ]
  await app.evaluate(({ BrowserWindow, shell }, nodes) => {
    const win = BrowserWindow.getAllWindows()[0]
    // A hidden window has no native focus. Keep the real transient activation check.
    win.webContents.isFocused = () => true
    globalThis.workNodes = nodes
    globalThis.lookups = []
    globalThis.opened = []
    shell.openExternal = async (url) => {
      globalThis.opened.push(url)
    }
    globalThis.fetch = async (url, init) => {
      if (!new Headers(init?.headers).get('authorization')?.endsWith(' github_pat_example'))
        throw new Error('Unexpected account')
      if (String(url) === 'https://api.github.com/user')
        return Response.json(
          { id: 42, login: 'example-reader' },
          { headers: { 'x-oauth-scopes': 'repo' } },
        )
      const { query, variables } = JSON.parse(init.body)
      globalThis.lookups.push(variables)
      if (String(url) !== 'https://api.github.com/graphql' || !query.startsWith('query '))
        throw new Error('Unexpected operation')
      const data = { viewer: { databaseId: 42 } }
      const group = (nodes, endCursor = null) => ({
        nodes,
        issueCount: nodes.length,
        pageInfo: { hasNextPage: !!endCursor, endCursor },
      })
      if (variables.cursor) {
        data.authored = group([nodes[1], nodes[7]])
      } else if (variables.authored) {
        data.authored = group(nodes.slice(0, 5), 'page-two')
        data.reviews = group([nodes[5]])
        data.assigned = group([nodes[6]])
      } else {
        const entry = nodes.find(
          (node) => node.number === variables.number || node.id === variables.id,
        )
        const detail = entry
          ? {
              ...entry,
              bodyText:
                entry.number === 104
                  ? 'Skip a single date without changing the rest of the series.'
                  : 'Add a regression case for the next departure.',
              comments: {
                nodes: [
                  {
                    author: { login: 'sam' },
                    createdAt: entry.updatedAt,
                    bodyText: 'Please include a case across midnight.',
                  },
                ],
                pageInfo: { hasPreviousPage: false },
              },
            }
          : null
        if (variables.id) data.node = detail
        else data.repository = { issueOrPullRequest: detail }
      }
      return Response.json({ data })
    }
  }, nodes)
  await page.locator('.gear').click()
  await page.locator('.gh-connect').click()
  await page.locator('.gh-options .primary').click()
  await page.locator('.gh-confirm').click()
  await page.locator('.gh-signout').waitFor()
  await page.keyboard.press('Escape')
  await page.locator('.preferences').waitFor({ state: 'hidden' })
  return page
}

export function registerWork(fixture) {
  test(
    'opens GitHub independently, preserves scoped work, and rechecks a restored destination',
    { timeout: 30000 },
    async (t) => {
      const context = await fixture(t)
      const { app } = context
      const page = await prepareWork(context)
      const lookups = () => app.evaluate(() => globalThis.lookups)
      const rows = page.locator('.work-row')
      const link = page.locator('.work-link input')
      const button = (name) => page.getByRole('button', { name, exact: true })
      const visit = async (target) => {
        await link.fill(target)
        await link.press('Enter')
      }
      assert.deepEqual(await lookups(), [])
      await page.locator('.first .work-entry').click()
      await rows.nth(6).waitFor()
      assert.equal(await rows.count(), 7)
      assert.equal((await lookups()).length, 1)
      await page.locator('.work-pages button').click()
      await rows.nth(7).waitFor()
      assert.equal(await rows.count(), 8)
      assert.equal((await lookups())[1].cursor, 'page-two')
      await button('My PRs').click()
      await page.locator('.work-filters select').selectOption('demo/calendar')
      const filter = page.locator('.work-search input')
      await filter.fill('exceptions')
      assert.equal(await rows.count(), 1)
      await rows.first().click()
      await page.getByText('Please include a case across midnight.').waitFor()
      await visit('demo/transit#27')
      await page.locator('.work-reader h2').filter({ hasText: issue.title }).waitFor()
      assert.equal(await filter.inputValue(), 'exceptions')
      assert.equal(await rows.count(), 1)
      await button('Open on GitHub').click()
      assert.deepEqual(await app.evaluate(() => globalThis.opened), [issue.url])
      await page
        .locator('.work-toolbar select')
        .selectOption('https://github.com/demo/calendar/pull/104')
      await page.locator('.work-reader h2').filter({ hasText: 'Support exceptions' }).waitFor()
      const before = (await lookups()).length
      await visit('https://invalid.example/demo/calendar/pull/104')
      await page.locator('.github-work [role=alert]').waitFor()
      assert.equal((await lookups()).length, before)
      await visit('https://github.com/demo/transit/pull/81/files?ignored=secret')
      await page.locator('.work-reader h2').filter({ hasText: 'night transfers' }).waitFor()
      const hint = await page.evaluate(() =>
        JSON.parse(localStorage.getItem('kiroku.github-destination')),
      )
      assert.deepEqual(Object.keys(hint).sort(), ['id', 'version'])
      assert.equal(hint.id, 'P_81')
      await page.reload()
      await button('Resume conversation').waitFor()
      assert.doesNotMatch(
        await page.locator('body').innerText(),
        /demo\/transit|night transfers|midnight/,
      )
      assert.equal((await lookups()).length, before + 1)
      await button('Resume conversation').click()
      await page.locator('.work-reader h2').filter({ hasText: 'night transfers' }).waitFor()
      assert.deepEqual((await lookups()).at(-1), { id: 'P_81' })
      await page.keyboard.press('Escape')
      await page.locator('.github-work').waitFor({ state: 'hidden' })
      assert.equal(
        await page.evaluate(() => localStorage.getItem('kiroku.github-destination')),
        null,
      )
      const connections = await page.evaluate(() => window.kiroku.listConnections())
      assert.deepEqual(connections.data.items, [])
      await page.locator('.first .example').click()
      await page.locator('.rows [aria-current=true]').first().waitFor()
      await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(600, 590))
      await page.evaluate(() => window.kiroku.preferences({ kind: 'set', language: 'zh-Hans' }))
      await page.evaluate(() => window.kiroku.preferences({ kind: 'set', appearance: 'dark' }))
      await page.waitForFunction(() => document.documentElement.lang === 'zh-Hans')
      const positions = await page.locator('.toolbar').evaluate((bar) => {
        const exit = bar.querySelector('.gh-exit').getBoundingClientRect()
        const pin = bar.querySelector('.reader-tools button:last-of-type').getBoundingClientRect()
        return {
          overlap: pin.right > exit.left && pin.bottom > exit.top,
          overflow: bar.scrollWidth > bar.clientWidth,
        }
      })
      assert.deepEqual(positions, { overlap: false, overflow: false })
      await page.locator('.toolbar .work-entry').click()
      await button('待我审查').click()
      await rows.first().click()
      await button('在 GitHub 上打开').waitFor()
      assert.equal(await page.locator('.work-list').isVisible(), false)
      await button('工作概览').click()
      assert.equal(await rows.count(), 1)
      await page.keyboard.press('Escape')
      await page.locator('.github-work').waitFor({ state: 'hidden' })
      assert.match(await page.locator('.rows [aria-current=true]').first().innerText(), /001/)
    },
  )

  test(
    'ignores an older selection and hides the workspace when a credential is rejected',
    { timeout: 30000 },
    async (t) => {
      const context = await fixture(t)
      const { app } = context
      const page = await prepareWork(context)
      await app.evaluate(() => {
        const read = globalThis.fetch
        globalThis.fetch = async (url, init) => {
          if (init?.body && JSON.parse(init.body).variables?.number === 104)
            await new Promise((resolve) => {
              globalThis.finishWorkRead = resolve
            })
          return read(url, init)
        }
      })
      await page.locator('.work-entry').click()
      const row = (number) => page.locator('.work-row').filter({ hasText: '#' + number })
      await row(104).click()
      await page.locator('.work-loading').waitFor()
      await row(81).click()
      await page.locator('.work-reader h2').filter({ hasText: 'night transfers' }).waitFor()
      await app.evaluate(async () => {
        globalThis.finishWorkRead()
        await new Promise((resolve) => setImmediate(resolve))
        if (globalThis.lookups.at(-1).number !== 104) throw new Error('Missing delayed reply')
      })
      // Observe a paint after the delayed response, before the next action.
      await page.evaluate(
        () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
      )
      assert.match(await page.locator('.work-reader h2').innerText(), /night transfers/)
      await app.evaluate(() => {
        globalThis.fetch = async () => new Response(null, { status: 401 })
      })
      await page.locator('.work-refresh').click()
      await page.locator('.github-work').waitFor({ state: 'hidden' })
      await page.locator('.work-entry').waitFor({ state: 'hidden' })
      const state = await page.evaluate(async () => ({
        status: (await window.kiroku.githubAccounts({ action: 'list' })).data.accounts[0].state,
        hint: localStorage.getItem('kiroku.github-destination'),
      }))
      assert.deepEqual(state, { status: 'paused', hint: null })
      assert.doesNotMatch(await page.locator('body').innerText(), /night transfers|midnight/)
    },
  )
}
