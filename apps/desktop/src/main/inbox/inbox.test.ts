import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished, vi } from 'vitest'
import {
  classify,
  defaults,
  inboxInput,
  type InboxInput,
  type RuleSettings,
} from '../../shared/inbox'
import { GitHubFailure, type GitHubSession } from '../github-session'
import { denyInbox, inboxSignOut, runInbox } from './index'
import { markInboxExit } from './store'

const version = 'b39b5ab1-b5fc-48da-acff-95de87b971ac'
const updatedAt = '2026-02-03T11:20:00Z'
const key = { id: '7501', updatedAt }
const done = { kind: 'action', action: 'done', ...key } as const
const display = { ...done, action: 'displayed' } as const
const first = { kind: 'refresh' } as const
const read = { kind: 'permission', setting: 'read', enabled: true } as const
const manual = { ...read, setting: 'manual' } as const
const automatic = { ...read, setting: 'automatic' } as const

function thread(id = key.id) {
  return {
    id,
    reason: 'review_requested',
    unread: true,
    updated_at: updatedAt,
    repository: { full_name: 'example/calendar' },
    subject: {
      title: 'Clock drift',
      type: 'PullRequest',
      url: 'https://api.github.com/repos/example/calendar/pulls/58',
      latest_comment_url: 'https://api.github.com/repos/example/calendar/issues/comments/90',
    },
  }
}

async function fixture() {
  const directory = await mkdtemp(join(tmpdir(), 'kiroku-inbox-'))
  onTestFinished(() => rm(directory, { recursive: true, force: true }))
  const server = { active: [thread()], done: [] as ReturnType<typeof thread>[] }
  const get = vi.fn(async (path: string): Promise<unknown> =>
    path.includes('is_done=true') ? server.done : server.active,
  )
  const write = vi.fn<GitHubSession['write']>().mockResolvedValue(null)
  const vault = new Map<string, string>()
  const storage = {
    isAsyncEncryptionAvailable: vi.fn(async () => true),
    encryptStringAsync: vi.fn(async (body: string) => {
      const id = String(vault.size)
      vault.set(id, body)
      return Buffer.from(id)
    }),
    decryptStringAsync: vi.fn(async (id: Buffer) => ({
      result: vault.get(id.toString())!,
      shouldReEncrypt: false,
    })),
  }
  const lifetime = new AbortController()
  const session: GitHubSession = {
    account: {
      id: 12,
      host: 'github.com',
      version,
      login: 'tester',
      method: 'classic',
      notifications: 'eligible',
      state: 'connected',
    },
    directory,
    lifetime: lifetime.signal,
    signal: new AbortController().signal,
    current: () => true,
    storage,
    read: get,
    write,
    graphql: vi.fn(),
    verifyLog: vi.fn(),
    stream: vi.fn(),
  }
  const ids = new Map<string, string>()
  const run = async (request: InboxInput['request']) => {
    const reply = await runInbox(
      session,
      'updatedAt' in request ? { activity: ids.get(request.id), ...request } : request,
    )
    for (const item of reply.snapshot?.threads ?? [])
      if (item.activity) ids.set(item.id, item.activity)
    return reply
  }
  async function enable() {
    expect((await run(read)).outcome).toBe('ok')
    return run(first)
  }
  return { session, run, enable, get, write, lifetime, server, storage, vault }
}

it('limits the bridge to exact actions and confirmed unsubscribes', () => {
  for (const request of [
    { ...done, path: '/user' },
    { ...done, id: '../22' },
    { ...done, action: 'unsubscribe' },
    { kind: 'unsubscribe', ...key },
    { kind: 'more', done: true, cursor: 'https://elsewhere.example' },
  ])
    expect(inboxInput.safeParse({ version, request }).success).toBe(false)
  expect(
    inboxInput.safeParse({ version, request: { kind: 'unsubscribe', ...key, confirmed: true } })
      .success,
  ).toBe(true)
})

it('requires account read permission, issues no writes on load, and keeps the two write controls independent', async () => {
  const { get, run, enable, write } = await fixture()
  expect((await run(first)).outcome).toBe('denied')
  expect((await run(manual)).outcome).toBe('denied')
  expect(get).not.toHaveBeenCalled()
  const feed = (await enable()).snapshot!
  expect(feed.permissions).toEqual({ read: true, manual: false, automatic: false })
  expect(feed.threads[0]).toMatchObject({
    ...key,
    unread: true,
    number: 58,
    target: 'https://github.com/example/calendar/pull/58',
  })
  expect(get.mock.calls.flat()).toEqual([
    '/notifications?all=true&is_done=false&per_page=50&page=1',
    '/notifications?all=true&is_done=true&per_page=50&page=1',
  ])
  expect((await run(done)).outcome).toBe('denied')
  await run(display)
  expect(write).not.toHaveBeenCalled()
  await run(automatic)
  expect((await run(done)).outcome).toBe('denied')
  expect((await run(display)).snapshot?.threads[0].unread).toBe(false)
  await run(display)
  expect(write.mock.calls).toEqual([
    ['PATCH', '/notifications/threads/7501', undefined, expect.any(Function)],
  ])
  await run(manual)
  expect((await run({ ...done, id: '58' })).outcome).toBe('stale')
  expect((await run({ ...done, updatedAt: '2026-01-01T00:00:00Z' })).outcome).toBe('stale')
  const result = await Promise.all([run(done), run(done)])
  expect(result.map((reply) => reply.outcome)).toEqual(['ok', 'stale'])
  expect(write.mock.calls.slice(1)).toEqual([
    ['DELETE', '/notifications/threads/7501', undefined, expect.any(Function)],
  ])
  expect((await run(first)).snapshot?.threads[0].done).toBe(true)
  await run({ ...read, enabled: false })
  expect((await run({ kind: 'status' })).snapshot?.threads).toEqual([])
  expect((await run(read)).snapshot?.permissions.manual).toBe(false)
})

