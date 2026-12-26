import assert from 'node:assert/strict'
import { test } from 'node:test'
import { RateLimitedError } from 'forges'
import { createGitHubSync, type RequestProvider, type SyncResult } from '@kiroku/github-sync'

const url = (n: number) => 'https://github.com/example/calendar/issues/' + n
const links = Array.from({ length: 120 }, (_, i) => url(i + 1))
const state = (r: SyncResult) => (r.ok ? r.data.state : r.error.code)
const now = Date.UTC(2026, 0, 1)
const resetAt = new Date(now + 90_000)
function gate() {
  let release!: () => void
  const wait = new Promise<void>((resolve) => {
    release = resolve
  })
  return { wait, release }
}

interface Reply {
  message?: string
  budget?: unknown
  errors?: unknown[]
  headers?: Record<string, string>
  status?: number
}
function fixture(respond: (batch: number) => Promise<Reply>) {
  const calls: number[][] = []
  const signals: AbortSignal[] = []
  const provider: RequestProvider = {
    async request(_method, _path, options) {
      assert.ok(options?.signal)
      const { variables } = options.body as { variables: Record<string, number | string> }
      const numbers = Object.values(variables).filter((v) => typeof v === 'number')
      calls.push(numbers)
      signals.push(options.signal)
      const { budget, errors, headers, status, message } = await respond(calls.length)
      const data: Record<string, unknown> = { rateLimit: budget }
      numbers.forEach((number, i) => {
        data['t' + i] = {
          target: {
            __typename: 'Issue',
            number,
            url: url(number),
            title: 'Issue',
            state: 'OPEN',
            updatedAt: '2026-01-01T00:00:00Z',
            closedAt: null,
          },
        }
      })
      return {
        data: { data, errors, message },
        headers: new Headers(headers),
        status: status ?? 200,
      }
    },
  }
  return { calls, signals, provider, sync: createGitHubSync({ provider }) }
}

test('shares queued and active reads only within one client and releases completed targets', async () => {
  const g = gate()
  const { sync, calls, provider } = fixture(async () => {
    await g.wait
    return {}
  })
  const first = sync.fetch([url(1), url(2)])
  const link = new URL(url(2) + '#issuecomment-7')
  const second = sync.fetch([link, url(3)])
  await Promise.resolve()
  const late = sync.fetch(url(2))
  const other = createGitHubSync({ provider }).fetch(url(2))
  g.release()
  const [a, b, c, d] = await Promise.all([first, second, late, other])
  assert.deepEqual(calls, [[1, 2, 3], [2]])
  assert.equal(b[0].input, link)
  assert.ok([...a, ...b, c, d].every((r) => r.ok))
  assert.notEqual(a[1].ref, c.ref)
  assert.ok((await sync.fetch(url(2))).ok)
  assert.deepEqual(calls.at(-1), [2])
})

test('detaches consumers independently and cancels a batch only after its last target loses interest', async () => {
  const g = gate()
  const { sync, calls, signals } = fixture(async () => {
    await g.wait
    return {}
  })
  const a = new AbortController()
  const b = new AbortController()
  const first = sync.fetch([url(1), url(2)], { signal: a.signal })
  const second = sync.fetch([url(2), url(3)], { signal: b.signal })
  await Promise.resolve()
  a.abort()
  await assert.rejects(first, (e) => e === a.signal.reason)
  assert.equal(signals[0].aborted, false)
  b.abort()
  await assert.rejects(second, (e) => e === b.signal.reason)
  assert.equal(signals[0].aborted, true)
  const fresh = sync.fetch(url(1))
  await Promise.resolve()
  assert.deepEqual(calls, [[1, 2, 3], [1]])
  g.release()
  assert.ok((await fresh).ok)
})

test('drops queued work and keeps an unrelated consumer on the same transport', async () => {
  const g = gate()
  const { sync, calls, signals } = fixture(async () => {
    await g.wait
    return {}
  })
  const controller = new AbortController()
  const pending = sync.fetch(links, { signal: controller.signal })
  const other = sync.fetch(url(2))
  await Promise.resolve()
  controller.abort()
  await assert.rejects(pending)
  assert.ok(!signals[0].aborted)
  g.release()
  assert.ok((await other).ok)
  assert.deepEqual(
    calls.map((c) => c.length),
    [50],
  )
})

test('uses the final point, keeps completed items and checks the deadline on demand', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now })
  const { sync, calls } = fixture(async (batch) => ({
    budget: { cost: 1, remaining: batch === 1 ? 1 : 0, resetAt: resetAt.toISOString() },
  }))
  const inputs = [...links, url(101), 'invalid']
  const result = await sync.fetch(inputs)
  assert.deepEqual(
    calls.map((c) => c.length),
    [50, 50],
  )
  assert.ok(result.slice(0, 100).every((r) => r.ok))
  assert.ok(
    result
      .slice(100, -1)
      .every(
        (r) =>
          !r.ok &&
          r.error.code === 'rate_limited' &&
          r.error.retryAt?.getTime() === resetAt.getTime() &&
          !('data' in r),
      ),
  )
  assert.equal(state(result.at(-1)!), 'invalid_target')
  assert.deepEqual(
    result.map((r) => r.input),
    inputs,
  )
  assert.equal(state(await sync.fetch(url(1))), 'rate_limited')
  t.mock.timers.tick(90_000)
  assert.equal(calls.length, 2)
  assert.ok((await sync.fetch(url(1))).ok)
  assert.equal(calls.length, 3)
})

