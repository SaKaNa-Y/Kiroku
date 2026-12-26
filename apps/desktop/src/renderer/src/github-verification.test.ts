import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { Account } from '../../shared/accounts'
import { VerificationSchedule } from './github-verification'

const minute = 60_000
const hour = minute * 60
const tick = (ms: number) => vi.advanceTimersByTimeAsync(ms)

function account(values?: Partial<Account>): Account {
  return {
    host: 'github.com',
    id: 27,
    login: 'reader',
    method: 'cli',
    version: 'abc',
    notifications: 'unknown',
    state: 'connected',
    status: 'connected',
    verifiedAt: Date.now(),
    ...values,
  }
}

function setup() {
  const verify = vi.fn(async (_account: Account, _manual: boolean) => account())
  const exhausted = vi.fn()
  const schedule = new VerificationSchedule({ visible: true, online: true, verify, exhausted })
  return { schedule, verify, exhausted }
}

beforeEach(() => {
  vi.useFakeTimers()
})
afterEach(() => {
  vi.useRealTimers()
})

it('checks a remembered account at startup, then checks hourly only while visible', async () => {
  const { schedule, verify } = setup()
  schedule.set(account(), true)
  await tick(hour - 1)
  expect(verify).toHaveBeenCalledTimes(1)
  await tick(1)
  expect(verify).toHaveBeenCalledTimes(2)
  schedule.visible(false)
  await tick(3 * hour)
  expect(verify).toHaveBeenCalledTimes(2)
  schedule.visible(true)
  await tick(1)
  schedule.visible(true)
  expect(verify).toHaveBeenCalledTimes(3)
})

it('coalesces wake and manual checks and skips wake after a recent success', async () => {
  const { schedule, verify } = setup()
  schedule.set(account())
  await tick(15 * minute)
  schedule.wake()
  expect(verify).not.toHaveBeenCalled()
  await tick(1)
  schedule.wake()
  schedule.wake()
  await schedule.manual()
  expect(verify).toHaveBeenCalledTimes(1)
  await schedule.manual()
  expect(verify).toHaveBeenLastCalledWith(expect.anything(), true)
  schedule.wake()
  expect(verify).toHaveBeenCalledTimes(2)
})

it('bounds transient retries from each failure and clears the warning on recovery', async () => {
  const { schedule, verify, exhausted } = setup()
  verify.mockImplementation(async () => {
    await new Promise((resolve) => setTimeout(resolve, 500))
    return account({ status: 'unavailable' })
  })
  schedule.set(account(), true)
  for (const [index, delay] of [30_000, 2 * minute, 5 * minute].entries()) {
    await tick(500 + delay - 1)
    expect(verify).toHaveBeenCalledTimes(index + 1)
    expect(exhausted).not.toHaveBeenCalledWith(true)
    await tick(1)
  }
  await tick(500 + hour - 1)
  expect(verify).toHaveBeenCalledTimes(4)
  expect(exhausted).toHaveBeenLastCalledWith(true)
  verify.mockResolvedValueOnce(account())
  await tick(1)
  expect(verify).toHaveBeenCalledTimes(5)
  expect(exhausted).toHaveBeenLastCalledWith(false)
})

it('waits offline and checks on recovery only after an unreachable result', async () => {
  const { schedule, verify } = setup()
  verify.mockResolvedValueOnce(account({ status: 'unreachable' }))
  schedule.set(account(), true)
  await tick(1)
  schedule.online(false)
  await tick(2 * minute)
  expect(verify).toHaveBeenCalledTimes(1)
  schedule.online(true)
  await tick(1)
  schedule.online(false)
  schedule.online(true)
  await tick(5 * minute)
  expect(verify).toHaveBeenCalledTimes(2)
})

it('respects a rate limit for manual, wake and scheduled checks', async () => {
  const { schedule, verify } = setup()
  verify.mockResolvedValueOnce(account({ status: 'rate-limited', retryAt: Date.now() + 2 * hour }))
  schedule.set(account(), true)
  await tick(2 * hour - 1)
  await schedule.manual()
  schedule.wake()
  expect(verify).toHaveBeenCalledTimes(1)
  await tick(1)
  expect(verify).toHaveBeenCalledTimes(2)
})

it('waits for unlock and stops on rejection', async () => {
  const { schedule, verify } = setup()
  verify.mockResolvedValueOnce(account({ state: 'paused', status: 'rejected' }))
  schedule.set(account({ state: 'locked' }), true)
  await tick(2 * hour)
  expect(verify).not.toHaveBeenCalled()
  schedule.wake()
  await tick(2 * hour)
  schedule.wake()
  await schedule.manual()
  expect(verify).toHaveBeenCalledTimes(1)
})

it('ignores late results and cancels pending retries on replacement or sign-out', async () => {
  const { schedule, verify } = setup()
  verify.mockResolvedValue(account({ status: 'unreachable' }))
  schedule.set(account(), true)
  schedule.set(account({ version: 'replacement' }))
  await tick(hour)
  expect(verify).toHaveBeenCalledTimes(2)
  expect(verify).toHaveBeenLastCalledWith(
    expect.objectContaining({ version: 'replacement' }),
    false,
  )
  schedule.set()
  await tick(2 * hour)
  schedule.wake()
  await schedule.manual()
  expect(verify).toHaveBeenCalledTimes(2)
})

it('preserves the automatic retry deadline when a manual check also fails', async () => {
  const { schedule, verify } = setup()
  verify.mockResolvedValue(account({ status: 'unavailable' }))
  schedule.set(account(), true)
  await tick(10000)
  await schedule.manual()
  await tick(19999)
  expect(verify).toHaveBeenCalledTimes(2)
  await tick(1)
  expect(verify).toHaveBeenCalledTimes(3)
  await tick(120000)
  expect(verify).toHaveBeenCalledTimes(4)
})

it('resumes the remaining delay and retry count in a new window', async () => {
  const { schedule, verify, exhausted } = setup()
  const failed = account({ status: 'unavailable' })
  verify.mockResolvedValue(failed)
  schedule.set(failed, true, { due: Date.now() + 25_000, retry: 1, exhausted: false })
  await tick(24_999)
  expect(verify).not.toHaveBeenCalled()
  await tick(120_000)
  expect(verify).toHaveBeenCalledTimes(1)
  await tick(1)
  expect(verify).toHaveBeenCalledTimes(2)
  schedule.set(failed, true, { due: Date.now() + hour, retry: 0, exhausted: true })
  expect(exhausted).toHaveBeenLastCalledWith(true)
  await tick(hour - 1)
  expect(verify).toHaveBeenCalledTimes(2)
})
