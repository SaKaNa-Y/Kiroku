import assert from 'node:assert/strict'
import { test } from 'node:test'
import { fakeStorage, prepareWork } from './github-work.mjs'

export async function prepareChecks(context) {
  const page = await prepareWork(context)
  await context.app.evaluate(() => {
    const previous = globalThis.fetch
    globalThis.checks = []
    const repo = 'demo/transit'
    const sha = 'a'.repeat(40)
    const api = 'https://api.github.com/repos/' + repo + '/actions'
    const location = 'https://example.blob.core.windows.net/jobs/log?sig=fixture'
    const job = {
      id: 902,
      run_id: 428,
      run_attempt: 2,
      head_sha: sha,
      run_url: api + '/runs/428',
      name: 'Transfer tests',
      labels: ['macos-latest'],
      status: 'completed',
      conclusion: 'failure',
      steps: [{ number: 3, name: 'Check transfers', status: 'completed', conclusion: 'failure' }],
    }
    const target = 'src/transfer.ts'
    const check = {
      __typename: 'CheckRun',
      id: 'check-id',
      repository: { nameWithOwner: repo },
      name: job.name,
      status: 'COMPLETED',
      conclusion: 'FAILURE',
      checkSuite: {
        app: { name: 'GitHub Actions' },
        commit: { oid: sha },
        workflowRun: {
          resourcePath: '/demo/transit/actions/runs/428',
          runNumber: 94,
          runAttempt: 2,
          workflow: { name: 'CI' },
        },
      },
      detailsUrl: 'https://github.com/demo/transit/actions/runs/428/job/902',
      annotations: {
        pageInfo: { hasNextPage: false },
        nodes: [
          {
            annotationLevel: 'FAILURE',
            path: target,
            blobUrl: 'https://github.com/' + repo + '/blob/' + sha + '/' + target,
            message: 'Expected 7 minutes',
            location: { start: { line: 3 }, end: { line: 3 } },
          },
          {
            annotationLevel: 'WARNING',
            path: 'src/route.ts',
            message: 'No confirmed revision',
            location: { start: { line: 4 }, end: { line: 4 } },
          },
        ],
      },
    }
    const commit = {
      oid: sha,
      statusCheckRollup: {
        state: 'FAILURE',
        contexts: { nodes: [check], pageInfo: { hasNextPage: false } },
      },
    }
    globalThis.workNodes.find(
      (node) => node.number === 81,
    ).commits.nodes[0].commit.statusCheckRollup.state = 'FAILURE'
    globalThis.fetch = async (url, init) => {
      const address = String(url)
      const { query } = init?.body ? JSON.parse(init.body) : {}
      const auth = new Headers(init?.headers).get('authorization')
      if (address === location) {
        globalThis.checks.push(auth ? 'leak' : 'download')
        if (globalThis.interrupt) {
          globalThis.interrupt = false
          return new Response(
            new ReadableStream({
              start(controller) {
                controller.error(new Error('Interrupted before the first line'))
              },
            }),
          )
        }
        if (globalThis.tailOnly)
          return new Response(
            [
              ...Array.from({ length: 31 }, (_, i) => {
                if (globalThis.tailOnly === 'long' && i >= 22) return 'a'.repeat(12000)
                if (i === 20) return '##[group]Prepare'
                if (i === 24) return '##[endgroup]'
                return 'Step ' + (i + 1)
              }),
              'Process completed with exit code 1.',
            ].join('\n'),
          )
        return new Response(
          [
            'Loading routes',
            'Testing station A',
            'Track 4',
            'Boarding time 00:30',
            'Changed platform',
            'Calculate transfer',
            '##[error]Expected 7 minutes',
            'Received 5 minutes',
            'at src/transfer.ts:3',
            'One assertion failed',
            'Finished in 63 ms',
            'Exit code 1',
            'Saving report',
            'Done',
          ].join('\n'),
        )
      }
      if (!address.startsWith(api + '/') && !/^query (PullChecks|CheckSource)/.test(query))
        return previous(url, init)
      if (!auth?.endsWith(' github_pat_example')) throw new Error('Wrong account')
      globalThis.checks.push(query ? query.split('(')[0] : address.slice(api.length))
      if (query) {
        if (globalThis.httpDenial) return new Response(null, { status: 403 })
        if (globalThis.denyCheckRead)
          return Response.json({
            data: {
              viewer: { databaseId: 42 },
              repository: { nameWithOwner: repo, pullRequest: null },
            },
            errors: [{ type: 'FORBIDDEN', path: ['repository', 'pullRequest'] }],
          })
        if (globalThis.nextHead && query.startsWith('query PullChecks')) {
          const oid = 'b'.repeat(40)
          return Response.json({
            data: {
              viewer: { databaseId: 42 },
              repository: {
                nameWithOwner: repo,
                pullRequest: {
                  number: 81,
                  headRefOid: oid,
                  commits: { nodes: [{ commit: { oid, statusCheckRollup: null } }] },
                },
              },
            },
          })
        }
        const data = query.startsWith('query CheckSource')
          ? {
              object: {
                oid: sha,
                file: {
                  path: target,
                  mode: 33188,
                  object: {
                    __typename: 'Blob',
                    isBinary: false,
                    isTruncated: false,
                    text: 'export function minimumTransfer() {\n  // Walking time in minutes\n  return 5\n}\n',
                  },
                },
              },
            }
          : { pullRequest: { number: 81, headRefOid: sha, commits: { nodes: [{ commit }] } } }
        return Response.json({
          data: { viewer: { databaseId: 42 }, repository: { nameWithOwner: repo, ...data } },
        })
      }
      const route = address.slice(api.length)
      const attempt = route.startsWith('/runs/428/attempts/1') ? 1 : 2
      if (globalThis.extraSteps && job.steps.length === 1)
        for (const number of [4, 5, 6, 7])
          job.steps.push({ ...job.steps[0], number, name: 'Report ' + number })
      const jobs = (attempt) => {
        const mac = { ...job, id: attempt === 2 ? 902 : 882, run_attempt: attempt }
        return globalThis.matrix
          ? [{ ...mac, id: mac.id - 1, labels: ['ubuntu-latest'] }, mac]
          : [mac]
      }
      switch (route) {
        case '/runs/428/attempts/1':
        case '/runs/428/attempts/2':
          return Response.json({
            id: 428,
            repository: { full_name: repo },
            head_sha: sha,
            run_number: 94,
            run_attempt: attempt,
            status: 'completed',
            conclusion: 'failure',
          })
        case '/runs/428/attempts/1/jobs?per_page=100&page=1':
        case '/runs/428/attempts/2/jobs?per_page=100&page=1':
          return Response.json({ total_count: jobs(attempt).length, jobs: jobs(attempt) })
      }
      for (const item of [...jobs(2), ...jobs(1)]) {
        if (route === '/jobs/' + item.id) {
          if (globalThis.jobStatus) return new Response(null, { status: globalThis.jobStatus })
          return Response.json(item)
        }
        if (
          item.steps.some(
            (step) => route === '/jobs/' + item.id + '/steps/' + step.number + '/logs',
          )
        )
          return new Response(null, { status: 302, headers: { location } })
      }
      throw new Error('Unexpected operation')
    }
  })
  await page.locator('.work-entry').click()
  await page.locator('.work-row').filter({ hasText: '#81' }).click()
  await page.getByText('Please include a case across midnight.').waitFor()
  return page
}

