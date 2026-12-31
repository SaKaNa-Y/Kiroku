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
                    id: 'IC_reply',
                    url: entry.url + '#issuecomment-121',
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
    'groups open work by the next action and explains changes without writing to GitHub',
    { timeout: 30000 },
    async (t) => {
      const context = await fixture(t)
      const { app } = context
      const page = await prepareWork(context)
      const work = page.locator('.github-work')
      const row = (number) => work.locator('.work-row').filter({ hasText: '#' + number })
      const button = (name) => work.getByRole('button', { name, exact: true })
      const details = work.locator('.work-details')
      const requests = () => app.evaluate(() => globalThis.lookups.length)
      const groups = () => work.locator('.work-group h2').allTextContents()
      await page.locator('.work-entry').click()
      await row(104).waitFor()
      assert.deepEqual(await groups(), ['My turn 3', 'Waiting on others 2', 'Other work 2'])
      assert.equal(await row(104).count(), 1)
      assert.match(await row(104).innerText(), /Changes requested · Checks failed/)
      assert.match(await row(37).innerText(), /Draft/)
      assert.match(await row(42).innerText(), /Waiting for a maintainer/)
      await row(104).click()
      await details.getByText('Failed', { exact: true }).waitFor()
      assert.equal(await details.locator('code').innerText(), 'aaaaaaa')
      assert.equal(await button('Wait for a reply').count(), 0)
      await row(58).click()
      await button('Wait for a reply').waitFor()
      const reads = await requests()
      const stored = await page.evaluate(() => JSON.stringify(localStorage))
      await button('Wait for a reply').click()
      await row(58).filter({ hasText: 'Waiting for a reply' }).waitFor()
      assert.deepEqual(await groups(), ['My turn 3', 'Waiting on others 3', 'Other work 1'])
      assert.equal(await requests(), reads)
      assert.equal(await page.evaluate(() => JSON.stringify(localStorage)), stored)
      await page.keyboard.press('Escape')
      await work.waitFor({ state: 'hidden' })
      await page.locator('.work-entry').click()
      await row(58).filter({ hasText: 'Waiting for a reply' }).waitFor()
      await app.evaluate(() => {
        const [change, waiting, external] = globalThis.workNodes
        waiting.updatedAt = '2026-06-04T10:20:00Z'
        external.repository.viewerPermission = 'WRITE'
        Object.assign(change, {
          reviewDecision: 'APPROVED',
          mergeStateStatus: 'CLEAN',
          headRefOid: 'b'.repeat(40),
        })
        change.commits.nodes[0].commit.statusCheckRollup.state = 'SUCCESS'
      })
      await button('Refresh overview').click()
      await row(58).filter({ hasText: 'New activity' }).waitFor()
      assert.match(await row(104).innerText(), /Merge status unknown/)
      assert.match(await row(42).innerText(), /Ready to merge/)
      await app.evaluate(() => {
        globalThis.workNodes[3].repository.viewerPermission = 'READ'
      })
      await row(37).click()
      await details.getByText('Read or triage', { exact: true }).waitFor()
      assert.match(await row(42).innerText(), /Waiting for a maintainer/)
      await app.evaluate(() => {
        const maps = globalThis.workNodes[2]
        maps.updatedAt = '2026-06-02T11:15:00Z'
        maps.repository.viewerPermission = 'READ'
      })
      await row(42).click()
      await work.locator('.work-reader h2').filter({ hasText: 'Rank matching' }).waitFor()
      await details.getByText('Read or triage', { exact: true }).waitFor()
      assert.match(await row(42).innerText(), /Waiting for a maintainer/)
      await row(58).click()
      await details.getByText(/a label change or a comment/).waitFor()
      await button('Clear wait').click()
      await row(58).filter({ hasText: 'Merge blocked' }).waitFor()
      await app.evaluate(() => {
        const change = globalThis.workNodes[0]
        change.commits.nodes[0].commit.oid = change.headRefOid
      })
      await row(104).click()
      await details.getByText('Ready to merge', { exact: true }).waitFor()
      assert.equal(await details.locator('code').innerText(), 'bbbbbbb')
      assert.match(
        await details.innerText(),
        /GitHub checks the merge conditions again when you merge/,
      )
      assert.equal(await work.getByRole('button', { name: 'Merge', exact: true }).count(), 0)
      await page.evaluate(() => window.kiroku.preferences({ kind: 'set', language: 'zh-Hans' }))
      await details.getByText('可以合并', { exact: true }).waitFor()
      assert.match(await details.innerText(), /GitHub 会再次检查合并条件/)
      await button('待我审查').click()
      assert.deepEqual(await groups(), ['我来处理 1'])
      assert.match(await row(81).innerText(), /待我审查/)
      assert.deepEqual(await app.evaluate(() => globalThis.opened), [])
    },
  )

  test(
    'keeps an open reader and its wait marker in sync with a later page',
    { timeout: 30000 },
    async (t) => {
      const context = await fixture(t)
      const { app } = context
      const page = await prepareWork(context)
      const work = page.locator('.github-work')
      const link = work.locator('.work-link input')
      const details = work.locator('.work-details')
      const mark = work.getByRole('button', { name: 'Wait for a reply', exact: true })
      const more = work.locator('.work-pages button')
      const row = (number) => work.locator('.work-row').filter({ hasText: '#' + number })
      await page.locator('.work-entry').click()
      await row(58).waitFor()
      await link.fill('demo/trips#73')
      await link.press('Enter')
      await details.getByText('Ready to merge', { exact: true }).waitFor()
      assert.equal(await row(73).count(), 0)
      assert.equal(await mark.count(), 0)
      await app.evaluate(() => {
        const entry = globalThis.workNodes[7]
        entry.updatedAt = '2026-06-05T01:20:00Z'
        entry.headRefOid = 'c'.repeat(40)
        entry.reviewDecision = 'CHANGES_REQUESTED'
        entry.commits.nodes[0].commit = {
          oid: entry.headRefOid,
          statusCheckRollup: { state: 'FAILURE' },
        }
      })
      await more.click()
      await row(73).filter({ hasText: 'Changes requested' }).waitFor()
      assert.match(await details.innerText(), /Changes requested/)
      assert.equal(await details.locator('code').innerText(), 'ccccccc')
      assert.equal(await mark.count(), 0)
      assert.doesNotMatch(await work.innerText(), /Please include a case across midnight/)
      await work.getByRole('button', { name: 'Refresh conversation' }).click()
      await work.getByText('Please include a case across midnight.').waitFor()
      await work.getByRole('button', { name: 'Refresh overview' }).click()
      await more.waitFor()
      await row(58).click()
      await mark.waitFor()
      await app.evaluate(() => {
        const entry = globalThis.workNodes[1]
        entry.updatedAt = '2026-06-05T01:30:00Z'
        entry.commits.nodes[0].commit.statusCheckRollup.state = 'FAILURE'
      })
      await more.click()
      await row(58).filter({ hasText: 'Checks failed' }).waitFor()
      await mark.click()
      await row(58).filter({ hasText: 'Waiting for a reply' }).waitFor()
      assert.match(await details.innerText(), /Waiting for a reply/)
      await app.evaluate(() => {
        globalThis.workNodes[1].updatedAt = '2026-06-05T01:45:00Z'
      })
      await work.getByRole('button', { name: 'Refresh overview' }).click()
      await row(58).filter({ hasText: 'New activity' }).waitFor()
      assert.match(await row(58).innerText(), /New activity · Checks failed/)

      // A direct link can reopen on GitHub before it appears in the loaded results.
      await app.evaluate(() => {
        const entry = globalThis.workNodes[7]
        entry.pullState = 'CLOSED'
        entry.reviewDecision = null
      })
      await link.fill('demo/trips#73')
      await link.press('Enter')
      await work
        .locator('.work-reader')
        .getByText(/#73 · Closed/)
        .waitFor()
      await app.evaluate(() => {
        const entry = globalThis.workNodes[7]
        entry.pullState = 'OPEN'
        entry.updatedAt = '2026-06-06T09:00:00Z'
      })
      await more.click()
      await row(73).waitFor()
      await mark.click()
      assert.match(await row(73).innerText(), /Waiting for a reply/)
      await work.getByRole('button', { name: 'Clear wait' }).click()
      assert.match(await row(73).innerText(), /Checks failed/)

      // The first page omits the reopened PR. A stale second page must not undo the update.
      await work.locator('.work-refresh').click()
      await more.waitFor()
      assert.equal(await row(73).count(), 0)
      await app.evaluate(
        (_, entry) => (globalThis.workNodes[7] = entry),
        pull('trips', 73, 'Load the next itinerary'),
      )
      await more.click()
      assert.match(await row(73).innerText(), /Checks failed/)

      // An older search result can still show a passing PR after changes or closure.
      const passing = pull('calendar', 104, 'Support exceptions for repeating events')
      const refreshWithOldResult = async () => {
        await app.evaluate((_, entry) => (globalThis.workNodes[0] = entry), passing)
        await work.locator('.work-refresh').click()
        await work.locator('.work-reader').waitFor({ state: 'detached' })
      }
      await app.evaluate(() => {
        globalThis.workNodes[0].updatedAt = '2026-06-06T10:00:00Z'
      })
      await row(104).click()
      await details.getByText('Changes requested', { exact: true }).waitFor()
      await refreshWithOldResult()
      assert.match(await row(104).innerText(), /Changes requested · Checks failed/)
      await app.evaluate(() => {
        Object.assign(globalThis.workNodes[0], {
          pullState: 'CLOSED',
          updatedAt: '2026-06-06T11:00:00Z',
        })
      })
      await row(104).click()
      await work.getByText(/#104 · Closed/).waitFor()
      await refreshWithOldResult()
      assert.equal(await row(104).count(), 0)
      await app.evaluate(() => {
        globalThis.workNodes[0].updatedAt = '2026-06-06T12:00:00Z'
      })
      await work.locator('.work-refresh').click()
      await row(104).filter({ hasText: 'Ready to merge' }).waitFor()
    },
  )

  test(
    'locks an open conversation on CLI rotation even when the login and scopes match',
    { timeout: 30000 },
    async (t) => {
      const context = await fixture(t)
      const { app, home } = context
      const page = await prepareWork(context)
      const work = page.locator('.github-work')
      const verify = () =>
        page.evaluate(async () => {
          const { accounts } = (await window.kiroku.githubAccounts({ action: 'list' })).data
          return (
            await window.kiroku.githubAccounts({ action: 'recheck', version: accounts[0].version })
          ).data
        })
      await page.locator('.work-entry').click()
      await work.locator('.work-row').filter({ hasText: '#104' }).click()
      const reader = work.getByText('Please include a case across midnight.')
      await reader.waitFor()
      const before = await verify()
      assert.equal(before.kind, 'accounts')
      assert.ok(await reader.isVisible())
      await writeFile(join(home, 'gh'), '#!/bin/sh\necho github_pat_renewed\n', { mode: 0o700 })
      await app.evaluate(() => {
        globalThis.fetch = async (url, init) => {
          if (!new Headers(init?.headers).get('authorization')?.endsWith(' github_pat_renewed'))
            throw new Error('Unexpected credential')
          if (String(url).endsWith('/user'))
            return Response.json(
              { id: 42, login: 'example-reader' },
              { headers: { 'x-oauth-scopes': 'repo' } },
            )
          const empty = { nodes: [], issueCount: 0, pageInfo: { hasNextPage: false } }
          return Response.json({
            data: { viewer: { databaseId: 42 }, authored: empty, reviews: empty, assigned: empty },
          })
        }
      })
      const after = await verify()
      assert.equal(after.accounts[0].version, before.accounts[0].version)
      assert.equal(after.accounts[0].state, 'connected')
      await work.waitFor({ state: 'hidden' })
      assert.equal(
        await page.evaluate(() => localStorage.getItem('kiroku.github-destination')),
        null,
      )
      await page.locator('.work-entry').click()
      await work.locator('.work-empty').waitFor()
      assert.doesNotMatch(await work.textContent(), /demo\/|Support exceptions|midnight/)
    },
  )

  test(
    'hides private work offline until the original account reads it again',
    { timeout: 30000 },
    async (t) => {
      const context = await fixture(t)
      const { app } = context
      const page = await prepareWork(context)
      const work = page.locator('.github-work')
      const recentTitle = 'Support exceptions for repeating events'
      const visits = () => app.evaluate(() => globalThis.lookups)
      const hidden = async () => {
        assert.doesNotMatch(
          await work.textContent(),
          /demo\/|Support exceptions|midnight|single date/,
        )
        assert.equal(await work.locator('.work-toolbar select, .work-link input').count(), 0)
      }
      await page.locator('.work-entry').click()
      await work.locator('.work-row').filter({ hasText: recentTitle }).click()
      await work.locator('h2').filter({ hasText: recentTitle }).waitFor()
      const before = (await visits()).length
      await page.context().setOffline(true)
      await page.waitForFunction(() => !navigator.onLine)
      await page.evaluate(
        () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
      )
      await hidden()
      await work.getByText('You’re offline').waitFor()
      await page.keyboard.press('Meta+r')
      assert.equal((await visits()).length, before)
      await page.context().setOffline(false)
      const resume = work.getByRole('button', { name: 'Resume conversation' })
      await resume.waitFor()
      assert.doesNotMatch(await work.textContent(), /demo\/|Support exceptions|midnight/)
      await resume.click()
      await work.locator('h2').filter({ hasText: recentTitle }).waitFor()
      assert.deepEqual((await visits()).at(-1), { id: 'P_104' })

      await page.keyboard.press('Escape')
      await work.waitFor({ state: 'hidden' })
      await page.context().setOffline(true)
      await page.waitForFunction(() => !navigator.onLine)
      await page.locator('.work-entry').click()
      await work.getByText('You’re offline').waitFor()
      await hidden()
      assert.equal((await visits()).length, before + 1)
      await page.context().setOffline(false)
      await work.getByRole('button', { name: 'Work overview', exact: true }).click()
      await work.locator('.work-row').nth(6).waitFor()
      assert.equal(await work.locator('.work-toolbar select').count(), 0)
    },
  )

  test(
    'isolates denied work and keeps confirmed pages on a rate limit',
    { timeout: 30000 },
    async (t) => {
      const context = await fixture(t)
      const { app } = context
      const page = await prepareWork(context)
      const work = page.locator('.github-work')
      const rows = work.locator('.work-row')
      const recent = work.locator('.work-toolbar select option')
      const link = work.locator('.work-link input')
      const visit = async (target) => {
        await link.fill(target)
        await link.press('Enter')
        await work.getByRole('alert').waitFor()
      }
      await page.locator('.work-entry').click()
      await rows.filter({ hasText: '#104' }).click()
      await work.locator('.work-reader h2').waitFor()
      await rows.filter({ hasText: '#42' }).click()
      await work.locator('.work-reader h2').filter({ hasText: 'Rank matching' }).waitFor()
      await visit('demo/other#9999')
      assert.equal(await rows.count(), 7)
      assert.match(await work.locator('.work-reader h2').innerText(), /Rank matching/)
      assert.equal(await recent.count(), 3)
      assert.equal(await work.locator('.work-pages button').count(), 1)
      await app.evaluate(() => {
        const original = globalThis.fetch
        globalThis.fetch = async (url, init) => {
          const input = init?.body && JSON.parse(init.body).variables
          if (input?.number === 42)
            return Response.json({
              data: { viewer: { databaseId: 42 }, repository: { issueOrPullRequest: null } },
            })
          if (input?.name?.toLowerCase() === 'maps') return new Response(null, { status: 403 })
          return original(url, init)
        }
      })
      await visit('demo/maps#42')
      await rows.filter({ hasText: '#42' }).waitFor({ state: 'detached' })
      assert.equal(await rows.count(), 6)
      assert.equal(await recent.count(), 2)
      assert.ok(await rows.filter({ hasText: '#37' }).isVisible())
      await visit('https://github.com/Demo/MAPS/pull/37/files')
      await rows.filter({ hasText: '#37' }).waitFor({ state: 'detached' })
      assert.doesNotMatch(await work.textContent(), /demo\/maps|Rank matching/)
      assert.equal(await rows.count(), 5)
      assert.equal(await recent.count(), 2)
      await work.locator('.work-pages button').click()
      await rows.filter({ hasText: '#73' }).waitFor()
      await app.evaluate(() => {
        globalThis.fetch = async () =>
          new Response(null, { status: 429, headers: { 'retry-after': '90' } })
      })
      await work.locator('.work-refresh').click()
      await work.getByRole('alert').filter({ hasText: 'rate limit' }).waitFor()
      assert.equal(await rows.count(), 6)
      assert.equal(await recent.count(), 2)
    },
  )

  test(
    'honors a delayed access denial without undoing a newer authorization',
    { timeout: 30000 },
    async (t) => {
      const context = await fixture(t)
      const { app } = context
      const page = await prepareWork(context)
      const work = page.locator('.github-work')
      const row = (number) => work.locator('.work-row').filter({ hasText: '#' + number })
      const delay = async (overview = false) => {
        await app.evaluate((_, overview) => {
          const original = globalThis.fetch
          const blocked = Promise.withResolvers()
          globalThis.blockedRead = blocked.promise
          globalThis.fetch = async (url, init) => {
            const query = init?.body && JSON.parse(init.body).variables
            if (overview ? query?.authored : query?.number === 104) {
              globalThis.fetch = original
              return new Promise((resolve) => {
                globalThis.denyAccess = () => resolve(new Response(null, { status: 403 }))
                blocked.resolve()
              })
            }
            return original(url, init)
          }
        }, overview)
        if (overview) await work.locator('.work-refresh').click()
        else await row(104).click()
        await app.evaluate(() => globalThis.blockedRead)
      }
      await page.locator('.work-entry').click()
      await row(104).click()
      await work.locator('.work-reader h2').waitFor()
      await delay()
      await row(81).click()
      await work.locator('.work-reader h2').filter({ hasText: 'night transfers' }).waitFor()
      await app.evaluate(() => globalThis.denyAccess())
      await row(104).waitFor({ state: 'detached' })
      assert.doesNotMatch(await work.textContent(), /demo\/calendar|Support exceptions/)
      assert.match(await work.locator('.work-reader h2').innerText(), /night transfers/)

      // A newer page can confirm the summary, but it cannot authorize a previous conversation.
      await work.locator('.work-refresh').click()
      await row(58).click()
      await work.getByText('Please include a case across midnight.').waitFor()
      await delay()
      const link = work.locator('.work-link input')
      await link.fill('invalid')
      await link.press('Enter')
      await work.getByRole('alert').waitFor()
      await work.locator('.work-pages button').click()
      await row(73).waitFor()
      await app.evaluate(() => globalThis.denyAccess())
      await row(104).waitFor({ state: 'detached' })
      assert.ok(await row(58).isVisible())
      assert.equal(await work.locator('.work-reader').count(), 0)

      const original = await app.evaluate(() => globalThis.workNodes[0])
      for (const order of [
        'same version',
        'success first',
        'overview denied first',
        'denial first',
      ]) {
        const denyFirst = order === 'denial first' || order === 'overview denied first'
        await app.evaluate((_, entry) => (globalThis.workNodes[0] = entry), original)
        await work.locator('.work-refresh').click()
        await row(58).waitFor()
        await work.locator('.work-loading').waitFor({ state: 'detached' })
        await delay(order === 'overview denied first')
        if (order !== 'same version') {
          const entry = pull('calendar', 104, 'Support exceptions for repeating events', {
            updatedAt: '2026-06-02T11:15:00Z',
          })
          await app.evaluate((_, entry) => (globalThis.workNodes[0] = entry), entry)
        }
        if (denyFirst) {
          await app.evaluate(() => {
            const original = globalThis.fetch
            const gate = new Promise((resolve) => {
              globalThis.allowRead = resolve
            })
            globalThis.fetch = async (url, init) => {
              if (init?.body && JSON.parse(init.body).variables.number === 104) {
                globalThis.fetch = original
                await gate
              }
              return original(url, init)
            }
          })
        }
        await row(104).click()
        if (denyFirst) {
          await app.evaluate(() => globalThis.denyAccess())
          await row(104).waitFor({ state: 'detached' })
          await app.evaluate(() => globalThis.allowRead())
        }
        await work.locator('.work-reader h2').filter({ hasText: 'Support exceptions' }).waitFor()
        if (!denyFirst) await app.evaluate(() => globalThis.denyAccess())
        await row(58).waitFor({ state: 'detached' })
        assert.equal(await row(104).count(), 1)
        assert.match(await row(104).innerText(), /Changes requested · Checks failed/)
        assert.match(await work.locator('.work-details').innerText(), /Changes requested/)
        if (order !== 'same version') {
          assert.match(await work.innerText(), /Refresh conversation/)
          assert.doesNotMatch(await work.innerText(), /Skip a single date|across midnight/)
        }
      }
      await app.evaluate(() => {
        globalThis.fetch = async () => new Response(null, { status: 404 })
      })
      await row(42).click()
      await work.getByRole('alert').waitFor()
      assert.doesNotMatch(await work.textContent(), /demo\/maps/)
      assert.ok(await row(104).isVisible())
    },
  )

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

// Exercise the main-process boundary without opening the user's keychain.
// Each isolated app process resolves only the opaque values it created.
export function fakeStorage(app) {
  return app.evaluate(({ safeStorage }) => {
    const values = new Map()
    safeStorage.isAsyncEncryptionAvailable = async () => true
    safeStorage.encryptStringAsync = async (value) => {
      const id = 'fixture-' + values.size
      values.set(id, value)
      return Buffer.from(id)
    }
    safeStorage.decryptStringAsync = async (value) => {
      const result = values.get(value.toString())
      if (result === undefined) throw new Error('Unknown fixture')
      return { result, shouldReEncrypt: false }
    }
  })
}
