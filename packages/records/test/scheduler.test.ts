import assert from 'node:assert/strict'
import { test } from 'node:test'
import { SyncScheduler, type ScheduledRound } from '#src/scheduler'

const status = { type: 'status', sha: 'abc' } as const
const saved = { status: 'saved', commits: [status] }
const cancelled = { status: 'cancelled', commits: [status] }
const access = { authorization: 'first' }

function setup(retryDelays?: number[]) {
  const due = new Map<string, number>()
  const releases: string[] = []
  let authorization = access.authorization
  const calls: (ScheduledRound & { id: string; finish(result?: typeof saved): void })[] = []
  const scheduler = new SyncScheduler({
    retryDelays,
    acquire: async (id) =>
      id === 'busy'
        ? undefined
        : () => {
            releases.push(id)
          },
    authorization: () => authorization,
    due: (id) => due.get(id),
    run(id, round) {
      return new Promise<typeof saved>((resolve) => {
        calls.push({
          id,
          ...round,
          get automatic() {
            return round.automatic
          },
          finish(result = saved) {
            due.delete(id)
            resolve(result)
          },
        })
      })
    },
    snapshot: (id) => ({ id, stage: 'checking' }),
    preview: async (id, key) => (key === 'valid' ? id : undefined),
  })
  return {
    scheduler,
    calls,
    releases,
    due,
    change() {
      authorization = 'second'
    },
  }
}

test('shared waiters can leave independently with the commits already verified', async () => {
  const { scheduler, calls } = setup()
  const controller = new AbortController()
  const first = scheduler.request('a', { ...access, signal: controller.signal })
  const joined = scheduler.request('a', { ...access, targets: ['pr'] })
  assert.equal(calls.length, 1)
  calls[0].verified(status)
  controller.abort()
  assert.deepEqual(await first, { ...cancelled, scope: 'caller' })
  assert.equal(calls[0].signal.aborted, false)
  calls[0].finish()
  assert.equal(await joined, saved)
})

test('the last waiter waits for commit verification and a new caller skips an aborted job', async () => {
  const { scheduler, calls } = setup()
  const controller = new AbortController()
  const first = scheduler.request('a', { ...access, signal: controller.signal })
  controller.abort()
  assert.equal(calls[0].signal.aborted, true)
  const second = scheduler.request('a', access)
  assert.equal(calls.length, 1)
  calls[0].finish(cancelled)
  assert.deepEqual(await first, { ...cancelled, scope: 'sync' })
  calls[1].finish()
  assert.equal(await second, saved)
  const last = new AbortController()
  const final = scheduler.request('a', { ...access, signal: last.signal })
  last.abort()
  calls[2].finish()
  assert.equal(await final, saved)
})

test('partial coverage, identical queued work and independent collections', async () => {
  const { scheduler, calls } = setup()
  const partial = scheduler.request('a', { ...access, targets: ['pr', 'issue'] })
  const subset = scheduler.request('a', { ...access, targets: ['pr'] })
  const full = scheduler.request('a', access)
  const joined = scheduler.request('a', access)
  const other = scheduler.request('b', access)
  assert.deepEqual(
    calls.map((call) => call.id),
    ['a', 'b'],
  )
  calls[1].finish()
  await other
  calls[0].finish()
  await Promise.all([partial, subset])
  assert.equal(calls.length, 3)
  assert.equal(calls[2].targets, undefined)
  calls[2].finish()
  assert.equal(await full, await joined)
})

test('drop abandoned queued requests and reject stale authorization before dispatch', async () => {
  const { scheduler, calls, change } = setup()
  const running = scheduler.request('a', { ...access, targets: ['pr'] })
  const controller = new AbortController()
  const abandoned = scheduler.request('a', {
    ...access,
    targets: ['issue'],
    signal: controller.signal,
  })
  controller.abort()
  assert.deepEqual(await abandoned, { status: 'cancelled', scope: 'sync', commits: [] })
  const stale = scheduler.request('a', access)
  change()
  const next = scheduler.request('a', { authorization: 'second' })
  calls[0].finish()
  await running
  await assert.rejects(stale, /access-changed/)
  assert.equal(calls[1].authorization, 'second')
  calls[1].finish()
  await next
})