it('preserves unknown subjects, paginates account-wide data, and keeps the last complete count through a failed refresh', async () => {
  const { server, run, enable, get } = await fixture()
  server.active = Array.from({ length: 50 }, (_, i) => thread(String(i + 1)))
  server.active[4].subject.type = 'CheckSuite'
  server.active[4].subject.url = 'https://untrusted.example/'
  const feed = (await enable()).snapshot!
  expect(feed.partial).toBe(true)
  expect(feed.lastComplete).toBeUndefined()
  expect(feed.threads[4].target).toBeUndefined()
  server.active = [thread('51')]
  const more = (await run({ kind: 'more', done: false })).snapshot!
  expect(get).toHaveBeenLastCalledWith('/notifications?all=true&is_done=false&per_page=50&page=2')
  expect(more.threads).toHaveLength(51)
  expect(more.lastComplete?.count).toBe(51)
  const until = Date.now() + 60_000
  await run({ ...done, action: 'save', id: '51' })
  await run({ kind: 'snooze', id: '51', updatedAt, until })
  server.active = Array.from({ length: 50 }, (_, i) => thread(String(i + 1)))
  const partial = (await run(first)).snapshot!
  expect(partial.partial).toBe(true)
  expect(partial.threads.find((item) => item.id === '51')?.cached).toBe(true)
  expect(partial.threads.filter((item) => !item.cached)).toHaveLength(50)
  const count = get.mock.calls.length
  const saved = await run({ kind: 'bookmarks' })
  expect(get).toHaveBeenCalledTimes(count)
  expect(saved.snapshot?.threads.find((item) => item.id === '51')).toMatchObject({
    cached: true,
    saved: true,
    remindAt: until,
  })
  await run(manual)
  expect((await run({ ...done, id: '51' })).outcome).toBe('stale')
  get.mockRejectedValueOnce(new GitHubFailure(429))
  const failed = await run(first)
  expect(failed.outcome).toBe('limited')
  expect(failed.snapshot).toMatchObject({ partial: true, lastComplete: more.lastComplete })
})

it('keeps an unread reminder through later activity and absence, then clears only that thread on positive Done', async () => {
  const { run, enable, server, write } = await fixture()
  await enable()
  const until = Date.now() + 60000
  await run({ kind: 'snooze', ...key, until })
  await run({ ...done, action: 'save' })
  server.active[0].updated_at = '2026-02-03T12:30:00Z'
  const updated = (await run(first)).snapshot!
  expect(updated.threads[0]).toMatchObject({ unread: true, remindAt: until, saved: true })
  server.active = []
  server.done = [thread('7502')]
  const missing = (await run(first)).snapshot!
  expect(missing.threads[0]).toMatchObject({ done: false, remindAt: until })
  server.done = [thread()]
  expect((await run(first)).snapshot?.threads[0].remindAt).toBe(until)
  server.done[0].updated_at = '2026-02-03T12:30:00Z'
  const confirmed = (await run(first)).snapshot!.threads[0]
  expect(confirmed).toMatchObject({ done: true, saved: true })
  expect(confirmed.remindAt).toBeUndefined()
  expect(write).not.toHaveBeenCalled()
})

it('sends no second write after a timeout until a fresh observation resolves it', async () => {
  const { run, enable, server, write } = await fixture()
  await enable()
  await run(manual)
  write.mockRejectedValueOnce(new GitHubFailure(0, true))
  expect((await run(done)).outcome).toBe('unknown')
  expect((await run(done)).outcome).toBe('unknown')
  server.active = []
  expect((await run(first)).snapshot?.threads[0].unknown).toBe('done')
  server.active = [thread()]
  expect((await run(first)).snapshot?.threads[0].unknown).toBeUndefined()
  expect(write).toHaveBeenCalledTimes(1)
  write.mockRejectedValueOnce(new GitHubFailure(403, true))
  expect((await run(done)).outcome).toBe('denied')
  expect((await run(done)).outcome).toBe('ok')
  expect(write).toHaveBeenCalledTimes(3)
})

it('drops a page and queued action from a retired CLI lifetime even when the version did not change', async () => {
  const { run, enable, get, write, lifetime, session } = await fixture()
  await enable()
  await run(manual)
  get.mockImplementationOnce(async () => {
    lifetime.abort()
    return [thread()]
  })
  const [result, action] = await Promise.all([run(first), run(done)])
  expect(result).toEqual({ outcome: 'stale' })
  expect(action).toEqual({ outcome: 'stale' })
  session.lifetime = new AbortController().signal
  expect((await run(done)).outcome).toBe('stale')
  expect(write).not.toHaveBeenCalled()
})

it('stores only encrypted destinations and times, isolates sign-ins and honors each sign-out choice', async () => {
  const { run, enable, session, storage, vault } = await fixture()
  await enable()
  await run(manual)
  await run({ ...done, action: 'save' })
  await run({ kind: 'snooze', ...key, until: Date.now() + 3600000 })
  const signOut = (remove?: { bookmarks: boolean; reminders: boolean }) =>
    inboxSignOut(session.directory, storage, session.account, remove)
  const bytes = await readFile(join(session.directory, 'inbox-12.json'), 'utf8')
  expect(bytes).not.toContain('calendar')
  expect([...vault.values()].join()).not.toContain('Clock drift')
  expect(await signOut()).toEqual({ bookmarks: 1, reminders: 1 })
  await signOut({ bookmarks: false, reminders: true })
  expect(await signOut()).toEqual({ bookmarks: 1, reminders: 0 })
  session.lifetime = new AbortController().signal
  session.account.id = 21
  expect(await signOut()).toEqual({ bookmarks: 0, reminders: 0 })
  session.lifetime = new AbortController().signal
  session.account.id = 12
  expect((await run({ kind: 'status' })).snapshot?.threads).toEqual([])
  expect((await enable()).snapshot?.threads[0].saved).toBe(true)
  expect((await run(done)).outcome).toBe('denied')
  await signOut({ bookmarks: true, reminders: false })
  expect(await signOut()).toEqual({ bookmarks: 0, reminders: 0 })
})

it('restores an expired local bookmark only after access is verified and never treats it as an active thread', async () => {
  const { run, enable, session, server, write, get, storage } = await fixture()
  await enable()
  await run({ ...done, action: 'save' })
  expect((await run({ kind: 'unavailable', ...key })).snapshot).toMatchObject({
    threads: [],
    unavailable: true,
  })
  const resolve = { kind: 'bookmarks' } as const
  expect((await run(resolve)).snapshot).toMatchObject({ threads: [], unavailable: true })
  await inboxSignOut(session.directory, storage, session.account, {
    bookmarks: false,
    reminders: false,
  })
  session.lifetime = new AbortController().signal
  server.active = []
  await enable()
  expect((await run(resolve)).snapshot).toMatchObject({ threads: [], unavailable: false })
  const target = 'https://github.com/example/calendar/pull/58'
  get.mockResolvedValueOnce({
    html_url: target,
    number: 58,
    title: 'Recovered',
    updated_at: updatedAt,
  })
  expect((await run(resolve)).snapshot?.threads).toEqual([
    expect.objectContaining({ ...key, target, detached: true, saved: true }),
  ])
  expect(get).toHaveBeenLastCalledWith('/repos/example/calendar/pulls/58')
  await run(manual)
  expect((await run(done)).outcome).toBe('stale')
  expect((await run({ ...done, action: 'unsave' })).snapshot?.threads).toHaveLength(0)
  expect(write).not.toHaveBeenCalled()
})

