import assert from 'node:assert/strict'
import { test } from 'node:test'
import { prepareReview } from './github-review.mjs'

async function readyPull(context, checks = false) {
  const page = await prepareReview(context, checks)
  const button = (name) => page.getByRole('button', { name, exact: true })
  await context.app.evaluate(() => {
    const pr = globalThis.workNodes.find((node) => node.number === 81)
    pr.commits.nodes[0].commit.statusCheckRollup.state = 'SUCCESS'
    pr.reviewRequests.totalCount = 0
  })
  await button('Refresh conversation').click()
  await page.locator('.work-details [data-status="ready"]').waitFor()
  return { page, button }
}

export function registerReviewStatus(fixture) {
  test('keeps delayed check results when a review confirms the same commit', async (t) => {
    const context = await fixture(t)
    const { page, button } = await readyPull(context, true)
    const { app } = context
    await app.evaluate(() => {
      const previous = globalThis.fetch
      const gate = Promise.withResolvers()
      const started = Promise.withResolvers()
      globalThis.checkStarted = started.promise
      globalThis.releaseCheck = gate.resolve
      globalThis.fetch = async (url, init) => {
        if (init?.body && JSON.parse(init.body).query?.startsWith('query PullChecks')) {
          started.resolve()
          await gate.promise
        }
        return previous(url, init)
      }
    })
    await button('Checks and logs').click()
    await app.evaluate(() => globalThis.checkStarted)
    await button('Review discussions').click()
    await page.locator('.rv-excerpts').waitFor()
    await app.evaluate(() => globalThis.releaseCheck())
    await page.locator('.ci-head [data-state="failed"]').waitFor()
    await page.locator('.work-facts [data-checks="FAILURE"]').waitFor()
    assert.equal(await page.locator('.work-details [data-status="ready"]').count(), 0)
  })

  test('withdraws stale approvals after submitting a change request on the same commit', async (t) => {
    const context = await fixture(t)
    const { page, button } = await readyPull(context)
    await context.app.evaluate(() => {
      const previous = globalThis.fetch
      const pr = globalThis.workNodes.find((node) => node.number === 81)
      const gate = Promise.withResolvers()
      const started = Promise.withResolvers()
      globalThis.conversationStarted = started.promise
      globalThis.releaseConversation = gate.resolve
      globalThis.fetch = async (url, init) => {
        const { query, variables } = init?.body ? JSON.parse(init.body) : {}
        if (query?.startsWith('query WorkThread')) {
          const response = await previous(url, init)
          started.resolve()
          await gate.promise
          return response
        }
        if (!query?.includes('result:addPullRequestReview(')) return previous(url, init)
        const { event, pullRequestId, commitOID } = variables.input
        if (event !== 'REQUEST_CHANGES' || pullRequestId !== pr.id || commitOID !== pr.headRefOid)
          throw new Error('Unexpected submission')
        pr.reviewDecision = 'CHANGES_REQUESTED'
        pr.mergeStateStatus = 'BLOCKED'
        pr.updatedAt = '2026-06-03T11:30:00Z'
        globalThis.reviewPR.lastReview.nodes[0].commit.oid = commitOID
        return Response.json({
          data: {
            result: {
              pullRequestReview: {
                id: 'Review81',
                state: 'CHANGES_REQUESTED',
                viewerDidAuthor: true,
                commit: { oid: commitOID },
                pullRequest: { id: pr.id },
                comments: { totalCount: 0 },
              },
            },
          },
        })
      }
    })
    // Keep a conversation read with the old approval in flight across submission.
    await button('Refresh conversation').click()
    await context.app.evaluate(() => globalThis.conversationStarted)
    await button('Review changes').click()
    await button('Review and submit').click()
    await page
      .getByRole('textbox', { name: 'Review summary' })
      .fill('Test the midnight connection.')
    await page.getByRole('combobox', { name: 'Decision' }).selectOption('REQUEST_CHANGES')
    await button('Preview review').click()
    await button('Submit change request').click()
    await page.getByText('GitHub confirmed the action.').waitFor()
    await page.getByText(/The PR head matches your last review/).waitFor()
    await button('Back to conversation').click()
    await page.locator('.work-details [data-status="unknown"]').waitFor()
    await context.app.evaluate(() => globalThis.releaseConversation())
    await page.locator('.work-loading').waitFor({ state: 'detached' })
    await page.locator('.work-details [data-status="unknown"]').waitFor()
    const facts = page.locator('.work-facts')
    assert.doesNotMatch(await facts.innerText(), /Approved|Clean/)
    await facts.locator('[data-checks="SUCCESS"]').waitFor()
    await button('Refresh conversation').click()
    await facts.getByText('Needs changes').waitFor()
    await page.locator('.work-details [data-status="blocked"]').waitFor()
  })
}
