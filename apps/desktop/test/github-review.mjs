import assert from 'node:assert/strict'
import { test } from 'node:test'
import { prepareWork, fakeStorage } from './github-work.mjs'
import { prepareChecks } from './github-checks.mjs'

export async function prepareReview(context, withChecks = false) {
  const { app } = context
  const page = await (withChecks ? prepareChecks : prepareWork)(context)
  await fakeStorage(app)
  await app.evaluate(() => {
    const previous = globalThis.fetch
    globalThis.reviewWrites = []
    const head = 'a'.repeat(40),
      base = 'b'.repeat(40),
      prior = 'c'.repeat(40)
    const file = {
      filename: 'src/route.ts',
      sha: 'd'.repeat(40),
      status: 'modified',
      additions: 2,
      deletions: 1,
      patch:
        '@@ -40,2 +40,3 @@ transfer\n const offset = 0\n-return 5\n+const walk = 7\n+return walk',
    }
    const pr = (globalThis.reviewPR = {
      id: 'P_81',
      number: 81,
      state: 'OPEN',
      locked: false,
      viewerDidAuthor: false,
      baseRefName: 'main',
      baseRefOid: base,
      headRefOid: head,
      changedFiles: 1,
      commits: {
        nodes: [
          { commit: { oid: prior, messageHeadline: 'Reproduce the late transfer' } },
          { commit: { oid: head, messageHeadline: 'Adjust the walking time' } },
        ],
      },
      lastReview: {
        nodes: [
          { viewerDidAuthor: true, submittedAt: '2026-05-18T12:34:00Z', commit: { oid: prior } },
        ],
      },
      changes: { nodes: [] },
      pending: { totalCount: 0, nodes: [] },
      reviewThreads: {
        totalCount: 1,
        pageInfo: { hasNextPage: false, endCursor: null },
        nodes: [
          {
            id: 'T1',
            path: file.filename,
            line: 41,
            startLine: null,
            originalLine: 41,
            originalStartLine: null,
            diffSide: 'RIGHT',
            startDiffSide: null,
            isResolved: false,
            isOutdated: false,
            viewerCanReply: true,
            viewerCanResolve: true,
            viewerCanUnresolve: false,
            comments: {
              totalCount: 1,
              nodes: [
                {
                  id: 'C1',
                  author: { login: 'noah' },
                  state: 'SUBMITTED',
                  body: 'Why seven minutes?',
                  diffHunk: file.patch,
                },
              ],
            },
          },
        ],
      },
    })
    globalThis.addPendingThread = (note, side) => {
      const thread = pr.reviewThreads.nodes[0]
      pr.reviewThreads.totalCount++
      pr.reviewThreads.nodes.push({
        ...thread,
        id: 'thread-' + note.id,
        diffSide: side,
        startDiffSide: note.startLine ? side : null,
        line: note.line,
        startLine: note.startLine,
        comments: {
          totalCount: 1,
          nodes: [{ ...thread.comments.nodes[0], id: note.id, state: 'PENDING', body: note.body }],
        },
      })
    }
    globalThis.fetch = async (url, init) => {
      const path = String(url)
      // Signed job logs must reach the checks fixture without the PAT.
      if (path.startsWith('https://example.blob.core.windows.net/')) return previous(url, init)
      const { query, variables } = init?.body ? JSON.parse(init.body) : {}
      if (!new Headers(init?.headers).get('authorization')?.endsWith(' github_pat_example'))
        throw new Error('Wrong account')
      if (path === 'https://api.github.com/repos/demo/transit/pulls/81/files?per_page=100&page=1')
        return Response.json([file])
      if (
        path ===
        'https://api.github.com/repos/demo/transit/compare/' +
          prior +
          '...' +
          pr.headRefOid +
          '?per_page=1'
      )
        return Response.json({
          base_commit: { sha: prior },
          merge_base_commit: { sha: prior },
          status: 'ahead',
          files: [file],
        })
      if (
        [prior, pr.headRefOid].some(
          (sha) =>
            path ===
            'https://api.github.com/repos/demo/transit/compare/' +
              base +
              '...' +
              sha +
              '?per_page=1',
        )
      )
        return Response.json({ base_commit: { sha: base }, merge_base_commit: { sha: base } })
      if (query?.startsWith('query KirokuReview'))
        return Response.json({
          data: {
            viewer: { databaseId: 42, login: 'example-reader' },
            repository: {
              nameWithOwner: 'demo/transit',
              viewerPermission: 'WRITE',
              isArchived: false,
              pullRequest: pr,
            },
          },
        })
      if (query?.startsWith('mutation ')) {
        globalThis.reviewWrites.push(variables.input)
        const input = variables.input
        const pending = pr.pending.nodes[0]
        if (
          query.includes('addPullRequestReviewThread(') &&
          pending &&
          input.pullRequestReviewId === pending.id
        ) {
          const line = {
            id: 'new-thread',
            subjectType: 'LINE',
            path: input.path,
            line: input.line,
            startLine: input.startLine ?? null,
            outdated: false,
            body: input.body,
          }
          pending.comments.nodes.push(line)
          globalThis.addPendingThread(line, input.side)
          pending.comments.totalCount++
          return Response.json({
            data: {
              result: {
                thread: {
                  diffSide: input.side,
                  startDiffSide: input.startSide ?? null,
                  comments: {
                    nodes: [
                      {
                        ...line,
                        viewerDidAuthor: true,
                        state: 'PENDING',
                        pullRequestReview: { id: pending.id },
                      },
                    ],
                  },
                },
              },
            },
          })
        }
        if (
          query.includes('submitPullRequestReview(') &&
          pending &&
          input.pullRequestReviewId === pending.id &&
          input.event === 'COMMENT'
        ) {
          pr.pending = { totalCount: 0, nodes: [] }
          return Response.json({
            data: {
              result: {
                pullRequestReview: {
                  id: pending.id,
                  state: 'COMMENTED',
                  viewerDidAuthor: true,
                  commit: { oid: pr.headRefOid },
                  pullRequest: { id: pr.id },
                  comments: { totalCount: pending.comments.totalCount },
                },
              },
            },
          })
        }
        throw new Error('Unexpected publication')
      }
      return previous(url, init)
    }
  })
  if (withChecks) return page
  await page.locator('.work-entry').click()
  await page.locator('.work-row').filter({ hasText: '#81' }).click()
  await page.getByText('Please include a case across midnight.').waitFor()
  return page
}