it('keeps only the time and a local clear action after a verified visit fails', async () => {
  const { run, enable, session, server, storage, get, write } = await fixture()
  await enable()
  const until = Date.now() + 60_000
  await run({ ...done, action: 'save' })
  await run({ kind: 'snooze', ...key, until })
  await inboxSignOut(session.directory, storage, session.account, {
    bookmarks: false,
    reminders: false,
  })
  session.lifetime = new AbortController().signal
  server.active = []
  expect((await enable()).snapshot?.unavailableReminders).toEqual([])
  server.active = [thread()]
  await run(first)
  const missing = await run({ kind: 'unavailable', ...key })
  expect(missing.snapshot).toMatchObject({
    threads: [],
    unavailableBookmarks: [key.id],
    unavailableReminders: [{ id: key.id, remindAt: until }],
  })
  expect(JSON.stringify(missing.snapshot)).not.toContain('example/calendar')
  get.mockRejectedValueOnce(new GitHubFailure(503))
  await run({ kind: 'bookmarks', id: key.id })
  expect(get).toHaveBeenLastCalledWith('/repos/example/calendar/pulls/58')
  const clear = { kind: 'clearUnavailable', id: key.id, until } as const
  expect((await run({ ...clear, until: until - 1 })).outcome).toBe('stale')
  expect((await run(clear)).snapshot?.unavailableReminders).toEqual([])
  expect((await run(first)).snapshot?.threads[0]).toMatchObject({
    unread: true,
    done: false,
    saved: true,
  })
  expect(write).not.toHaveBeenCalled()
})

it('replaces a temporarily unavailable active bookmark title only with a verified title', async () => {
  const { run, enable, get } = await fixture()
  await enable()
  await run({ ...done, action: 'save' })
  await run({ kind: 'unavailable', ...key })
  get.mockRejectedValueOnce(new GitHubFailure(503))
  expect((await run({ kind: 'bookmarks', id: key.id })).snapshot).toMatchObject({
    threads: [],
    unavailableBookmarks: [key.id],
  })
  get.mockResolvedValueOnce({
    html_url: 'https://github.com/example/calendar/pull/58',
    number: 58,
    title: 'New title',
    updated_at: updatedAt,
  })
  expect((await run({ kind: 'bookmarks' })).snapshot?.threads[0]).toMatchObject({
    title: 'New title',
    unread: true,
    saved: true,
  })
})

it('keeps a confirmed Done when local reminder cleanup fails and retries only cleanup on refresh', async () => {
  const { run, enable, storage, write } = await fixture()
  await enable()
  await run(manual)
  await run({ kind: 'snooze', ...key, until: Date.now() + 3600000 })
  storage.encryptStringAsync.mockRejectedValueOnce(new Error())
  const result = await run(done)
  expect(result.outcome).toBe('ok')
  expect(result.snapshot).toMatchObject({ cleanupPending: true, threads: [{ done: true }] })
  expect((await run(first)).snapshot?.cleanupPending).toBe(false)
  expect(write).toHaveBeenCalledTimes(1)
})

it('uses the poll interval and conditional validator only for foreground automatic refreshes', async () => {
  const { run, session, enable, write } = await fixture()
  const poll = vi.fn<NonNullable<GitHubSession['poll']>>(async (path, etag) => {
    const done = path.includes('is_done=true')
    return etag
      ? { unchanged: true, interval: 100 }
      : { data: done ? [] : [thread()], interval: 100, etag: done ? 'archive' : 'inbox' }
  })
  session.poll = poll
  const first = await enable()
  const auto = { kind: 'refresh', automatic: true } as const
  await run(auto)
  expect(poll).toHaveBeenCalledTimes(2)
  const time = vi.spyOn(Date, 'now').mockReturnValue(first.snapshot!.nextPoll! + 1)
  onTestFinished(() => {
    time.mockRestore()
  })
  expect((await run(auto)).snapshot?.threads).toHaveLength(1)
  expect(poll.mock.calls.map(([, etag]) => etag)).toEqual([
    undefined,
    undefined,
    'inbox',
    'archive',
  ])
  expect(write).not.toHaveBeenCalled()
})

it('retains a longer active polling interval after GitHub denies the Done page', async () => {
  const { session, run } = await fixture()
  const start = Date.now()
  const time = vi.spyOn(Date, 'now').mockReturnValue(start)
  onTestFinished(() => {
    time.mockRestore()
  })
  await run(read)
  session.foreground = () => true
  session.poll = vi
    .fn()
    .mockResolvedValueOnce({ data: [thread()], interval: 180 })
    .mockRejectedValue(new GitHubFailure(403))
  expect((await run(poll)).snapshot?.nextPoll).toBe(start + 180000)
  time.mockReturnValue(start + 61000)
  await run(poll)
  expect(session.poll).toHaveBeenCalledTimes(2)
})

it('keeps the automatic request interval after a denied page clears its titles', async () => {
  const { run, session } = await fixture()
  await run(read)
  session.foreground = () => true
  session.poll = vi.fn().mockRejectedValue(new GitHubFailure(403))
  const blocked = await run({ kind: 'refresh', automatic: true })
  expect(blocked.outcome).toBe('denied')
  expect(blocked.snapshot?.nextPoll).toBeGreaterThan(Date.now())
  await run({ kind: 'refresh', automatic: true })
  expect(session.poll).toHaveBeenCalledTimes(1)
})

it('clears encrypted settings and exceptions for a replaced or session-only credential', async () => {
  for (const sessionOnly of [true, false]) {
    const { session, run, enable, storage, vault } = await fixture()
    await enable()
    await run({ ...key, kind: 'exception', enabled: true })
    const saved = async () =>
      JSON.parse(
        vault.get(
          Buffer.from(
            await readFile(join(session.directory, 'inbox-12.json'), 'utf8'),
            'base64',
          ).toString(),
        )!,
      )
    expect((await saved()).exceptions).toEqual([key.id])
    if (sessionOnly) session.account.sessionOnly = true
    if (!sessionOnly) session.account.version = crypto.randomUUID()
    await inboxSignOut(session.directory, storage, session.account, {
      bookmarks: false,
      reminders: false,
    })
    expect((await saved()).exceptions).toEqual([])
  }
})