export function registerChecks(fixture) {
  test(
    'pages through earlier commits without disturbing an open step',
    { timeout: 30000 },
    async (t) => {
      const context = await fixture(t)
      const page = await prepareChecks(context)
      await context.app.evaluate(() => {
        const previous = globalThis.fetch
        const sha = 'a'.repeat(40)
        const earlier = 'c'.repeat(40)
        globalThis.fetch = async (url, init) => {
          const { query, variables } = init?.body ? JSON.parse(init.body) : {}
          const envelope = (data) =>
            Response.json({
              data: {
                viewer: { databaseId: 42 },
                repository: { nameWithOwner: 'demo/transit', ...data },
              },
            })
          if (query?.startsWith('query CheckHistory')) {
            const first = !variables.before
            const ids = first
              ? [...Array.from({ length: 49 }, (_, i) => String(i).padEnd(40, 'd')), sha]
              : [earlier]
            return envelope({
              pullRequest: {
                number: 81,
                headRefOid: sha,
                baseRefOid: 'f'.repeat(40),
                commits: {
                  nodes: ids.map((oid) => ({ commit: { oid } })),
                  totalCount: 51,
                  pageInfo: { hasPreviousPage: first, startCursor: 'first' },
                },
              },
            })
          }
          if (query?.startsWith('query RevisionChecks') && variables.sha === earlier)
            return envelope({ object: { oid: earlier, statusCheckRollup: null } })
          if (String(url).includes('/actions/runs?head_sha=')) {
            const head_sha = new URL(url).searchParams.get('head_sha')
            return Response.json({
              total_count: 2,
              workflow_runs: [17, 18].map((id) => ({
                id,
                name: 'Tests',
                repository: { full_name: 'demo/transit' },
                run_number: id,
                head_sha,
                run_attempt: 2,
              })),
            })
          }
          return previous(url, init)
        }
      })
      const button = (name) => page.getByRole('button', { name, exact: true })
      await button('Checks and logs').click()
      await button('Jobs and steps').click()
      await button('View log').click()
      const active = page.locator('.ci-log:visible')
      await active.getByText('End of step confirmed', { exact: true }).waitFor()
      await active.getByRole('searchbox').fill('Received 5 minutes')
      await button('Find').click()
      await active.getByText('Matching lines · 1').waitFor()
      await button('History').click()
      await page.getByText('Commits loaded · 50 of 51').waitFor()
      await button('Load earlier commits').click()
      await page.getByText('Commits loaded · 51 of 51').waitFor()
      assert.equal(await button('Load earlier commits').count(), 0)
      await page.getByRole('combobox', { name: 'Earlier commit' }).selectOption('c'.repeat(40))
      const runs = page.getByRole('combobox', { name: 'Workflow runs' })
      await runs.locator('option[value="18"]').waitFor({ state: 'attached' })
      await runs.selectOption('18')
      await active.getByText('Matching lines · 1').waitFor()
      assert.equal(
        await context.app.evaluate(() => globalThis.checks.filter((x) => x === 'download').length),
        1,
      )
    },
  )

  test(
    'opens an original CI notification independently of the PR head and read preference',
    { timeout: 30000 },
    async (t) => {
      const context = await fixture(t)
      await fakeStorage(context.app)
      const page = await prepareChecks(context)
      await page.locator('.work-toolbar .work-back').first().click()
      await page.locator('.github-work').waitFor({ state: 'hidden' })
      await context.app.evaluate(() => {
        const previous = globalThis.fetch
        globalThis.nextHead = true
        const base = 'https://api.github.com/repos/demo/transit'
        const active = ['/428/attempts/1', '/429'].map((suffix, index) => ({
          id: String(5401 + index),
          unread: true,
          reason: 'ci_activity',
          updated_at: '2026-06-03T10:00:00Z',
          repository: { full_name: 'demo/transit' },
          subject: {
            type: 'CheckSuite',
            title: index ? 'Nightly build' : 'Transfer check',
            url: base + '/actions/runs' + suffix,
          },
        }))
        globalThis.changes = []
        globalThis.fetch = async (url, init) => {
          const address = String(url)
          const { pathname, searchParams } = new URL(url)
          if (pathname.startsWith('/notifications')) {
            if (pathname === '/notifications')
              return Response.json(searchParams.get('is_done') === 'true' ? [] : active)
            const item = active.find((row) => pathname === '/notifications/threads/' + row.id)
            if (item && init.method === 'GET') return Response.json(item)
            globalThis.changes.push(init.method + ' ' + pathname)
            if (item && init.method === 'PATCH') {
              item.unread = false
              return new Response(null, { status: 205 })
            }
            throw new Error('Unexpected write')
          }
          if (address === base + '/actions/runs/429/attempts/1')
            return Response.json({
              id: 429,
              repository: { full_name: 'demo/transit' },
              head_sha: 'a'.repeat(40),
              run_number: 94,
              run_attempt: 1,
              conclusion: 'success',
            })
          if (address.startsWith(base + '/actions/runs/429/attempts/1/jobs?'))
            return Response.json({ total_count: 0, jobs: [] })
          if (address === base + '/actions/runs/428/attempts/3')
            return Response.json({
              id: 428,
              repository: { full_name: 'demo/transit' },
              head_sha: 'a'.repeat(40),
              run_number: 94,
              run_attempt: 3,
              conclusion: 'success',
            })
          if (address.startsWith(base + '/actions/runs/428/attempts/3/jobs?'))
            return Response.json({ total_count: 0, jobs: [] })
          for (const id of [428, 429])
            if (address === base + '/actions/runs/' + id)
              return Response.json({
                id,
                name: 'CI',
                head_sha: 'a'.repeat(40),
                run_number: 94,
                run_attempt: id === globalThis.newAttempt ? 3 : 2,
                repository: { full_name: 'demo/transit' },
                pull_requests: id === 428 ? [{ number: 81, url: base + '/pulls/81' }] : [],
              })
          return previous(url, init)
        }
      })
      const button = (name) => page.getByRole('button', { name, exact: true })
      const row = (title) => page.locator('.triage-open').filter({ hasText: title })
      const original = row('Transfer check')
      const changes = () => context.app.evaluate(() => globalThis.changes)
      await button('Inbox').click()
      await page.getByLabel('Read account notifications').check()
      await page.evaluate(() => Object.defineProperty(document, 'hasFocus', { value: () => true }))
      await original.click()
      await page.locator('.ci-head code[title="' + 'b'.repeat(40) + '"]').waitFor()
      await page.locator('.ci-check').getByRole('button', { name: 'CI #94 · Attempt 1' }).waitFor()
      assert.deepEqual(await changes(), [])
      assert.equal(await context.app.evaluate(() => globalThis.checks.includes('download')), false)
      await button('View log').click()
      const active = page.locator('.ci-log:visible')
      await active.getByText('End of step confirmed', { exact: true }).waitFor()
      await active.getByRole('searchbox').fill('Received 5 minutes')
      await button('Find').click()
      await active.getByText('Matching lines · 1').waitFor()
      const line = active.locator('[data-line="3"][data-focus="true"]')
      await active.getByRole('textbox', { name: 'Line number' }).fill('3')
      await button('Go to line').click()
      await line.waitFor()
      await page.getByRole('combobox', { name: 'Attempt', exact: true }).selectOption('2')
      await button('CI #94 · Attempt 2').waitFor()
      await page.locator('.ci-check').getByRole('button', { name: 'View log' }).click()
      await active.getByRole('button', { name: 'CI #94 · Attempt 2' }).waitFor()
      await active.getByText('End of step confirmed', { exact: true }).waitFor()
      assert.equal(await line.count(), 0)
      await button('Show current checks').click()
      await button('Original notification').click()
      await page.locator('.ci-check').getByRole('button', { name: 'CI #94 · Attempt 1' }).waitFor()
      await active.getByText('Matching lines · 1').waitFor()
      await line.waitFor()
      assert.equal(
        await context.app.evaluate(() => globalThis.checks.filter((x) => x === 'download').length),
        2,
      )
      assert.deepEqual(await changes(), [])
      await context.app.evaluate(() => {
        globalThis.denyCheckRead = true
      })
      await button('Refresh checks').click()
      await page.getByText(/The linked PR is unavailable/).waitFor()
      assert.equal(await page.locator('.ci-head').count(), 0)
      assert.equal(await button('History').count(), 0)
      await context.app.evaluate(() => {
        globalThis.newAttempt = 428
      })
      await button('Refresh runs').click()
      const selected = page.getByRole('combobox', { name: 'Attempt', exact: true })
      await selected.locator('option[value="3"]').waitFor({ state: 'attached' })
      assert.equal(await selected.inputValue(), '1')
      assert.equal(await page.locator('.ci-head').count(), 0)
      await line.waitFor()
      await active.getByText('Matching lines · 1').waitFor()
      assert.equal(
        await context.app.evaluate(() => globalThis.checks.filter((x) => x === 'download').length),
        2,
      )
      await page.getByLabel('Mark as read when I open a conversation').check()
      await row('Nightly build').click()
      await page.getByText('The original attempt is unknown.').waitFor()
      assert.equal(await page.locator('.ci-head').count(), 0)
      await page.getByRole('combobox', { name: 'Attempt', exact: true }).selectOption('1')
      await page.locator('.ci-check [data-state="passed"]').waitFor()
      const attempts = page.getByRole('combobox', { name: 'Attempt', exact: true })
      assert.equal(await attempts.locator('option[value="3"]').count(), 0)
      await context.app.evaluate(() => {
        globalThis.newAttempt = 429
      })
      await button('Refresh runs').click()
      await attempts.locator('option[value="3"]').waitFor({ state: 'attached' })
      assert.equal(await attempts.inputValue(), '1')
      await page.getByText('The original attempt is unknown.').waitFor()
      assert.deepEqual(await changes(), [])
      await original.click()
      await page.locator('.ci-check').getByRole('button', { name: 'CI #94 · Attempt 1' }).waitFor()
      await original.locator('.triage-dot').waitFor({ state: 'detached' })
      assert.deepEqual(await changes(), ['PATCH /notifications/threads/5401'])
    },
  )
  test('keeps the exit line when ten log lines exceed the byte budget', async (t) => {
    const context = await fixture(t)
    const page = await prepareChecks(context)
    await context.app.evaluate(() => {
      globalThis.tailOnly = 'long'
    })
    const button = (name) => page.getByRole('button', { name, exact: true })
    await button('Checks and logs').click()
    await button('Jobs and steps').click()
    await button('View log').click()
    await page.getByText('End of step confirmed', { exact: true }).waitFor()
    const lines = page.locator('.ci-log [data-line]')
    const visible = () => lines.evaluateAll((rows) => rows.map((row) => Number(row.dataset.line)))
    const exit = page.locator('.ci-log [data-line="32"]')
    await exit.waitFor()
    const jumpAway = async () => {
      await page.getByRole('textbox', { name: 'Line number' }).fill('5')
      await button('Go to line').click()
      await page.locator('.ci-log [data-line="5"]').waitFor()
    }
    const tail = await visible()
    await jumpAway()
    await button('Back to line 32').click()
    await exit.waitFor()
    assert.deepEqual(await visible(), tail)
    assert.equal(tail[0], 24)
    await button('Browse full step').click()
    await button('Return to excerpt').click()
    await exit.waitFor()
    assert.deepEqual(await visible(), tail)
    await button('Show earlier lines · 23 above').click()
    await exit.waitFor({ state: 'detached' })
    const earlier = await visible()
    assert.ok(earlier.includes(23))
    await jumpAway()
    await button('Back to line 23').click()
    await page.locator('.ci-log [data-line="23"]').waitFor()
    assert.deepEqual(await visible(), earlier)
    assert.equal(await page.getByText(/Showing the end of the step/).count(), 0)
    await button('Browse full step').click()
    await exit.waitFor()
    await button('Return to excerpt').click()
    await exit.waitFor({ state: 'detached' })
    assert.deepEqual(await visible(), earlier)
    await button('Return to selected line 32').click()
    await exit.waitFor()
  })

  test('keeps the final exit code while expanding and returning from the full step', async (t) => {
    const context = await fixture(t)
    const page = await prepareChecks(context)
    await context.app.evaluate(() => {
      globalThis.tailOnly = true
    })
    const button = (name) => page.getByRole('button', { name, exact: true })
    await button('Checks and logs').click()
    await button('Jobs and steps').click()
    await button('View log').click()
    await page.getByText('End of step confirmed', { exact: true }).waitFor()
    const lines = page.locator('.ci-log [data-line]')
    const visible = () => lines.evaluateAll((rows) => rows.map((row) => Number(row.dataset.line)))
    await page.locator('.ci-log [data-line="23"]').waitFor()
    const tail = (count) => Array.from({ length: count }, (_, i) => 33 - count + i)
    assert.deepEqual(await visible(), tail(10))
    await button('Show earlier lines · 22 above').click()
    await page.locator('.ci-log [data-line="13"]').waitFor()
    assert.deepEqual(await visible(), tail(20))
    await button('Browse full step').click()
    await page.locator('.ci-log [data-line="1"]').waitFor()
    await button('Return to excerpt').click()
    await page.locator('.ci-log [data-line="1"]').waitFor({ state: 'detached' })
    assert.deepEqual(await visible(), tail(20))
    const exit = page.locator('.ci-log').getByText('Process completed with exit code 1.')
    await exit.waitFor()
    const atEnd = page.getByText(/Showing the end of the step/)
    await atEnd.waitFor()
    await button('Group · Prepare').click()
    await exit.waitFor({ state: 'hidden' })
    assert.deepEqual(await visible(), [21, 22, 23, 24, 25])
    assert.equal(await atEnd.count(), 0)
    await button('Close log').click()
    await page.locator('.ci-log').waitFor({ state: 'detached' })
    await button('Checks and logs').click()
    await page.locator('.ci-content').waitFor({ state: 'detached' })
    await page.getByText('Please include a case across midnight.').waitFor()
  })

  test(
    'opens a completed step and compares an exact log match with the annotated commit',
    { timeout: 30000 },
    async (t) => {
      const context = await fixture(t)
      const page = await prepareChecks(context)
      const requests = () => context.app.evaluate(() => globalThis.checks)
      const button = (name) => page.getByRole('button', { name, exact: true })
      assert.deepEqual(await requests(), [])
      await button('Checks and logs').click()
      await button('Jobs and steps').click()
      await button('View log').waitFor()
      assert.ok(!(await requests()).includes('download'))
      await button('View log').click()
      await page.getByText('End of step confirmed', { exact: true }).waitFor()
      await page.getByRole('searchbox', { name: 'Find exact text' }).fill('Received 5 minutes')
      await button('Find').click()
      await page.getByText('Matching lines · 1').waitFor()
      await page.locator('.ci-note code').filter({ hasText: 'src/route.ts:4' }).waitFor()
      assert.equal(await button('src/route.ts:4').count(), 0)
      await button('src/transfer.ts:3').click()
      await page
        .locator('.ci-source [data-focus=true] code .shiki-token')
        .filter({ hasText: 'return' })
        .waitFor()
      assert.equal(
        await page.locator('.ci-source [data-focus=true] code').innerText(),
        '  return 5',
      )
      assert.deepEqual(
        (await requests()).filter((x) => ['leak', 'download'].includes(x)),
        ['download'],
      )
      assert.doesNotMatch(
        await page.evaluate(() => JSON.stringify(localStorage)),
        /Received 5 minutes|sig=fixture/,
      )
      await context.app.evaluate(() => {
        globalThis.nextHead = true
      })
      await button('Refresh checks').click()
      await page.locator('.work-facts [data-checks="NONE"]').waitFor()
      const oid = 'b'.repeat(40)
      for (const block of ['.work-facts', '.ci-head']) {
        assert.equal(
          await page
            .locator(block + ' code')
            .first()
            .getAttribute('title'),
          oid,
        )
      }
      await page
        .locator('.ci-source [data-focus=true] code .shiki-token')
        .filter({ hasText: 'return' })
        .waitFor()
      assert.equal(
        await page.locator('.ci-source [data-focus=true] code').innerText(),
        '  return 5',
      )
      await context.app.evaluate(() => {
        globalThis.denyCheckRead = true
      })
      await button('Refresh checks').click()
      await page.getByText('Please include a case across midnight.').waitFor({ state: 'detached' })
      assert.equal(await page.locator('.ci-panel').count(), 0)
      assert.equal(await page.locator('.work-row').filter({ hasText: '#81' }).count(), 0)
      await page.locator('.work-row').filter({ hasText: '#32' }).waitFor()
    },
  )

  test('withdraws ready status when the PR head and check commit disagree', async (t) => {
    const context = await fixture(t)
    const page = await prepareChecks(context)
    const link = page.locator('.work-link input')
    await link.fill('demo/trips#73')
    await link.press('Enter')
    await page.locator('.work-details [data-status="ready"]').waitFor()
    await context.app.evaluate(() => {
      const previous = globalThis.fetch
      globalThis.fetch = async (url, init) => {
        const { query } = init?.body ? JSON.parse(init.body) : {}
        if (!query?.startsWith('query PullChecks')) return previous(url, init)
        const pullRequest = globalThis.workNodes.find((node) => node.number === 73)
        return Response.json({
          data: {
            viewer: { databaseId: 42 },
            repository: {
              nameWithOwner: 'demo/trips',
              pullRequest: { ...pullRequest, headRefOid: 'b'.repeat(40) },
            },
          },
        })
      }
    })
    await page.getByRole('button', { name: 'Checks and logs' }).click()
    await page.locator('.ci-head code[title="' + 'b'.repeat(40) + '"]').waitFor()
    await page.locator('.work-facts [data-checks="UNKNOWN"]').waitFor()
    await page.locator('.work-details [data-status="unknown"]').waitFor()
  })

  test('rechecks a hidden log before redisplay without downloading it again', async (t) => {
    const context = await fixture(t)
    const page = await prepareChecks(context)
    await context.app.evaluate(() => {
      globalThis.extraSteps = true
    })
    const button = (name) => page.getByRole('button', { name, exact: true })
    await button('Checks and logs').click()
    await button('Jobs and steps').click()
    const active = page.locator('.ci-log:visible')
    const output = active.getByRole('region', { name: 'Step output' })
    await button('View log').first().click()
    await output.waitFor()
    await active.getByRole('searchbox').fill('Received 5 minutes')
    await button('Find').click()
    await active.getByText('Matching lines · 1').waitFor()
    await button('View log').nth(1).click()
    await active.getByText(/4\. Report 4/).waitFor()
    await output.waitFor()
    await context.app.evaluate(() => {
      globalThis.jobStatus = 502
    })
    const tab = (step) => button('Transfer tests · macos-latest · #902 · #94.2 · ' + step)
    await tab(3).click()
    await active.getByText('This result is unavailable. Try again later.').waitFor()
    assert.equal(await output.count(), 0)
    assert.equal(await active.getByRole('searchbox').count(), 0)
    await context.app.evaluate(() => {
      globalThis.jobStatus = undefined
    })
    await active.getByRole('button', { name: 'Try again' }).click()
    await active.getByText('Matching lines · 1').waitFor()
    assert.equal(
      await context.app.evaluate(
        () => globalThis.checks.filter((entry) => entry === 'download').length,
      ),
      2,
    )
    await context.app.evaluate(() => {
      globalThis.jobStatus = 403
    })
    await tab(4).click()
    await page.getByText(/GitHub could not confirm access to this result/).waitFor()
    assert.equal(await page.locator('.ci-log').count(), 0)
    await page.getByText('Please include a case across midnight.').waitFor()
  })

  test(
    'a late step denial clears the log even after another wake confirmed access',
    { timeout: 30000 },
    async (t) => {
      const context = await fixture(t)
      const page = await prepareChecks(context)
      const button = (name) => page.getByRole('button', { name, exact: true })
      await button('Checks and logs').click()
      await button('Jobs and steps').click()
      await button('View log').click()
      const output = page.getByRole('region', { name: 'Step output' })
      await output.waitFor()
      await context.app.evaluate(() => {
        const previous = globalThis.fetch
        globalThis.probe = Promise.withResolvers()
        globalThis.fetch = async (url, init) => {
          if (String(url).endsWith('/steps/3/logs') && !globalThis.refuse) {
            return new Promise((resolve) => {
              globalThis.refuse = () => resolve(new Response(null, { status: 404 }))
              globalThis.probe.resolve()
            })
          }
          return previous(url, init)
        }
      })
      const sleep = (asleep) =>
        context.app.evaluate(({ BrowserWindow }, value) => {
          BrowserWindow.getAllWindows()[0].webContents.send('kiroku:github-power', value)
        }, asleep)
      await sleep(true)
      await output.waitFor({ state: 'hidden' })
      await sleep(false)
      await page.getByText('Opening the step log…').waitFor()
      await context.app.evaluate(() => globalThis.probe.promise)
      assert.equal(await output.count(), 0)
      await sleep(true)
      await page.locator('.ci-log').waitFor({ state: 'hidden' })
      await sleep(false)
      await output.waitFor()
      await context.app.evaluate(() => globalThis.refuse())
      await page.locator('.ci-log').waitFor({ state: 'detached' })
      await page.getByText(/GitHub could not confirm access to this result/).waitFor()
      await button('View log').waitFor()
    },
  )

  test('retries an unopened step and restores the default tail after an empty transfer', async (t) => {
    const context = await fixture(t)
    const page = await prepareChecks(context)
    const button = (name) => page.getByRole('button', { name, exact: true })
    await button('Checks and logs').click()
    await button('Jobs and steps').click()
    await context.app.evaluate(() => {
      globalThis.jobStatus = 502
    })
    await button('View log').click()
    await page
      .locator('.ci-log')
      .getByText(/This result is unavailable/)
      .waitFor()
    await context.app.evaluate(() => {
      globalThis.jobStatus = undefined
      globalThis.interrupt = true
      globalThis.tailOnly = true
    })
    await button('View log').click()
    await page.getByText('0 B read · 0 lines available').waitFor()
    await button('Retry in place').click()
    await page.locator('.ci-log [data-line="32"]').waitFor()
    assert.equal(await page.locator('.ci-log [data-line]').first().getAttribute('data-line'), '23')
    assert.equal(await page.locator('.ci-log').count(), 1)
    await page.locator('.work-row').filter({ hasText: '#32' }).waitFor()
    await context.app.evaluate(() => {
      globalThis.httpDenial = true
    })
    await button('Refresh checks').click()
    await page.getByText('Please include a case across midnight.').waitFor({ state: 'detached' })
    assert.equal(await page.locator('.ci-log').count(), 0)
    assert.equal(
      await page
        .locator('.work-row')
        .filter({ hasText: /#32|#81/ })
        .count(),
      0,
    )
    await page.locator('.work-row').filter({ hasText: '#104' }).waitFor()
  })

  test('matches same-name jobs by runner across attempts with different job IDs', async (t) => {
    const context = await fixture(t)
    const page = await prepareChecks(context)
    await context.app.evaluate(() => {
      globalThis.matrix = true
    })
    const button = (name) => page.getByRole('button', { name, exact: true })
    await button('Checks and logs').click()
    await button('Jobs and steps').click()
    const job = page.getByRole('combobox', { name: 'Job', exact: true })
    assert.equal(await job.inputValue(), '902')
    await page.getByRole('combobox', { name: 'Attempt', exact: true }).selectOption('1')
    await job.locator('option[value="882"]').waitFor({ state: 'attached' })
    assert.equal(await job.inputValue(), '882')
    assert.match(await job.innerText(), /ubuntu-latest · #881/)
    await button('View log').click()
    await page.getByText('End of step confirmed', { exact: true }).waitFor()
    assert.deepEqual(
      await context.app.evaluate(() => globalThis.checks.filter((path) => path.endsWith('/logs'))),
      ['/jobs/882/steps/3/logs'],
    )
  })

  test('reopens a fifth step after the reader releases a buffer', async (t) => {
    const context = await fixture(t)
    const page = await prepareChecks(context)
    await context.app.evaluate(() => {
      globalThis.extraSteps = true
    })
    const button = (name) => page.getByRole('button', { name, exact: true })
    await button('Checks and logs').click()
    await button('Jobs and steps').click()
    const active = page.locator('.ci-log:visible')
    for (let index = 0; index < 4; index++) {
      await button('View log').nth(index).click()
      await active.getByText('End of step confirmed', { exact: true }).waitFor()
    }
    await button('View log').nth(4).click()
    await active.getByText('Close another log before opening this step.').waitFor()
    await button('Transfer tests · macos-latest · #902 · #94.2 · 4').click()
    await active.getByText('End of step confirmed', { exact: true }).waitFor()
    await button('Close log').click()
    await button('View log').nth(4).click()
    await active.getByText(/7\. Report 7/).waitFor()
    await active.getByText('End of step confirmed', { exact: true }).waitFor()
    assert.equal(await page.locator('.ci-log').count(), 4)
  })
}