test('ignores REST balances and unknown budgets, and retains successes across transport failure', async () => {
  const { sync, calls } = fixture(async (batch) => {
    if (batch === 1)
      return { headers: { 'x-ratelimit-resource': 'core', 'x-ratelimit-remaining': '0' } }
    if (batch === 2) return {}
    throw new Error('private')
  })
  const result = await sync.fetch(links)
  assert.deepEqual(
    calls.map((c) => c.length),
    [50, 50, 20],
  )
  assert.ok(result.slice(0, 100).every((r) => r.ok))
  assert.ok(result.slice(100).every((r) => state(r) === 'provider_error'))
})

for (const source of ['partial', 'headers', 'secondary', 'forges']) {
  test('stops queued reads after a limit from ' + source, async (t) => {
    t.mock.timers.enable({ apis: ['Date'], now })
    const { sync, calls } = fixture(async (): Promise<Reply> => {
      switch (source) {
        case 'partial':
          return {
            budget: { remaining: 0, resetAt: resetAt.toISOString() },
            errors: [{ path: ['t1', 'target'], type: 'RATE_LIMITED' }],
          }
        case 'headers':
          return {
            headers: {
              'x-ratelimit-remaining': '0',
              'x-ratelimit-reset': String(resetAt.getTime() / 1000),
            },
          }
        case 'secondary':
          return { status: 429, headers: { 'retry-after': '90', 'x-ratelimit-remaining': '100' } }
        default:
          throw new RateLimitedError('private', 429, 'private', { resetAt })
      }
    })
    const results = await sync.fetch(links)
    assert.equal(calls.length, 1)
    assert.equal(
      results.filter((r) => r.ok).length,
      source === 'partial' ? 49 : source === 'headers' ? 50 : 0,
    )
    if (source === 'partial') assert.equal(state(results[1]), 'rate_limited')
    const last = results.at(-1)!
    assert.ok(!last.ok && last.ref?.number === '120')
    assert.deepEqual(last.error.retryAt, resetAt)
    assert.equal(state(await sync.fetch(url(2))), 'rate_limited')
    assert.equal(calls.length, 1)
  })
}

test('honors a throttle even after an unrelated pathless GraphQL error', async () => {
  for (const types of [
    ['FORBIDDEN', 'RATE_LIMITED'],
    ['RATE_LIMITED', 'FORBIDDEN'],
  ]) {
    const { sync, calls } = fixture(async () => ({ errors: types.map((type) => ({ type })) }))
    const results = await sync.fetch(links)
    assert.equal(calls.length, 1)
    assert.equal(state(results[50]), 'rate_limited')
  }
})

test('uses a reset without a balance only when the server reports a rate limit', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now })
  for (const status of [200, 429]) {
    const { sync, calls } = fixture(async (batch) => ({
      status: batch === 1 ? 200 : status,
      headers: { 'x-ratelimit-reset': String(resetAt.getTime() / 1000) },
      errors: batch === 1 ? [] : [{ type: 'RATE_LIMITED' }],
    }))
    const results = await sync.fetch(links)
    assert.ok(results[0].ok)
    for (const result of results.slice(50)) {
      assert.ok(!result.ok && result.error.code === 'rate_limited')
      assert.deepEqual(result.error.retryAt, resetAt)
    }
    assert.equal(state(await sync.fetch(url(3))), 'rate_limited')
    assert.equal(calls.length, 2)
  }
})

test('a message-only secondary limit stops this queue but permits a later read', async () => {
  const message = 'You have exceeded a secondary rate limit.'
  for (const reply of [
    { errors: [{ message }] },
    { status: 403, message },
    { status: 403, errors: [{ message }] },
  ]) {
    const { sync, calls } = fixture(async (batch) => (batch === 1 ? reply : {}))
    const results = await sync.fetch(links.slice(0, 51))
    assert.equal(calls.length, 1)
    assert.ok(results.every((r) => !r.ok && r.error.code === 'rate_limited' && !r.error.retryAt))
    assert.ok((await sync.fetch(url(51))).ok)
    assert.deepEqual(calls[1], [51])
  }
})

test('keeps the first batch and lets explicit reads use the reserve', async () => {
  const { provider, calls } = fixture(async () => ({
    budget: { cost: 1, remaining: 10, resetAt: new Date(Date.now() + 3600000).toISOString() },
  }))
  let remaining = 100
  const sync = createGitHubSync({
    provider,
    onBudget: (budget) => {
      remaining = budget.remaining
    },
  })
  const automatic = { canDispatch: () => remaining > 10 }
  const results = await sync.fetch(links.slice(0, 51), automatic)
  assert.equal(calls.length, 1)
  assert.ok(results.slice(0, 50).every((r) => r.ok))
  assert.equal(state(results[50]), 'budget_deferred')
  const shared = await Promise.all([sync.fetch(url(51), automatic), sync.fetch(url(51))])
  assert.ok(shared.every((r) => r.ok))
  assert.deepEqual(calls[1], [51])
})

test('shares the secondary limit deadline across desktop collections', async () => {
  const { provider, calls } = fixture(async () => ({
    status: 403,
    message: 'You have exceeded a secondary rate limit.',
  }))
  const sync = createGitHubSync({ provider, backoffOnLimit: true })
  const before = Date.now()
  const a = await sync.fetch(url(1))
  const b = await sync.fetch(url(2))
  assert.ok(!a.ok && !b.ok)
  assert.ok(a.error.retryAt && a.error.retryAt.getTime() >= before + 60000)
  assert.deepEqual(b.error.retryAt, a.error.retryAt)
  assert.equal(calls.length, 1)
})