it('does not start the second notification request after a foreground poll loses focus', async () => {
  const { session, run } = await fixture()
  let focused = true
  session.foreground = () => focused
  const page = vi.fn(async () => {
    focused = false
    return { data: [thread()] }
  })
  session.poll = page
  await run(read)
  await run({ kind: 'refresh', automatic: true })
  expect(page).toHaveBeenCalledTimes(1)
})

it('requires positive subscription state to resolve an unknown unsubscribe', async () => {
  const { run, get, write, enable, server } = await fixture()
  await enable()
  await run(manual)
  write.mockRejectedValueOnce(new GitHubFailure(0, true))
  const unsubscribe = { kind: 'unsubscribe', ...key, confirmed: true } as const
  expect((await run(unsubscribe)).outcome).toBe('unknown')
  server.active[0].updated_at = '2026-02-04T11:20:00Z'
  await run(first)
  expect((await run({ ...unsubscribe, updatedAt: server.active[0].updated_at })).outcome).toBe(
    'unknown',
  )
  const check = { ...done, action: 'check' } as const
  get.mockResolvedValueOnce(null)
  expect((await run(check)).outcome).toBe('unknown')
  get.mockResolvedValueOnce({ ignored: true, subscribed: false })
  expect((await run(check)).outcome).toBe('ok')
  expect((await run(unsubscribe)).outcome).toBe('stale')
  expect(write).toHaveBeenCalledTimes(1)
})

it('paginates earlier comments only for the selected activity and drops the page on lost access', async () => {
  const { run, enable, session, lifetime, write } = await fixture()
  const { activity } = (await enable()).snapshot!.threads[0]
  const request = { kind: 'history', ...key, activity } as const
  const response = {
    data: {
      viewer: { databaseId: 12 },
      repository: {
        issueOrPullRequest: {
          url: 'https://github.com/example/calendar/pull/58',
          comments: {
            nodes: [
              { id: 'IC_a', author: { login: 'sam' }, createdAt: updatedAt, bodyText: 'Earlier' },
            ],
            pageInfo: { hasPreviousPage: true, startCursor: 'untrusted-cursor' },
          },
        },
      },
    },
  }
  const read = vi.fn<GitHubSession['graphql']>().mockResolvedValue(response)
  session.graphql = read
  const initial = await run(request)
  expect(initial.history?.comments[0]).toMatchObject({ body: 'Earlier', author: 'sam' })
  const cursor = initial.history!.cursor
  expect(cursor).toBeTruthy()
  expect(cursor).not.toBe('untrusted-cursor')
  expect((await run({ ...request, cursor: crypto.randomUUID() })).outcome).toBe('stale')
  expect(read).toHaveBeenCalledTimes(1)
  read.mockResolvedValueOnce({
    data: {
      viewer: { databaseId: 12 },
      repository: {
        issueOrPullRequest: {
          ...response.data.repository.issueOrPullRequest,
          comments: { nodes: [], pageInfo: { hasPreviousPage: false, startCursor: null } },
        },
      },
    },
  })
  expect((await run({ ...request, cursor })).history?.cursor).toBeUndefined()
  expect(read.mock.calls[1][1].before).toBe('untrusted-cursor')
  expect((await run({ ...request, cursor })).outcome).toBe('stale')
  read.mockImplementationOnce(async () => {
    denyInbox(lifetime.signal, { repo: 'example/calendar', number: 58 })
    return response
  })
  expect((await run(request)).history).toBeUndefined()
  expect(write).not.toHaveBeenCalled()
})

it('checks the exact displayed comment and rejects a stale display event within the same second', async () => {
  const { run, enable, session, get, write, server } = await fixture()
  const old = (await enable()).snapshot!.threads[0].activity
  session.foreground = () => true
  session.poll = vi.fn()
  await run(automatic)
  const next = thread()
  next.subject.latest_comment_url = next.subject.latest_comment_url.replace('/90', '/91')
  get.mockResolvedValueOnce(next)
  expect((await run(display)).outcome).toBe('stale')
  server.active = [next]
  session.poll = undefined
  const fresh = (await run(first)).snapshot!.threads[0]
  expect(fresh.activity).not.toBe(old)
  expect((await run({ ...display, activity: old })).outcome).toBe('stale')
  session.poll = vi.fn()
  get.mockRejectedValueOnce(new GitHubFailure(403))
  expect((await run(display)).snapshot?.threads).toEqual([])
  expect(write).not.toHaveBeenCalled()
})

it('limits a confirmed batch to each requested activity and verb once while in the foreground', async () => {
  const { run, enable, server, session, write } = await fixture()
  server.active.push(thread('7502'), thread('7503'))
  const targets = (await enable())
    .snapshot!.threads.slice(0, 2)
    .map(({ activity, id, updatedAt }) => ({ activity, id, updatedAt }))
  let focused = true
  session.foreground = () => focused
  const batch = { kind: 'batch', action: 'read', targets, confirmed: true } as const
  expect((await run(batch)).outcome).toBe('denied')
  await run(manual)
  const { ticket } = await run({
    ...batch,
    targets: [...targets, { id: '7505', updatedAt, activity: crypto.randomUUID() }],
  })
  expect(ticket).toBeTruthy()
  const mark = { ...done, action: 'read', ticket } as const
  expect((await run({ ...done, ticket })).outcome).toBe('denied')
  expect((await run({ ...mark, id: '7503' })).outcome).toBe('denied')
  expect((await run(mark)).outcome).toBe('ok')
  expect((await run(mark)).outcome).toBe('denied')
  focused = false
  expect((await run({ ...mark, id: '7502' })).outcome).toBe('denied')
  expect(write).toHaveBeenCalledTimes(1)
})

it('requires a later positive check to restore a denied bookmark and ignores a denial during that check', async () => {
  const { run, enable, lifetime, get } = await fixture()
  await enable()
  await run({ ...done, action: 'save' })
  const deny = () => denyInbox(lifetime.signal, { repo: 'example/calendar', number: 58 })
  deny()
  const response = {
    html_url: 'https://github.com/example/calendar/pull/58',
    number: 58,
    title: 'Verified',
    updated_at: updatedAt,
  }
  get.mockImplementationOnce(async () => {
    deny()
    return response
  })
  expect((await run({ kind: 'bookmarks' })).snapshot?.threads).toEqual([])
  get.mockResolvedValueOnce(response)
  expect((await run({ kind: 'bookmarks' })).snapshot?.threads[0]).toMatchObject({
    saved: true,
    title: 'Verified',
  })
})