test('recompute the earliest eligible wake on limit changes and resume', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'] })
  const { scheduler, calls, due, releases } = setup([])
  due.set('a', 1000)
  due.set('b', 38250)
  assert.equal(await scheduler.start('busy'), false)
  await Promise.all([scheduler.start('a'), scheduler.start('b')])
  t.mock.timers.tick(1000)
  assert.deepEqual(
    calls.map((c) => c.id),
    ['a'],
  )
  assert.deepEqual(calls[0].retryDelays, [])
  due.set('b', 2000)
  scheduler.invalidate()
  t.mock.timers.tick(999)
  assert.equal(calls.length, 1)
  due.set('b', 38250)
  t.mock.timers.tick(1)
  assert.equal(calls.length, 1)
  scheduler.pause()
  t.mock.timers.tick(40000)
  assert.equal(calls.length, 1)
  scheduler.resume()
  t.mock.timers.tick(0)
  assert.equal(calls[1].id, 'b')
  await scheduler.stop('a')
  assert.equal(calls[0].signal.aborted, true)
  assert.equal(calls[1].signal.aborted, false)
  calls[0].finish(cancelled)
  calls[1].finish()
  await scheduler.stop('b')
  assert.deepEqual(releases, ['a', 'b'])
})

test('an automatic consumer survives caller cancellation and can leave a manual joiner running', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'] })
  const { scheduler, calls, due } = setup()
  due.set('a', 1)
  await scheduler.start('a')
  t.mock.timers.tick(1)
  const controller = new AbortController()
  const first = scheduler.request('a', { ...access, signal: controller.signal })
  controller.abort()
  assert.deepEqual(await first, { status: 'cancelled', scope: 'caller', commits: [] })
  const second = scheduler.request('a', access)
  await scheduler.stop('a')
  assert.equal(calls[0].signal.aborted, false)
  calls[0].finish()
  assert.equal(await second, saved)
})

test('observers neither retain a round nor leak preview content across access changes', async () => {
  const { scheduler, calls, change } = setup()
  let events = 0
  const unsubscribe = scheduler.subscribe('a', () => events++)
  scheduler.invalidate('b')
  scheduler.invalidate('a')
  assert.deepEqual(scheduler.getSnapshot('a'), { id: 'a', stage: 'checking' })
  const controller = new AbortController()
  const first = scheduler.request('a', { ...access, signal: controller.signal })
  unsubscribe()
  assert.equal(calls[0].signal.aborted, false)
  scheduler.invalidate('a')
  assert.equal(events, 1)
  const stop = scheduler.subscribe('a', () => events++)
  controller.abort()
  assert.equal(calls[0].signal.aborted, true)
  calls[0].finish(cancelled)
  await first
  stop()
  assert.equal(await scheduler.getPreview('a', 'old'), undefined)
  assert.equal(await scheduler.getPreview('a', 'valid'), 'a')
  const preview = scheduler.getPreview('a', 'valid')
  change()
  assert.equal(await preview, undefined)
})

test('stopping while acquisition is pending prevents late activation and releases ownership once', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'] })
  const { scheduler, calls, due, releases } = setup()
  due.set('a', 1)
  const first = scheduler.start('a')
  const second = scheduler.start('a')
  await scheduler.stop('a')
  assert.equal(await first, false)
  assert.equal(await second, false)
  t.mock.timers.tick(100)
  assert.deepEqual(calls, [])
  assert.deepEqual(releases, ['a'])
})

test('a deadline that elapses during a manual round promotes its retry policy', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'] })
  const { scheduler, due, calls } = setup()
  due.set('a', 10)
  await scheduler.start('a')
  const result = scheduler.request('a', access)
  assert.equal(calls[0].automatic, false)
  t.mock.timers.tick(10)
  assert.equal(calls.length, 1)
  assert.equal(calls[0].automatic, true)
  calls[0].finish()
  await result
  await scheduler.stop('a')
})