export function registerReview(fixture) {
  test(
    'hides other conversations in the same repository on an unscoped review denial',
    { timeout: 30000 },
    async (t) => {
      const context = await fixture(t)
      const page = await prepareReview(context)
      const row = (number) => page.locator('.work-row').filter({ hasText: '#' + number })
      await context.app.evaluate(() => {
        const previous = globalThis.fetch
        const gate = Promise.withResolvers()
        const entered = Promise.withResolvers()
        globalThis.releaseDenial = gate.resolve
        globalThis.readingReview = entered.promise
        globalThis.fetch = async (url, init) => {
          if (init?.body && JSON.parse(init.body).query?.startsWith('query KirokuReview')) {
            entered.resolve()
            await gate.promise
            return new Response('Forbidden', { status: 403 })
          }
          return previous(url, init)
        }
      })
      await page.getByRole('button', { name: 'Review discussions' }).click()
      await context.app.evaluate(() => globalThis.readingReview)
      await row(32).click()
      const body = page.getByText('Add a regression case for the next departure.')
      await body.waitFor()
      await context.app.evaluate(() => globalThis.releaseDenial())
      await row(81).waitFor({ state: 'detached' })
      await row(32).waitFor({ state: 'detached' })
      assert.equal(await body.count(), 0)
      assert.equal(await row(104).count(), 1)
    },
  )

  test(
    'permits a maintainer comment on a locked PR while a rewritten review falls back to the full diff',
    { timeout: 30000 },
    async (t) => {
      const context = await fixture(t)
      const page = await prepareReview(context)
      const button = (name) => page.getByRole('button', { name, exact: true })
      await context.app.evaluate(() => {
        const pr = globalThis.reviewPR
        pr.locked = true
        pr.lastReview.nodes[0].commit = null
        pr.changes.nodes = [{ createdAt: '2026-05-20T12:34:00Z' }]
      })
      await button('Review changes').click()
      await page.getByText(/branch history or comparison base changed/).waitFor()
      await button('Comment on PR').click()
      await page
        .getByRole('textbox', { name: 'Comment on PR' })
        .fill('Keep the overnight transfer.')
      await button('Preview comment').click()
      await button('Post PR comment').waitFor()
      await button('Cancel').click()
      await button('Review and submit').click()
      await page.getByRole('combobox', { name: 'Decision' }).selectOption('APPROVE')
      assert.equal(await button('Preview review').isDisabled(), true)
      assert.deepEqual(await context.app.evaluate(() => globalThis.reviewWrites), [])
    },
  )

  test(
    'distinguishes opposite discussions on the same numbered line before resolving',
    { timeout: 30000 },
    async (t) => {
      const context = await fixture(t)
      const page = await prepareReview(context)
      const button = (name) => page.getByRole('button', { name, exact: true })
      await context.app.evaluate(() => {
        const threads = globalThis.reviewPR.reviewThreads
        const right = threads.nodes[0]
        for (const [id, diffSide, startDiffSide] of [
          ['left', 'LEFT', null],
          ['across', 'RIGHT', 'LEFT'],
        ]) {
          threads.nodes.push({
            ...right,
            id,
            diffSide,
            startDiffSide,
            startLine: startDiffSide ? 40 : null,
            originalStartLine: startDiffSide ? 40 : null,
            comments: {
              totalCount: 1,
              nodes: [{ ...right.comments.nodes[0], id: 'comment-' + id }],
            },
          })
          threads.totalCount++
        }
      })
      await button('Review changes').click()
      await page.getByRole('combobox', { name: 'Compare changes' }).selectOption('')
      await page.getByRole('combobox', { name: 'Diff layout' }).selectOption('split')
      const inline = page.locator('.rv-inline')
      await inline.first().waitFor()
      await context.app.evaluate(({ BrowserWindow }) =>
        BrowserWindow.getAllWindows()[0].setContentSize(1350, 820),
      )
      await page.waitForFunction(() => document.querySelector('.rv-diff').clientWidth > 750)
      const columns = await inline.evaluateAll((notes) =>
        notes.map((note) => {
          const { left, width } = note.closest('.rv-hunk').getBoundingClientRect()
          const box = note.getBoundingClientRect()
          return box.left >= left + width / 2
            ? 'RIGHT'
            : box.right <= left + width / 2
              ? 'LEFT'
              : 'both'
        }),
      )
      assert.deepEqual(columns, ['RIGHT', 'LEFT', 'RIGHT'])
      const positions = ['New 41', 'Old 41', 'Old 40 → New 41']
      for (const [index, position] of positions.entries()) {
        assert.ok((await inline.nth(index).innerText()).includes(position), position)
        await inline.nth(index).click()
        const selected = page.locator('.rv-code [data-target="true"]')
        assert.equal(await selected.getAttribute('data-pos'), index === 1 ? 'LEFT41' : 'RIGHT41')
        await button('Preview resolution').click()
        const dialog = page.locator('.rv-confirm')
        await dialog.getByText('src/route.ts · ' + position, { exact: true }).waitFor()
        await dialog.getByRole('button', { name: 'Cancel' }).click()
      }
      await inline.first().click()
      await context.app.evaluate(() => {
        const pr = globalThis.reviewPR
        pr.headRefOid = 'e'.repeat(40)
        pr.commits.nodes[1].commit.oid = pr.headRefOid
        pr.reviewThreads.nodes[0].line = 42
      })
      await button('Refresh review').click()
      await page
        .locator('.rv-discussion')
        .getByText('src/route.ts · New 42', { exact: true })
        .waitFor()
      const selected = page.locator('.rv-code [data-target="true"]')
      assert.equal(await selected.getAttribute('data-pos'), 'RIGHT42')
      await context.app.evaluate(() => {
        const threads = globalThis.reviewPR.reviewThreads
        threads.nodes.shift()
        threads.totalCount--
      })
      await button('Refresh review').click()
      await page.locator('.rv-discussion').waitFor({ state: 'detached' })
      assert.equal(await selected.count(), 0)
      assert.deepEqual(await context.app.evaluate(() => globalThis.reviewWrites), [])
    },
  )
  test(
    'pauses hidden checks and reconciles new commits across the review and log readers',
    { timeout: 30000 },
    async (t) => {
      const context = await fixture(t)
      const page = await prepareReview(context, true)
      const button = (name) => page.getByRole('button', { name, exact: true })
      await page.evaluate(() => {
        Object.defineProperty(document, 'hasFocus', { value: () => true })
        Object.defineProperty(document, 'hidden', { value: false })
        const schedule = window.setInterval
        const clear = window.clearInterval
        const timers = new Set()
        window.checkTimers = timers
        window.setInterval = (...args) => {
          const id = schedule(...args)
          if (args[1] === 60000) timers.add(id)
          return id
        }
        window.clearInterval = (id) => {
          timers.delete(id)
          clear(id)
        }
      })
      await button('Checks and logs').click()
      await page.locator('.ci-head code').filter({ hasText: 'aaaaaaa' }).waitFor()
      await page.waitForFunction(() => window.checkTimers.size === 1)
      await button('Jobs and steps').click()
      await button('View log').first().click()
      const log = page.locator('.ci-log:visible')
      const output = log.getByRole('region', { name: 'Step output' })
      await output.waitFor()
      await button('Review changes').click()
      await page
        .locator('.rv-bar')
        .getByText(/aaaaaaaa/)
        .waitFor()
      assert.equal(await page.evaluate(() => window.checkTimers.size), 0)
      await context.app.evaluate(() => {
        globalThis.jobStatus = 502
      })
      await button('Back to conversation').click()
      await page.waitForFunction(() => window.checkTimers.size === 1)
      await log.getByText('This result is unavailable. Try again later.').waitFor()
      assert.equal(await output.count(), 0)
      await context.app.evaluate(() => {
        globalThis.jobStatus = undefined
      })
      await log.getByRole('button', { name: 'Try again' }).click()
      await output.waitFor()
      assert.deepEqual(
        await context.app.evaluate(() =>
          globalThis.checks.filter((request) => ['download', 'leak'].includes(request)),
        ),
        ['download'],
      )
      await context.app.evaluate(() => {
        globalThis.nextHead = true
        const pr = globalThis.reviewPR
        pr.headRefOid = 'e'.repeat(40)
        pr.commits.nodes[1].commit.oid = pr.headRefOid
      })
      await button('Refresh checks').click()
      await page.locator('.work-facts [data-checks="NONE"]').waitFor()
      await button('Review changes').click()
      await page
        .locator('.rv-bar')
        .getByText(/eeeeeeee/)
        .waitFor()
      await page.locator('.work-facts [data-checks="UNKNOWN"]').waitFor({ state: 'attached' })
      await context.app.evaluate(() => {
        globalThis.nextHead = false
      })
      await button('Back to conversation').click()
      await page.locator('.work-facts [data-checks="FAILURE"]').waitFor()
      await page.locator('.ci-head code').filter({ hasText: 'aaaaaaa' }).waitFor()
      assert.deepEqual(await context.app.evaluate(() => globalThis.reviewWrites), [])
    },
  )
  test(
    'reopens the latest line draft while the first encrypted save is pending',
    { timeout: 30000 },
    async (t) => {
      const context = await fixture(t)
      const page = await prepareReview(context)
      const button = (name) => page.getByRole('button', { name, exact: true })
      await button('Review changes').click()
      await page.getByRole('combobox', { name: 'Compare changes' }).selectOption('')
      await button('Comment on new line 42').click()
      const input = page.getByRole('textbox', { name: 'Line comment' })
      await context.app.evaluate(({ safeStorage }) => {
        const encrypt = safeStorage.encryptStringAsync
        const barrier = Promise.withResolvers()
        const entered = Promise.withResolvers()
        globalThis.releaseDraft = barrier.resolve
        globalThis.savingDraft = entered.promise
        safeStorage.encryptStringAsync = async (value) => {
          if (value.includes('Change platform')) {
            entered.resolve()
            await barrier.promise
          }
          return encrypt(value)
        }
      })
      await input.fill('Change platform')
      await context.app.evaluate(() => globalThis.savingDraft)
      const complete = 'Change platform at midnight.'
      await input.fill(complete)
      await button('Back to conversation').click()
      await page.locator('.work-row').filter({ hasText: '#104' }).click()
      await page.getByText('Skip a single date without changing the rest of the series.').waitFor()
      await page.locator('.work-row').filter({ hasText: '#81' }).click()
      await page.getByText('Please include a case across midnight.').waitFor()
      await button('Review changes').click()
      await page.locator('.rv-full').waitFor()
      await context.app.evaluate(() => globalThis.releaseDraft())
      await button('Review and submit').click()
      await page.locator('.rv-draft').getByText(complete, { exact: true }).waitFor()
      assert.deepEqual(await context.app.evaluate(() => globalThis.reviewWrites), [])
    },
  )

  test(
    'keeps a review draft when another client changes the pending review before confirmation',
    { timeout: 30000 },
    async (t) => {
      const context = await fixture(t)
      const page = await prepareReview(context)
      const button = (name) => page.getByRole('button', { name, exact: true })
      await button('Review changes').click()
      const diff = page.getByRole('combobox', { name: 'Compare changes' })
      await diff.waitFor()
      assert.equal(await diff.inputValue(), 'c'.repeat(40))
      await page.locator('.work-list').waitFor({ state: 'hidden' })
      await diff.selectOption('')
      const layout = page.getByRole('combobox', { name: 'Diff layout' })
      for (const mode of ['split', 'unified']) {
        await layout.selectOption(mode)
        for (const [side, token] of [
          ['LEFT', '5'],
          ['RIGHT', '7'],
        ]) {
          const span = page
            .locator('.rv-code code[data-op="' + side + '"] .shiki-token')
            .filter({ hasText: token })
            .first()
          await span.waitFor()
          assert.ok(
            await span.evaluate(
              (node) => getComputedStyle(node).color !== getComputedStyle(node.parentElement).color,
            ),
          )
        }
        await button('Comment on old line 41').waitFor()
        await button('Comment on new line 42').waitFor()
      }
      await button('Comment on new line 42').click()
      const body = 'Please test the midnight connection.'
      await page.getByRole('textbox', { name: 'Line comment' }).fill(body)
      await button('Save draft').click()
      await button('Review and submit').click()
      await page.locator('.rv-draft input').check()
      await button('Preview saving 1 to GitHub').click()
      await page.locator('.rv-confirm').getByText(body, { exact: true }).waitFor()
      await button('Cancel').click()
      await button('Back to conversation').click()
      await page.locator('.work-list').waitFor()
      // Reopen through a second item to discard the in-memory editor.
      await page.locator('.work-row').filter({ hasText: '#104' }).click()
      await page.getByText('Skip a single date without changing the rest of the series.').waitFor()
      await page.locator('.work-row').filter({ hasText: '#81' }).click()
      await page.getByText('Please include a case across midnight.').waitFor()
      await button('Review changes').click()
      await button('Review and submit').click()
      await page.locator('.rv-draft input').check()
      await button('Preview saving 1 to GitHub').click()
      await page.locator('.rv-confirm').getByText(body, { exact: true }).waitFor()
      await context.app.evaluate(() => {
        const pr = globalThis.reviewPR
        pr.pending = {
          totalCount: 1,
          nodes: [
            {
              id: 'new-pending',
              state: 'PENDING',
              body: 'Updated elsewhere.',
              viewerDidAuthor: true,
              commit: { oid: pr.headRefOid },
              comments: {
                totalCount: 1,
                nodes: [
                  {
                    id: 'prior-1',
                    subjectType: 'LINE',
                    path: 'src/route.ts',
                    body: 'Check the platform.',
                    line: 41,
                    startLine: null,
                    outdated: false,
                  },
                ],
              },
            },
          ],
        }
        globalThis.addPendingThread(pr.pending.nodes[0].comments.nodes[0], 'LEFT')
      })
      await button('Save selected comments to GitHub').click()
      await page.getByText(/pending review changed/).waitFor()
      await page.locator('.rv-pending').getByText('Updated elsewhere.').waitFor()
      await page.locator('.rv-draft').getByText(body, { exact: true }).waitFor()
      assert.deepEqual(await context.app.evaluate(() => globalThis.reviewWrites), [])
      assert.equal((await page.evaluate(() => JSON.stringify(localStorage))).includes(body), false)
      await page.getByText(/A pending review appeared/).waitFor()
      await page.locator('.rv-draft input').check()
      await button('Preview adding 1 to pending review').click()
      await button('Add selected comments to pending review').click()
      await page.getByText('Pending on GitHub (2)').waitFor()
      await page.getByText('Local drafts (0)').waitFor()
      const writes = () => context.app.evaluate(() => globalThis.reviewWrites)
      assert.deepEqual(await writes(), [
        { pullRequestReviewId: 'new-pending', path: 'src/route.ts', line: 42, side: 'RIGHT', body },
      ])
      await button('Preview review').click()
      const confirmation = page.locator('.rv-confirm')
      await confirmation.getByText('Check the platform.').waitFor()
      await confirmation.getByText('src/route.ts · Old 41', { exact: true }).waitFor()
      await confirmation.getByText('src/route.ts · New 42', { exact: true }).waitFor()
      await confirmation.getByText(body).waitFor()
      await button('Submit comment review').click()
      await page.getByText('GitHub confirmed the action.').waitFor()
      assert.deepEqual((await writes()).slice(1), [
        { pullRequestReviewId: 'new-pending', event: 'COMMENT' },
      ])
    },
  )
}