const recommended: RuleSettings = { ...defaults, enabled: true }
const preview = { kind: 'preview', id: 'cancelled' } as const
const poll = { kind: 'refresh', automatic: true } as const
async function ruleFixture() {
  const f = await fixture()
  const { run, session, server } = f
  const time = vi.spyOn(Date, 'now').mockReturnValue(Date.parse(updatedAt))
  onTestFinished(() => {
    time.mockRestore()
  })
  const ci = server.active[0]
  ci.reason = 'ci_activity'
  ci.subject = {
    type: 'CheckSuite',
    title: 'Preview',
    url: 'https://api.github.com/repos/example/calendar/actions/runs/482',
    latest_comment_url: '',
  }
  const build = {
    id: 482,
    url: ci.subject.url,
    workflow_id: 12,
    conclusion: 'cancelled',
    status: 'completed',
    updated_at: updatedAt,
  }
  const draft = vi.fn(async (): Promise<boolean | undefined> => false)
  const foreground = vi.fn(() => true)
  session.hasDraft = draft
  session.foreground = foreground
  session.poll = vi.fn(async (path) => ({
    data: path.includes('is_done=true') ? server.done : server.active,
  }))
  const inspect = vi.fn<GitHubSession['read']>(async (path) =>
    path.startsWith('/notifications/threads/') ? ci : build,
  )
  session.read = inspect
  await f.enable()
  await run({ kind: 'rules', settings: recommended })
  async function grant(remember = false, away = false) {
    const reply = await run(preview)
    expect(reply.preview?.id).toBe('cancelled')
    const approve = {
      kind: 'authorize',
      id: 'cancelled',
      preview: reply.preview!.token,
      remember,
      away,
      confirmed: true,
    } as const
    expect((await run(approve)).outcome).toBe('ok')
    return approve
  }
  function advance() {
    time.mockReturnValue(Date.now() + 120_000)
    ci.updated_at = new Date(Date.now() - 10_000).toISOString()
    build.updated_at = ci.updated_at
  }
  return { ...f, grant, inspect, draft, foreground, build, ci, advance, time }
}

it('requires an exact run and preview token independently of manual permission, then handles only later foreground activity', async () => {
  const { run, write, grant, advance, ci } = await ruleFixture()
  expect((await run(preview)).outcome).toBe('ok')
  expect((await run(done)).outcome).toBe('denied')
  const local = await run({ kind: 'inspect' })
  const item = local.snapshot!.threads[0]
  expect(classify(item, recommended, Date.now())).toMatchObject({
    winner: { id: 'cancelled', effect: 'fold' },
    blocked: undefined,
  })
  expect(item.unread).toBe(true)
  expect(write).not.toHaveBeenCalled()
  const approved = await grant()
  expect((await run(approved)).outcome).toBe('stale')
  advance()
  ci.updated_at = updatedAt
  await run(poll)
  expect(write).not.toHaveBeenCalled()
  advance()
  const result = await run(poll)
  expect(result.snapshot!.threads[0]).toMatchObject({
    done: true,
    ruleAction: { id: 'cancelled', outcome: 'ok' },
  })
  expect(write.mock.calls).toEqual([
    ['DELETE', '/notifications/threads/7501', undefined, expect.any(Function)],
  ])
  await run(poll)
  expect(write).toHaveBeenCalledTimes(1)
})

it('removes a thread when the final read denies access and sends no automatic write', async () => {
  const { run, grant, advance, inspect, write, build } = await ruleFixture()
  await grant()
  advance()
  inspect.mockImplementation(async (path) => {
    if (path.startsWith('/notifications/threads/')) throw new GitHubFailure(403)
    return build
  })
  expect((await run(poll)).snapshot?.threads).toEqual([])
  expect(write).not.toHaveBeenCalled()
})

it('stops a queued automatic write if the user pauses during CLI verification', async () => {
  const { run, grant, advance, write } = await ruleFixture()
  await grant()
  advance()
  let start!: () => void
  let finish!: () => void
  const entered = new Promise<void>((resolve) => {
    start = resolve
  })
  const verified = new Promise<void>((resolve) => {
    finish = resolve
  })
  let dispatched = false
  write.mockImplementationOnce(async (_method, _path, _body, permitted) => {
    start()
    await verified
    if (permitted?.() === false) throw new GitHubFailure(401)
    dispatched = true
    return null
  })
  const refresh = run(poll)
  await entered
  const pause = run({ kind: 'pause', paused: true })
  finish()
  expect((await refresh).snapshot?.threads[0].done).toBe(false)
  expect((await pause).snapshot?.paused).toBe(true)
  expect(dispatched).toBe(false)
})

it('hides a denied pull request without discarding notifications from other repositories', async () => {
  const { run, enable, server, lifetime } = await fixture()
  const other = thread('7502')
  other.repository.full_name = 'example/other'
  other.subject.url = other.subject.url.replace('calendar', 'other')
  other.subject.latest_comment_url = other.subject.latest_comment_url.replace('calendar', 'other')
  server.active.push(other)
  await enable()
  denyInbox(lifetime.signal, { repo: 'Example/Calendar', number: 58 })
  expect((await run(first)).snapshot?.threads.map((item) => item.id)).toEqual(['7502'])
  expect((await run(done)).outcome).toBe('stale')
})

it('rejects a forged or stale grant and revokes automatic permission only when read access or rules change', async () => {
  const { run, grant, advance, write } = await ruleFixture()
  await run(manual)
  const token = (await run(preview)).preview!.token
  expect(
    (await run({ kind: 'authorize', id: 'closed', confirmed: true, preview: token })).outcome,
  ).toBe('stale')
  await grant()
  await run({ ...manual, enabled: false })
  expect((await run(manual)).snapshot!.grants).toEqual(['cancelled'])
  await run({ ...read, enabled: false })
  expect((await run(read)).snapshot!.grants).toEqual([])
  await run(first)
  await grant()
  const fresh = await run({ kind: 'rules', settings: { ...recommended, protect: [] } })
  expect(fresh.snapshot?.grants).toEqual([])
  advance()
  await run(poll)
  expect(write).not.toHaveBeenCalled()
  expect(
    inboxInput.safeParse({
      version,
      request: { kind: 'rules', settings: { ...recommended, grants: ['cancelled'] } },
    }).success,
  ).toBe(false)
})

