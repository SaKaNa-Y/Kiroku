import assert from 'node:assert/strict'
import { test } from 'node:test'
import { prepareWork } from './github-work.mjs'
import { prepareChecks } from './github-checks.mjs'

export async function prepareActions(context, mode = 'merge') {
  const page = mode === 'rerun' ? await prepareChecks(context) : await prepareWork(context)
  await context.app.evaluate((_, mode) => {
    const original = globalThis.fetch
    const item = globalThis.workNodes.find((node) => node.number === 81)
    const merged = mode === 'cleanup'
    item.reviewRequests.totalCount = 0
    if (merged) item.pullState = 'MERGED'
    const viewer = { databaseId: 42, login: 'example-reader' }
    const head = item.headRefOid
    const oid = 'c'.repeat(40)
    const eventTime = '2026-06-04T11:15:00Z'
    const policy = {
      viewerPermission: 'WRITE',
      isArchived: false,
      isDisabled: false,
      isLocked: false,
    }
    const empty = { totalCount: 0 }
    const source = {
      id: 'R_SOURCE',
      deleteBranchOnMerge: false,
      nameWithOwner: 'noah/transit',
      ...policy,
      defaultBranchRef: { name: 'main' },
      pullRequests: empty,
    }
    const branch = 'fix/night-transfers'
    const ref = {
      name: branch,
      prefix: 'refs/heads/',
      target: { oid: head },
      repository: { id: source.id },
      branchProtectionRule: null,
      refUpdateRule: null,
      associatedPullRequests: empty,
    }
    const base = 'b'.repeat(40)
    const pr = {
      id: item.id,
      number: item.number,
      state: item.pullState,
      merged,
      isDraft: false,
      headRefOid: head,
      headRefName: branch,
      headRef: ref,
      headRepository: source,
      baseRepository: { id: 'R_BASE' },
      baseRefOid: base,
      baseRefName: 'main',
      baseRef: { ...ref, name: 'main', target: { oid: base }, repository: { id: 'R_BASE' } },
      isInMergeQueue: false,
      isMergeQueueEnabled: false,
      mergeQueueEntry: null,
      autoMergeRequest: null,
      stack: null,
      stackEntry: null,
      mergeStateStatus: 'CLEAN',
      mergeable: 'MERGEABLE',
      canBeRebased: true,
      reviewDecision: 'APPROVED',
      reviewRequests: empty,
      viewerCanDeleteHeadRef: true,
      commits: item.commits,
      mergedAt: eventTime,
      mergeCommit: { oid },
      timelineItems: {
        nodes: [
          {
            __typename: 'MergedEvent',
            createdAt: eventTime,
            commit: { oid },
            mergeRefName: 'main',
          },
        ],
      },
    }
    const repo = {
      ...policy,
      id: 'R_BASE',
      nameWithOwner: 'demo/transit',
      pullRequest: pr,
      mergeCommitAllowed: true,
      squashMergeAllowed: true,
      rebaseMergeAllowed: false,
      deleteBranchOnMerge: false,
    }
    const created = new Date(Date.now() - 20000).toISOString()
    globalThis.actionWrites = []
    globalThis.runScopes = 'repo'
    globalThis.fetch = async (url, init) => {
      const path = new URL(url).pathname
      const { query, variables } = init?.body ? JSON.parse(init.body) : {}
      const reply = (repository) => Response.json({ data: { repository, viewer } })
      if (query?.startsWith('query ActionSource')) return reply({ ...source, ref })
      if (query?.startsWith('query Action')) return reply(repo)
      if (query?.startsWith('mutation Action')) {
        const input = variables.input
        globalThis.actionWrites.push(input)
        const result = { clientMutationId: input.clientMutationId }
        if (query.startsWith('mutation ActionMerge'))
          result.pullRequest = { ...pr, state: 'MERGED', merged: true }
        return Response.json({ data: { result } })
      }
      if (
        path === '/repos/demo/transit/rules/branches/main' ||
        path === '/repos/noah/transit/rules/branches/' + encodeURIComponent(branch)
      )
        return Response.json([])
      if (path === '/repos/noah/transit/branches/' + encodeURIComponent(branch))
        return Response.json({ name: branch, protected: false, commit: { sha: head } })
      if (path === '/repos/demo/transit/actions/runs/428')
        return Response.json(
          {
            id: 428,
            run_attempt: 2,
            run_number: 94,
            workflow_id: 25,
            head_sha: head,
            head_branch: branch,
            created_at: created,
            status: 'completed',
            conclusion: 'failure',
            event: 'pull_request',
            repository: { node_id: repo.id, full_name: repo.nameWithOwner },
            head_repository: { node_id: source.id, full_name: source.nameWithOwner },
            pull_requests: [{ number: 81, head: { sha: head }, base: { ref: 'main' } }],
          },
          { headers: { 'x-oauth-scopes': globalThis.runScopes } },
        )
      if (path.endsWith('/rerun-failed-jobs') && init.method === 'POST') {
        globalThis.actionWrites.push(path)
        return Response.json({}, { status: 201 })
      }
      return original(url, init)
    }
  }, mode)
  if (mode === 'rerun') {
    await page.getByRole('button', { name: 'Checks and logs', exact: true }).click()
    await page.getByRole('button', { name: 'Jobs and steps', exact: true }).click()
  } else {
    await page.locator('.work-entry').click()
    if (mode === 'cleanup') {
      const input = page.locator('.work-link input')
      await input.fill('demo/transit#81')
      await input.press('Enter')
    } else await page.locator('.work-row').filter({ hasText: '#81' }).click()
    await page
      .locator('.work-reader h2')
      .filter({ hasText: 'Recalculate night transfers' })
      .waitFor()
  }
  return page
}

