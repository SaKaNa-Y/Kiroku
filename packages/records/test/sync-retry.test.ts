import { test } from 'node:test'
import assert from 'node:assert/strict'
import { planNextSync } from '@kiroku/records/sync'

const timing = { manual: false, attempts: 2, now: 1000, previous: 45000, interval: 120000 }
const network = [{ reason: 'timeout' }]
const limit = [{ reason: 'rate_limited' }]
test('independent provider and network deadlines overlap without resetting each other', () => {
  assert.equal(planNextSync(limit, { ...timing, retryAt: 7000 }).attempts, 2)
  assert.equal(planNextSync(limit, { ...timing, retryAt: 7000, retryDelays: [] }).next, 7000)
  for (const retryAt of [7000, 70000]) {
    const result = planNextSync([...network, ...limit], { ...timing, retryAt })
    assert.equal(result.next, Math.max(31000, retryAt))
    assert.equal(result.attempts, 3)
  }
})
test('exhausted automatic retries stay on regular polling until success', () => {
  for (const retryDelays of [[], [10, 100]]) {
    const result = planNextSync(network, { ...timing, retryDelays })
    assert.equal(result.next, 121000)
    assert.equal(result.attempts, 2)
  }
  assert.equal(planNextSync(network, { ...timing, retryDelays: [10, 100, 500] }).next, 1500)
  assert.equal(planNextSync([], timing).attempts, 0)
})
test('manual failures and partial refreshes leave the regular schedule intact', () => {
  const manual = { ...timing, manual: true }
  const result = planNextSync(network, manual)
  assert.equal(result.next, 45000)
  assert.deepEqual(result.retry, { attempt: 2, retryAt: 31000, scheduled: false })
  assert.equal(planNextSync([], { ...manual, partial: true }).next, 45000)
  assert.equal(planNextSync([], manual).next, 121000)
  assert.equal(
    planNextSync(limit, { ...manual, retryAt: 60000, previous: undefined }).next,
    undefined,
  )
})