it('never sends automatic Done for ambiguous identity, a failure, a draft, a reminder, an exception or an unfocused window', async () => {
  const { run, grant, advance, write, build, draft, foreground, ci } = await ruleFixture()
  await grant()
  advance()
  build.id++
  await run(poll)
  advance()
  build.id--
  build.conclusion = 'failure'
  await run(poll)
  advance()
  build.conclusion = 'cancelled'
  draft.mockResolvedValue(undefined)
  await run(poll)
  advance()
  draft.mockResolvedValue(true)
  await run(poll)
  advance()
  draft.mockResolvedValueOnce(false).mockResolvedValueOnce(true)
  await run(poll)
  advance()
  draft.mockResolvedValue(false)
  foreground.mockReturnValue(false)
  const cached = (await run(poll)).snapshot!.threads[0]
  expect(cached.updatedAt).not.toEqual(ci.updated_at)
  foreground.mockReturnValue(true)
  expect(
    (
      await run({
        kind: 'snooze',
        id: ci.id,
        updatedAt: cached.updatedAt,
        until: Date.now() + 30_000,
      })
    ).outcome,
  ).toBe('ok')
  advance()
  await run(poll)
  await run({ ...done, action: 'clear', updatedAt: ci.updated_at })
  await run({ kind: 'exception', id: ci.id, updatedAt: ci.updated_at, enabled: true })
  advance()
  await run(poll)
  expect(write).not.toHaveBeenCalled()
})

it('a late human request or pause while checking a run cancels unsent work and resume never replays it', async () => {
  const { session, run, grant, advance, write, build, server, inspect } = await ruleFixture()
  await grant()
  advance()
  inspect
    .mockResolvedValueOnce(build)
    .mockResolvedValueOnce({ ...server.active[0], reason: 'mention' })
  await run(poll)
  expect(session.poll).toHaveBeenCalledTimes(4)
  expect(inspect).toHaveBeenLastCalledWith('/notifications/threads/7501')
  let start!: () => void, finish!: () => void
  const started = new Promise<void>((resolve) => {
    start = resolve
  })
  const resume = new Promise<void>((resolve) => {
    finish = resolve
  })
  inspect.mockImplementationOnce(async () => {
    start()
    await resume
    return build
  })
  advance()
  const checking = run(poll)
  await started
  const pause = run({ kind: 'pause', paused: true })
  finish()
  await Promise.all([checking, pause])
  advance()
  await run(poll)
  await run({ kind: 'pause', paused: false })
  await run(first)
  expect(write).not.toHaveBeenCalled()
})

it('leaves uncertain automatic writes visible, reconciles on refresh and never retries a matching old version', async () => {
  const { run, grant, advance, write } = await ruleFixture()
  await grant()
  write.mockRejectedValueOnce(new GitHubFailure(0, true))
  advance()
  const item = (await run(poll)).snapshot!.threads[0]
  expect(item).toMatchObject({ done: false, unknown: 'done', ruleAction: { outcome: 'unknown' } })
  expect(classify(item, recommended, Date.now()).blocked).toBe('uncertain')
  const refreshed = (await run(first)).snapshot!.threads[0]
  expect(refreshed.ruleAction?.outcome).toBe('failed')
  expect(classify(refreshed, recommended, Date.now()).blocked).toBe('uncertain')
  expect(write).toHaveBeenCalledTimes(1)
})

it('protects a pending GitHub review even when the local draft store is clear', async () => {
  const { session, server, enable, run, write } = await fixture()
  server.active[0].unread = false
  server.active[0].reason = 'subscribed'
  session.hasDraft = async () => false
  const total = { totalCount: 0 }
  session.graphql = vi.fn(async () => ({
    data: {
      viewer: { databaseId: session.account.id },
      repository: {
        pullRequest: {
          url: 'https://github.com/example/calendar/pull/58',
          closed: true,
          closedAt: updatedAt,
          updatedAt,
          author: { login: 'mira', __typename: 'User' },
          assignees: total,
          reviewRequests: total,
          reviews: { totalCount: 1 },
        },
      },
    },
  }))
  await enable()
  expect(session.graphql).not.toHaveBeenCalled()
  await run({ kind: 'rules', settings: recommended })
  const item = (await run({ kind: 'inspect' })).snapshot!.threads[0]
  expect(classify(item, recommended, Date.now())).toMatchObject({
    winner: { id: 'closed' },
    blocked: 'draft',
  })
  expect(write).not.toHaveBeenCalled()
})

it('requires the normal successful empty response and keeps a dispatched timeout uncertain', async () => {
  const { run, write, session, enable } = await fixture()
  await enable()
  await run(manual)
  write.mockResolvedValueOnce({ accepted: true })
  expect((await run(done)).outcome).toBe('unknown')
  await run(first)
  const request = new AbortController()
  session.signal = request.signal
  write.mockImplementationOnce(async () => {
    request.abort()
    throw new GitHubFailure(0, true)
  })
  expect(await run(done)).toEqual({ outcome: 'unknown' })
  session.signal = new AbortController().signal
  expect((await run(done)).outcome).toBe('unknown')
  expect(write).toHaveBeenCalledTimes(2)
})

it('resets write controls on CLI rotation and never reuses a lifetime across accounts', async () => {
  const { run, session, enable, write } = await fixture()
  session.account.method = 'cli'
  await enable()
  await run(manual)
  await run(automatic)
  session.lifetime = new AbortController().signal
  expect((await run(first)).snapshot?.permissions).toEqual({
    read: true,
    manual: false,
    automatic: false,
  })
  expect((await run(done)).outcome).toBe('denied')
  await run(manual)
  session.account = { ...session.account, id: 90 }
  expect(await run(done)).toEqual({ outcome: 'stale' })
  expect(write).not.toHaveBeenCalled()
})

it('clears only a due reminder on successful display independently of an optional read write', async () => {
  const { run, enable, write, session, get } = await fixture()
  const time = vi.spyOn(Date, 'now').mockReturnValue(Date.parse(updatedAt))
  onTestFinished(() => {
    time.mockRestore()
  })
  await enable()
  const later = { kind: 'snooze', ...key, until: Date.now() + 1_000 } as const
  await run(later)
  expect((await run(display)).snapshot?.threads[0].remindAt).toBe(later.until)
  time.mockReturnValue(later.until)
  session.poll = vi.fn()
  session.foreground = () => true
  get.mockClear()
  expect((await run(display)).snapshot?.threads[0].remindAt).toBeUndefined()
  expect(get).not.toHaveBeenCalled()
  session.poll = undefined
  expect(write).not.toHaveBeenCalled()
  await run({ ...later, until: Date.now() + 1_000 })
  time.mockReturnValue(Date.now() + 1_000)
  await run(automatic)
  write.mockRejectedValueOnce(new GitHubFailure(403, true))
  const state = (await run(display)).snapshot!.threads[0]
  expect(state.unread).toBe(true)
  expect(state.remindAt).toBeUndefined()
})

