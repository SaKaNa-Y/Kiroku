import assert from 'node:assert/strict'
import { test } from 'node:test'
import { prepareWork } from './github-work.mjs'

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
      switch (address.slice(api.length)) {
        case '/runs/428/attempts/2':
          return Response.json({
            id: 428,
            repository: { full_name: repo },
            head_sha: sha,
            run_number: 94,
            run_attempt: 2,
            status: 'completed',
            conclusion: 'failure',
          })
        case '/runs/428/attempts/2/jobs?per_page=100&page=1':
          return Response.json({ total_count: 1, jobs: [job] })
        case '/jobs/902':
          return Response.json(job)
        case '/jobs/902/steps/3/logs':
          return new Response(null, { status: 302, headers: { location } })
        default:
          throw new Error('Unexpected operation')
      }
    }
  })
  await page.locator('.work-entry').click()
  await page.locator('.work-row').filter({ hasText: '#81' }).click()
  await page.getByText('Please include a case across midnight.').waitFor()
  return page
}

export function registerChecks(fixture) {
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

  test('can collapse a log without leaving the conversation', async (t) => {
    const page = await prepareChecks(await fixture(t))
    const button = (name) => page.getByRole('button', { name, exact: true })
    await button('Checks and logs').click()
    await button('Jobs and steps').click()
    await button('View log').click()
    await page.getByText('End of step confirmed', { exact: true }).waitFor()
    await button('Close log').click()
    await button('Checks and logs').click()
    await page.getByText('Please include a case across midnight.').waitFor()
  })
}