export function registerActions(fixture) {
  test('a denied attempt read during rerun removes its open log and jobs', async (t) => {
    const context = await fixture(t)
    const page = await prepareActions(context, 'rerun')
    const button = (name) => page.getByRole('button', { name, exact: true })
    await button('View log').click()
    await page.getByText('End of step confirmed', { exact: true }).waitFor()
    const log = page.locator('.ci-log')
    await log.getByText('Received 5 minutes').waitFor()
    await button('Review failed jobs').click()
    const submit = page.locator('.pa-confirm .pa-submit')
    await submit.waitFor()
    await context.app.evaluate(() => {
      const original = globalThis.fetch
      globalThis.fetch = async (url, init) =>
        new URL(url).pathname.endsWith('/runs/428/attempts/2')
          ? new Response(null, { status: 403 })
          : original(url, init)
    })
    await submit.click()
    await submit.waitFor({ state: 'detached' })
    await log.waitFor({ state: 'detached', timeout: 3000 })
    assert.equal(await button('View log').count(), 0)
    assert.equal(await button('Review failed jobs').count(), 0)
    assert.ok(await page.locator('.ci-head [data-state="failed"]').isVisible())
    assert.deepEqual(await context.app.evaluate(() => globalThis.actionWrites), [])
  })

  test('a delayed merge denial preserves a more recent read of another PR', async (t) => {
    const context = await fixture(t)
    const page = await prepareActions(context)
    const row = (number) => page.locator('.work-row').filter({ hasText: '#' + number })
    await row(32).waitFor()
    await row(27).waitFor()
    await context.app.evaluate(() => {
      const original = globalThis.fetch
      const started = Promise.withResolvers()
      const pending = Promise.withResolvers()
      globalThis.actionStarted = started.promise
      globalThis.denyPreview = () => pending.resolve(new Response(null, { status: 403 }))
      globalThis.fetch = async (url, init) => {
        if (!init?.body || !JSON.parse(init.body).query?.startsWith('query ActionMerge'))
          return original(url, init)
        globalThis.fetch = original
        started.resolve()
        return pending.promise
      }
    })
    await page.getByRole('button', { name: 'Check merge options' }).click()
    await context.app.evaluate(() => globalThis.actionStarted)
    await row(32).click()
    const newer = page.locator('.work-reader h2').filter({ hasText: 'Show the last departure' })
    await newer.waitFor()
    await context.app.evaluate(() => globalThis.denyPreview())
    await row(27).waitFor({ state: 'detached' })
    assert.ok(await newer.isVisible())
    assert.ok(await row(104).isVisible())
    assert.deepEqual(await context.app.evaluate(() => globalThis.actionWrites), [])
  })

  test('keeps the job list open without sending a rerun when the credential loses access', async (t) => {
    const context = await fixture(t)
    const page = await prepareActions(context, 'rerun')
    const launch = page.getByRole('button', { name: 'Review failed jobs' })
    await launch.click()
    const submit = page.locator('.pa-confirm .pa-submit')
    await submit.waitFor()
    await context.app.evaluate(() => {
      globalThis.runScopes = 'notifications'
    })
    await submit.click()
    const denied = page.locator('.pr-action [role=alert]').filter({ hasText: 'write permission' })
    await denied.waitFor()
    await launch.click()
    await denied.waitFor()
    assert.equal(await page.locator('.pa-confirm').count(), 0)
    assert.ok(await page.getByRole('button', { name: 'View log', exact: true }).first().isVisible())
    assert.deepEqual(await context.app.evaluate(() => globalThis.actionWrites), [])
  })

  test('a rejected merge preview hides older work in the same repository', async (t) => {
    const context = await fixture(t)
    const page = await prepareActions(context)
    const row = (number) => page.locator('.work-row').filter({ hasText: '#' + number })
    await row(32).waitFor()
    await row(27).waitFor()
    await context.app.evaluate(() => {
      const original = globalThis.fetch
      globalThis.fetch = async (url, init) => {
        if (init?.body && JSON.parse(init.body).query?.startsWith('query ActionMerge'))
          return new Response(null, { status: 403 })
        return original(url, init)
      }
    })
    await page.getByRole('button', { name: 'Check merge options' }).click()
    await page.locator('.work-reader').waitFor({ state: 'detached' })
    assert.equal(await row(32).count(), 0)
    assert.equal(await row(27).count(), 0)
    assert.ok(await row(104).isVisible())
    assert.deepEqual(await context.app.evaluate(() => globalThis.actionWrites), [])
  })

  for (const mode of ['merge', 'cleanup', 'rerun']) {
    test(
      'previews and confirms a single GitHub ' + mode + ' action',
      { timeout: 30000 },
      async (t) => {
        const context = await fixture(t)
        const page = await prepareActions(context, mode)
        const writes = () => context.app.evaluate(() => globalThis.actionWrites)
        const name = {
          rerun: 'Review failed jobs',
          merge: 'Check merge options',
          cleanup: 'Check remote branch',
        }[mode]
        const launch = page.getByRole('button', { name, exact: true })
        await launch.click()
        const confirm = page.locator('.pa-confirm')
        await confirm.waitFor()
        assert.match(await confirm.innerText(), /noah\/transit:fix\/night-transfers/)
        await confirm.locator('.pa-buttons button').first().click()
        await launch.click()
        await confirm.waitFor()
        assert.deepEqual(await writes(), [])
        if (mode === 'merge') await confirm.locator('select').selectOption('SQUASH')
        await confirm.locator('.pa-submit').click()
        await page
          .locator('.pr-action [role=status]')
          .filter({ hasText: /GitHub (accepted|confirmed)/ })
          .waitFor()
        const sent = await writes()
        assert.equal(sent.length, 1)
        if (mode === 'merge') {
          assert.equal(sent[0].mergeMethod, 'SQUASH')
          assert.equal(sent[0].expectedHeadOid, 'a'.repeat(40))
        } else if (mode === 'cleanup') {
          assert.equal(sent[0].repositoryId, 'R_SOURCE')
          assert.deepEqual(sent[0].refUpdates, [
            {
              name: 'refs/heads/fix/night-transfers',
              beforeOid: 'a'.repeat(40),
              afterOid: '0'.repeat(40),
            },
          ])
        } else assert.equal(sent[0], '/repos/demo/transit/actions/runs/428/rerun-failed-jobs')
      },
    )
  }
}