it('never borrows a built-in grant for a matching custom rule or an unsupported update category', async () => {
  const { run, grant, advance, write } = await ruleFixture()
  const custom = {
    id: version,
    category: 'cancelled',
    enabled: true,
    effect: 'fold',
    workflow: 12,
  } as const
  await run({ kind: 'rules', settings: { ...recommended, custom: [custom] } })
  await grant()
  expect((await run({ kind: 'preview', id: 'dependency' })).outcome).toBe('denied')
  advance()
  const result = await run(poll)
  expect(result.snapshot?.threads[0].done).toBe(false)
  expect(write).not.toHaveBeenCalled()
})

it('ignores a convincing title with no first-party run identity', async () => {
  const { run, grant, advance, write, ci, inspect } = await ruleFixture()
  await grant()
  ci.subject.title = 'Cancelled CI run 482'
  ci.subject.url = 'https://api.github.com/repos/unrelated/calendar/actions/runs/482'
  advance()
  const item = (await run(poll)).snapshot!.threads[0]
  expect(classify(item, recommended, Date.now()).winner).toBeUndefined()
  expect(write).not.toHaveBeenCalled()
  expect(inspect).not.toHaveBeenCalled()
})

it('restores only remembered rules and leaves the first foreground page for review by default', async () => {
  const { run, session, storage, advance, grant, write } = await ruleFixture()
  await grant(true)
  const closed = await run({ kind: 'preview', id: 'closed' })
  expect(
    (
      await run({
        kind: 'authorize',
        id: 'closed',
        confirmed: true,
        preview: closed.preview!.token,
      })
    ).snapshot?.grants,
  ).toEqual(['cancelled', 'closed'])
  await markInboxExit(session.directory, storage, session.account)
  session.lifetime = new AbortController().signal
  advance()
  const firstPage = (await run(poll)).snapshot!
  expect(firstPage.grants).toEqual(['cancelled'])
  expect(firstPage.handleAway).toEqual([])
  expect(firstPage.returnReview).toEqual([firstPage.threads[0].activity])
  expect(firstPage.threads[0]).toMatchObject({ unread: true, done: false })
  expect(firstPage.permissions).toEqual({ read: true, manual: false, automatic: false })
  expect((await run({ kind: 'dismissReturn' })).snapshot?.returnReview).toEqual([])
  expect(write).not.toHaveBeenCalled()
  advance()
  await run(poll)
  expect(write).toHaveBeenCalledExactlyOnceWith(
    'DELETE',
    '/notifications/threads/7501',
    undefined,
    expect.any(Function),
  )
})

it('checks later overnight matches when the first four runs failed', async () => {
  const { run, session, server, storage, grant, advance, write, inspect, ci, build } =
    await ruleFixture()
  await grant(true, true)
  await markInboxExit(session.directory, storage, session.account)
  session.lifetime = new AbortController().signal
  advance()
  server.active = Array.from({ length: 13 }, (_, index) => ({
    ...ci,
    id: String(7501 + index),
    subject: { ...ci.subject, url: ci.subject.url.replace('482', String(482 + index)) },
  }))
  inspect.mockImplementation(async (path) => {
    const id = Number(path.split('/').at(-1))
    if (path.startsWith('/notifications/threads/')) return server.active[id - 7501]
    return {
      ...build,
      id,
      url: 'https://api.github.com' + path,
      conclusion: id < 486 ? 'failure' : 'cancelled',
    }
  })
  const firstPage = (await run(poll)).snapshot!
  expect(write).toHaveBeenCalledTimes(4)
  expect(write.mock.calls[0][1]).toBe('/notifications/threads/7505')
  expect(firstPage.returnReview).toHaveLength(4)
  expect((await run({ kind: 'inspect' })).snapshot?.returnReview).toHaveLength(5)
  await run({ kind: 'dismissReturn' })
  expect((await run({ kind: 'inspect' })).snapshot?.returnReview).toEqual([])
  expect(write).toHaveBeenCalledTimes(4)
})

it('honors the separate return choice once, after both foreground pages succeed', async () => {
  const { run, session, server, storage, grant, advance, write } = await ruleFixture()
  await grant(true, true)
  await markInboxExit(session.directory, storage, session.account)
  session.lifetime = new AbortController().signal
  advance()
  const poller = vi.mocked(session.poll!)
  poller
    .mockResolvedValueOnce({ data: server.active })
    .mockRejectedValueOnce(new GitHubFailure(503))
  expect((await run(poll)).outcome).toBe('failed')
  expect(write).not.toHaveBeenCalled()
  write.mockRejectedValueOnce(new GitHubFailure(0, true))
  const next = await run(first)
  expect(next.snapshot?.threads[0].unknown).toBe('done')
  expect(write).toHaveBeenCalledTimes(1)
  session.lifetime = new AbortController().signal
  await run(poll)
  expect(write).toHaveBeenCalledTimes(1)
})

it.each(['paused', 'old', 'crash', 'future', 'bookmark', 'exception', 'reminder'])(
  'does not apply return access to %s activity',
  async (condition) => {
    const { run, session, storage, grant, advance, write, ci, build } = await ruleFixture()
    await grant(true, true)
    if (condition === 'paused') await run({ kind: 'pause', paused: true })
    if (condition === 'bookmark') await run({ ...key, kind: 'action', action: 'save' })
    if (condition === 'exception') await run({ ...key, kind: 'exception', enabled: true })
    if (condition === 'reminder') await run({ ...key, kind: 'snooze', until: Date.now() + 1000 })
    if (condition === 'old') advance()
    if (condition !== 'crash') await markInboxExit(session.directory, storage, session.account)
    if (condition !== 'old') advance()
    if (condition === 'future')
      ci.updated_at = build.updated_at = new Date(Date.now() + 1000).toISOString()
    session.lifetime = new AbortController().signal
    const next = (await run(poll)).snapshot!
    expect(next.paused).toBe(condition === 'paused')
    expect(next.threads[0].done).toBe(false)
    if (condition !== 'paused') expect(next.returnReview).toEqual([])
    expect(write).not.toHaveBeenCalled()
  },
)

it.each(['classic', 'cli'] as const)(
  'requires new previews for a %s credential change while preserving local choices',
  async (method) => {
    const { session, run, grant, write, advance } = await ruleFixture()
    session.account.method = method
    await grant(true, true)
    await run({ kind: 'pause', paused: true })
    await run({ ...key, kind: 'exception', enabled: true })
    await run(manual)
    const old = await run(preview)
    session.lifetime = new AbortController().signal
    if (method === 'classic') session.account.version = crypto.randomUUID()
    const state = (await run({ kind: 'status' })).snapshot!
    expect(state.permissions).toEqual({ read: method === 'cli', manual: false, automatic: false })
    expect(state.reviewGrants).toEqual([{ id: 'cancelled', remember: true, away: true }])
    if (method === 'classic') await run(read)
    const loaded = (await run(first)).snapshot!
    expect(loaded.threads[0].exception).toBe(true)
    expect(loaded.settings).toEqual(recommended)
    expect(loaded.paused).toBe(true)
    expect(loaded.grants).toEqual([])
    expect(
      (
        await run({
          kind: 'authorize',
          id: 'cancelled',
          confirmed: true,
          preview: old.preview!.token,
        })
      ).outcome,
    ).toBe('stale')
    expect((await run({ kind: 'status' })).snapshot?.reviewGrants).toEqual(state.reviewGrants)
    advance()
    await run(poll)
    expect(write).not.toHaveBeenCalled()
    await grant()
    expect((await run({ kind: 'status' })).snapshot).toMatchObject({
      grants: ['cancelled'],
      remembered: [],
      handleAway: [],
      reviewGrants: [],
    })
  },
)

it('rejects return access without persistence or a remembered grant', async () => {
  const { run, session } = await ruleFixture()
  const allow = async (remember: boolean) =>
    run({
      kind: 'authorize',
      id: 'cancelled',
      preview: (await run(preview)).preview!.token,
      confirmed: true,
      remember,
      away: true,
    })
  expect((await allow(false)).outcome).toBe('denied')
  session.account.sessionOnly = true
  expect((await allow(true)).outcome).toBe('denied')
})

it.each([0, 301_000])(
  'rechecks return selections after a delay of %i ms without marking a newer reply Done',
  async (delay) => {
    const { advance, grant, run, session, storage, write, ci, time } = await ruleFixture()
    await grant(true)
    await run(manual)
    await markInboxExit(session.directory, storage, session.account)
    session.lifetime = new AbortController().signal
    advance()
    const review = (await run(poll)).snapshot!
    expect(review.returnReview).toHaveLength(1)
    const before = ci.updated_at
    advance()
    time.mockReturnValue(Date.now() + delay)
    const result = await run({ ...done, updatedAt: before })
    expect(result.outcome).toBe('stale')
    expect(result.snapshot?.threads[0]).toMatchObject({ updatedAt: ci.updated_at, unread: true })
    expect(result.snapshot?.returnReview).toEqual([])
    expect(write).not.toHaveBeenCalled()
  },
)

it('keeps session choices off disk but can explain them after rotation', async () => {
  const { grant, session, run, vault } = await ruleFixture()
  session.account.method = 'cli'
  await grant()
  const data = JSON.parse([...vault.values()].at(-1)!)
  expect(data.automation.grants).toEqual([])
  session.lifetime = new AbortController().signal
  expect((await run({ kind: 'status' })).snapshot?.reviewGrants).toEqual([
    { id: 'cancelled', remember: false, away: false },
  ])
})

it('does not promote an older page after the first Done request failed and the first active page is unchanged', async () => {
  const { run, grant, advance, session, ci, storage, time, write } = await ruleFixture()
  await grant(true, true)
  await markInboxExit(session.directory, storage, session.account)
  session.lifetime = new AbortController().signal
  advance()
  const other = Array.from({ length: 50 }, (_, i) => ({
    ...thread(String(i + 1)),
    subject: {
      ...ci.subject,
      type: 'Issue',
      url: 'https://api.github.com/repos/example/calendar/issues/' + (i + 1),
    },
    updated_at: ci.updated_at,
  }))
  let failed = false
  session.poll = vi.fn(async (path, etag) => {
    if (path.includes('is_done=true')) {
      if (!failed) {
        failed = true
        throw new GitHubFailure(503)
      }
      return { data: [] }
    }
    return etag ? { unchanged: true } : { data: other, etag: 'first' }
  })
  const inspect = session.read
  session.read = async (path) => (path.includes('page=2') ? [ci] : inspect(path))
  expect((await run(poll)).outcome).toBe('failed')
  const loaded = await run({ kind: 'more', done: false })
  expect(loaded.snapshot?.threads).toHaveLength(51)
  time.mockReturnValue(Date.now() + 120000)
  await run(poll)
  expect(write).not.toHaveBeenCalled()
})

it('handles only the selected rule during the same absence', async () => {
  const { run, grant, advance, session, storage, server, ci, write, inspect, build } =
    await ruleFixture()
  await run({ kind: 'rules', settings: { ...recommended, preset: 'maintainer' } })
  await grant(true, true)
  const success = await run({ kind: 'preview', id: 'success' })
  await run({
    kind: 'authorize',
    id: 'success',
    confirmed: true,
    preview: success.preview!.token,
    remember: true,
  })
  await markInboxExit(session.directory, storage, session.account)
  session.lifetime = new AbortController().signal
  advance()
  const other = {
    ...ci,
    id: '7502',
    subject: { ...ci.subject, url: ci.subject.url.replace('482', '483') },
  }
  server.active.push(other)
  inspect.mockImplementation(async (path) =>
    path.startsWith('/notifications/threads/')
      ? path.endsWith('7502')
        ? other
        : ci
      : path.endsWith('483')
        ? { ...build, id: 483, conclusion: 'success', url: other.subject.url }
        : build,
  )
  const result = (await run(poll)).snapshot!
  expect(result.returnReview).toEqual([result.threads.find((row) => row.id === other.id)?.activity])
  expect(write).toHaveBeenCalledExactlyOnceWith(
    'DELETE',
    '/notifications/threads/7501',
    undefined,
    expect.any(Function),
  )
})

it('retries a failed revocation instead of stamping a return window for the old grant', async () => {
  const { grant, run, session, storage, advance, write } = await ruleFixture()
  await grant(true, true)
  storage.isAsyncEncryptionAvailable.mockResolvedValue(false)
  expect((await run({ kind: 'revoke', id: 'cancelled' })).outcome).toBe('storage')
  expect(await markInboxExit(session.directory, storage, session.account)).toBe(false)
  storage.isAsyncEncryptionAvailable.mockResolvedValue(true)
  expect(await markInboxExit(session.directory, storage, session.account)).toBe(true)
  session.lifetime = new AbortController().signal
  advance()
  expect((await run(poll)).snapshot?.grants).toEqual([])
  expect(write).not.toHaveBeenCalled()
})
