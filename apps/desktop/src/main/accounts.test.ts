import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished, vi } from 'vitest'
import { createGitHubSync, verifyCliAccount } from '@kiroku/github-sync'
import writeFileAtomic from 'write-file-atomic'
import { Accounts } from './accounts'

vi.mock('write-file-atomic', { spy: true })

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((done) => {
    resolve = done
  })
  return { promise, resolve }
}

async function setup() {
  const dir = await mkdtemp(join(tmpdir(), 'kiroku-accounts-'))
  onTestFinished(() => rm(dir, { recursive: true, force: true }))
  const verify = vi.fn<typeof verifyCliAccount>(async (login: string) => ({
    id: login === 'work' ? 1 : 2,
    login,
    scopes: 'repo',
    isPaused: () => false,
    recheck: async () => {},
    provider: createGitHubSync({ token: 'sentinel' }).forge,
  }))
  const accounts = new Accounts(dir, verify)
  const file = join(dir, 'github-accounts.json')
  return { dir, verify, accounts, file }
}

async function connect(accounts: Accounts, login: string) {
  const result = await accounts.run({ action: 'verify-cli', login })
  if (result.kind !== 'preview') throw new Error(result.kind)
  expect(JSON.stringify(result)).not.toContain('sentinel')
  expect(await accounts.run({ action: 'confirm', preview: result.next.version })).toMatchObject({
    kind: 'accounts',
  })
  return result.next
}

it('pins the confirmed identity across restart and pauses a reassigned login', async () => {
  const { accounts, verify, dir, file } = await setup()
  const work = await connect(accounts, 'work')
  expect(await readFile(file, 'utf8')).not.toContain('sentinel')
  const restart = new Accounts(dir, verify)
  expect(await restart.run({ action: 'list' })).toEqual({
    kind: 'accounts',
    accounts: [work],
  })
  expect(verify).toHaveBeenCalledTimes(1)
  verify.mockRejectedValueOnce(new Error('offline'))
  expect(await restart.run({ action: 'recheck', version: work.version })).toEqual({
    kind: 'unavailable',
  })
  expect(await restart.run({ action: 'list' })).toMatchObject({
    accounts: [{ ...work, status: 'unreachable' }],
  })
  const original = verify.getMockImplementation()!
  const preview = await restart.run({ action: 'verify-cli', login: 'work' })
  if (preview.kind !== 'preview') throw new Error(preview.kind)
  const check = () => restart.run({ action: 'recheck', version: work.version })
  verify.mockImplementationOnce(async (login) => ({ ...(await original(login)), id: 3 }))
  await Promise.all([check(), check()])
  expect(await restart.run({ action: 'confirm', preview: preview.next.version })).toEqual({
    kind: 'stale',
  })
  expect(verify).toHaveBeenCalledTimes(4)
  expect(verify).toHaveBeenLastCalledWith(
    'work',
    true,
    expect.any(AbortSignal),
    expect.any(Function),
  )
  expect(await new Accounts(dir, verify).run({ action: 'list' })).toMatchObject({
    accounts: [{ id: 1, state: 'paused' }],
  })
})

it('rejects a superseded preview and requires sign-out to change users', async () => {
  const { accounts, dir, verify } = await setup()
  const first = await accounts.run({ action: 'verify-cli', login: 'work' })
  if (first.kind !== 'preview') throw new Error(first.kind)
  const personal = await connect(accounts, 'personal')
  expect(await accounts.run({ action: 'confirm', preview: first.next.version })).toEqual({
    kind: 'stale',
  })
  expect(await accounts.run({ action: 'verify-cli', login: 'work' })).toEqual({
    kind: 'wrong-account',
  })
  const restored = new Accounts(dir, verify)
  expect(await restored.run({ action: 'list' })).toEqual({ kind: 'accounts', accounts: [personal] })
  expect(
    await restored.run({ action: 'remove', version: personal.version, confirmed: true }),
  ).toEqual({ kind: 'accounts', accounts: [] })
  const work = await connect(restored, 'work')
  expect(await new Accounts(dir, verify).run({ action: 'list' })).toEqual({
    kind: 'accounts',
    accounts: [work],
  })
})

it('preserves an ambiguous store without choosing or exposing a login', async () => {
  const { accounts, dir, verify, file } = await setup()
  const work = await connect(accounts, 'work')
  const other = await setup()
  await connect(other.accounts, 'personal')
  const data = JSON.stringify([
    ...JSON.parse(await readFile(file, 'utf8')),
    ...JSON.parse(await readFile(other.file, 'utf8')),
  ])
  await writeFile(file, data)
  const restored = new Accounts(dir, verify)
  verify.mockClear()
  expect(await restored.run({ action: 'list' })).toEqual({ kind: 'save-failed' })
  expect(await restored.run({ action: 'recheck', version: work.version })).toEqual({
    kind: 'save-failed',
  })
  expect(await restored.run({ action: 'verify-cli', login: 'work' })).toEqual({
    kind: 'save-failed',
  })
  expect(verify).not.toHaveBeenCalled()
  expect(await readFile(file, 'utf8')).toBe(data)
})

it('ignores cancelled verification, a different replacement and a late rejection', async () => {
  const { accounts, verify } = await setup()
  const old = await connect(accounts, 'work')
  expect(
    await accounts.run({ action: 'verify-cli', login: 'personal', replacing: old.version }),
  ).toEqual({ kind: 'wrong-account' })
  const gate = deferred<void>()
  const original = verify.getMockImplementation()!
  verify.mockImplementationOnce(async (login) => {
    await gate.promise
    return original(login)
  })
  const pending = accounts.run({ action: 'verify-cli', login: 'personal' })
  await vi.waitFor(() => expect(verify).toHaveBeenCalledTimes(3))
  await accounts.run({ action: 'cancel' })
  gate.resolve()
  expect(await pending).toEqual({ kind: 'stale' })
  const response = deferred<Response>()
  const fetch = vi.spyOn(globalThis, 'fetch').mockReturnValue(response.promise)
  onTestFinished(() => {
    fetch.mockRestore()
  })
  const status = accounts.readStatus(old.version, 'https://github.com/example/project/issues/1')
  await vi.waitFor(() => expect(fetch).toHaveBeenCalled())
  const current = await connect(accounts, 'work')
  response.resolve(new Response(null, { status: 401 }))
  expect(await status).toBeUndefined()
  expect(await accounts.run({ action: 'list' })).toEqual({ kind: 'accounts', accounts: [current] })
})

it('rejects a delayed response without pausing the CLI credential that recovered', async () => {
  const { dir } = await setup()
  const accounts = new Accounts(dir)
  const install = (token: string) =>
    writeFile(join(dir, 'gh'), '#!/bin/sh\necho ' + token, { mode: 0o700 })
  await install('first')
  vi.stubEnv('PATH', dir)
  const delayed = deferred<Response>()
  let reads = 0
  const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => {
    if (String(url).endsWith('/user'))
      return Response.json({ id: 1, login: 'work' }, { headers: { 'x-oauth-scopes': 'repo' } })
    reads++
    if (reads === 1) return delayed.promise
    if (reads === 2) return new Response(null, { status: 401 })
    return Response.json({
      data: {
        t0: {
          target: {
            __typename: 'Issue',
            number: 1,
            title: 'Example',
            closedAt: null,
            state: 'OPEN',
            updatedAt: '2026-01-01T00:00:00Z',
            url: target,
          },
        },
      },
    })
  })
  onTestFinished(() => {
    fetch.mockRestore()
    vi.unstubAllEnvs()
  })
  const target = 'https://github.com/example/project/issues/1'
  const work = await connect(accounts, 'work')
  accounts.onPaused = vi.fn()
  const first = accounts.readStatus(work.version, target)
  await vi.waitFor(() => expect(reads).toBe(1))
  await install('second')
  expect(await accounts.readStatus(work.version, target)).toMatchObject({ ok: true })
  delayed.resolve(Response.json({}))
  expect(await first).toMatchObject({ ok: false, error: { code: 'unauthorized' } })
  expect(accounts.onPaused).not.toHaveBeenCalled()
  expect(await accounts.run({ action: 'list' })).toEqual({ kind: 'accounts', accounts: [work] })
})

it('persists a pause only when verification fails during 401 recovery', async () => {
  const { dir } = await setup()
  const install = (work: string) =>
    writeFile(
      join(dir, 'gh'),
      `#!/bin/sh
case "$6" in
  work) echo ${work} ;;
  personal) echo personal ;;
  *) exit 1 ;;
esac
`,
      { mode: 0o700 },
    )
  await install('first')
  vi.stubEnv('PATH', dir)
  let denyProbe = false
  const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => {
    const auth = new Headers(init?.headers).get('authorization')
    const personal = auth?.endsWith(' personal')
    if (!String(url).endsWith('/user')) return new Response(null, { status: 401 })
    if (denyProbe && !personal) return new Response(null, { status: 403 })
    return Response.json(personal ? { id: 2, login: 'personal' } : { id: 1, login: 'work' }, {
      headers: { 'x-oauth-scopes': 'repo' },
    })
  })
  onTestFinished(() => {
    fetch.mockRestore()
    vi.unstubAllEnvs()
  })
  const accounts = new Accounts(dir)
  const work = await connect(accounts, 'work')
  accounts.onPaused = vi.fn()
  denyProbe = true
  const check = { action: 'recheck', version: work.version } as const
  expect(await accounts.run(check)).toEqual({ kind: 'unavailable' })
  denyProbe = false
  expect(await accounts.run({ action: 'list' })).toMatchObject({
    accounts: [{ ...work, status: 'permission' }],
  })
  expect(await accounts.run(check)).toEqual({
    kind: 'accounts',
    accounts: [{ ...work, verifiedAt: expect.any(Number) }],
  })
  expect(accounts.onPaused).not.toHaveBeenCalled()
  await install('second')
  denyProbe = true
  const target = 'https://github.com/example/project/issues/1'
  expect(await accounts.readStatus(work.version, target)).toMatchObject({
    ok: false,
    error: { code: 'forbidden' },
  })
  expect(accounts.onPaused).toHaveBeenCalledExactlyOnceWith(work.version)
  const restart = new Accounts(dir)
  expect(await restart.run({ action: 'list' })).toMatchObject({
    accounts: [{ id: 1, state: 'paused' }],
  })
  denyProbe = false
  fetch.mockClear()
  expect(await restart.readStatus(work.version, target)).toBeUndefined()
  expect(fetch).not.toHaveBeenCalled()
})

it('stops checking a missing named login until reconnection', async () => {
  const { accounts, dir } = await setup()
  const work = await connect(accounts, 'work')
  vi.stubEnv('PATH', dir)
  onTestFinished(() => {
    vi.unstubAllEnvs()
  })
  const restart = new Accounts(dir)
  expect(await restart.run({ action: 'recheck', version: work.version })).toMatchObject({
    accounts: [
      { id: 1, login: 'work', state: 'paused', status: 'cli-missing', verifiedAt: work.verifiedAt },
    ],
  })
  expect(await new Accounts(dir).run({ action: 'list' })).toMatchObject({
    accounts: [{ state: 'paused', status: 'cli-missing' }],
  })
})

it('respects short rate limits even after restart and clears the deadline on recovery', async () => {
  const { dir } = await setup()
  await writeFile(join(dir, 'gh'), '#!/bin/sh\necho fictional', { mode: 0o700 })
  vi.stubEnv('PATH', dir)
  const api = vi
    .spyOn(globalThis, 'fetch')
    .mockImplementation(async () =>
      Response.json({ id: 1, login: 'work' }, { headers: { 'x-oauth-scopes': 'repo' } }),
    )
  const clock = vi.spyOn(Date, 'now').mockReturnValue(2000000000000)
  onTestFinished(() => {
    clock.mockRestore()
    api.mockRestore()
    vi.unstubAllEnvs()
  })
  const accounts = new Accounts(dir)
  const work = await connect(accounts, 'work')
  const check = { action: 'recheck', version: work.version } as const
  api.mockResolvedValueOnce(new Response(null, { status: 429, headers: { 'retry-after': '2' } }))
  expect(await accounts.run(check)).toEqual({ kind: 'unavailable' })
  expect(await accounts.readWork(work.version, { kind: 'overview' })).toEqual({
    kind: 'error',
    reason: 'limited',
  })
  expect(api).toHaveBeenCalledTimes(2)
  const restart = new Accounts(dir)
  expect(await restart.run({ action: 'list' })).toMatchObject({
    accounts: [{ ...work, status: 'rate-limited', retryAt: Date.now() + 2000 }],
  })
  expect(await restart.run(check)).toEqual({ kind: 'unavailable' })
  expect(await restart.readWork(work.version, { kind: 'overview' })).toEqual({
    kind: 'error',
    reason: 'limited',
  })
  const preview = { action: 'verify-cli', login: 'work', replacing: work.version } as const
  expect(await restart.run(preview)).toEqual({ kind: 'rate-limited', retryAt: Date.now() + 2000 })
  expect(
    await restart.run({
      action: 'verify-token',
      token: 'ghp_example',
      remember: false,
      replacing: work.version,
    }),
  ).toMatchObject({ kind: 'rate-limited' })
  expect(api).toHaveBeenCalledTimes(2)
  clock.mockReturnValue(Date.now() + 2000)
  expect(await restart.run(preview)).toMatchObject({ kind: 'preview' })
  api.mockResolvedValueOnce(new Response(null, { status: 503 }))
  expect(await restart.run(check)).toEqual({ kind: 'unavailable' })
  expect(await restart.run({ action: 'list' })).toEqual({
    kind: 'accounts',
    accounts: [{ ...work, status: 'unavailable' }],
  })
  expect(await restart.run(check)).toEqual({
    kind: 'accounts',
    accounts: [{ ...work, verifiedAt: Date.now() }],
  })
  api.mockResolvedValueOnce(new Response(null, { status: 429, headers: { 'retry-after': '2' } }))
  const limited = { kind: 'rate-limited', retryAt: Date.now() + 2000 }
  expect(await restart.run(preview)).toEqual(limited)
  const calls = api.mock.calls.length
  const reopened = new Accounts(dir)
  expect(await reopened.run(preview)).toEqual(limited)
  expect(await reopened.run(check)).toEqual({ kind: 'unavailable' })
  expect(api).toHaveBeenCalledTimes(calls)
})

for (const outcome of ['remove', 'replace', 'rate-limit'] as const) {
  it('honors the bound login during a delayed CLI 401: ' + outcome, async () => {
    const { dir } = await setup()
    const install = (token: string) =>
      writeFile(join(dir, 'gh'), '#!/bin/sh\necho ' + token, { mode: 0o700 })
    await install('first')
    vi.stubEnv('PATH', dir)
    const success = () =>
      Response.json({ id: 1, login: 'work' }, { headers: { 'x-oauth-scopes': 'repo' } })
    const api = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => success())
    onTestFinished(() => {
      api.mockRestore()
      vi.unstubAllEnvs()
    })
    const accounts = new Accounts(dir)
    const work = await connect(accounts, 'work')
    const started = deferred<void>()
    const response = deferred<Response>()
    api.mockImplementationOnce(async () => {
      started.resolve()
      return response.promise
    })
    const check = accounts.run({ action: 'recheck', version: work.version })
    await started.promise
    await install('second')
    if (outcome === 'remove')
      expect(
        await accounts.run({ action: 'remove', version: work.version, confirmed: true }),
      ).toEqual({ kind: 'accounts', accounts: [] })
    if (outcome === 'replace') await connect(accounts, 'work')
    const before = api.mock.calls.length
    const earliest = Date.now() + 30_000
    api.mockResolvedValueOnce(new Response(null, { status: 429, headers: { 'retry-after': '30' } }))
    response.resolve(new Response(null, { status: 401 }))
    const result = await check
    if (outcome !== 'rate-limit') {
      expect(result).toEqual({ kind: 'stale' })
      expect(api).toHaveBeenCalledTimes(before)
      return
    }
    if (result.kind !== 'accounts') throw new Error(result.kind)
    const paused = result.accounts[0]
    expect(paused.state).toBe('paused')
    expect(paused.retryAt).toBeGreaterThanOrEqual(earliest)
    for (const client of [accounts, new Accounts(dir)])
      expect(
        await client.run({ action: 'verify-cli', login: 'work', replacing: paused.version }),
      ).toEqual({ kind: 'rate-limited', retryAt: paused.retryAt })
    expect(api).toHaveBeenCalledTimes(before + 1)
  })
}

it('keeps the verification budget across windows but starts fresh in another process', async () => {
  const { accounts, dir, verify } = await setup()
  const work = await connect(accounts, 'work')
  const restore = { action: 'list', restore: true } as const
  expect(await accounts.run(restore)).toMatchObject({ plan: { retry: 0, exhausted: false } })
  expect(await new Accounts(dir, verify).run(restore)).not.toHaveProperty('plan')
  const clock = vi.spyOn(Date, 'now').mockReturnValue(2000000000000)
  onTestFinished(() => {
    clock.mockRestore()
  })
  const reopened = new Accounts(dir, verify)
  verify.mockRejectedValue(new Error('unreachable'))
  for (const [retry, delay] of [30000, 120000, 300000, 3600000].entries()) {
    await reopened.run({ action: 'recheck', version: work.version })
    const due = Date.now() + delay
    clock.mockReturnValue(Date.now() + 5000)
    expect(await reopened.run(restore)).toMatchObject({
      plan: { due, retry: retry === 3 ? 0 : retry + 1, exhausted: retry === 3 },
    })
    clock.mockReturnValue(due)
  }
})

it('updates a renamed PAT profile only for the same numeric account', async () => {
  const { accounts } = await setup()
  const api = vi.fn<typeof fetch>()
  vi.stubGlobal('fetch', api)
  onTestFinished(() => {
    vi.unstubAllGlobals()
  })
  api.mockResolvedValueOnce(Response.json({ id: 7, login: 'example', name: 'Example Reader' }))
  const preview = await accounts.run({
    action: 'verify-token',
    token: 'github_pat_example',
    remember: false,
  })
  if (preview.kind !== 'preview') throw new Error(preview.kind)
  expect(await accounts.run({ action: 'list' })).toMatchObject({ accounts: [] })
  const version = preview.next.version
  await accounts.run({ action: 'confirm', preview: version })
  api.mockResolvedValueOnce(
    Response.json({
      id: 7,
      login: 'renamed',
      name: 'New Name',
      avatar_url: 'https://avatars.githubusercontent.com/u/7?v=4',
    }),
  )
  const check = { action: 'recheck' as const, version }
  expect(await accounts.run(check)).toMatchObject({
    accounts: [
      {
        login: 'renamed',
        name: 'New Name',
        avatarUrl: 'https://avatars.githubusercontent.com/u/7?v=4',
      },
    ],
  })
  api.mockResolvedValueOnce(Response.json({ id: 8, login: 'other', name: 'Other' }))
  expect(await accounts.run(check)).toMatchObject({
    accounts: [{ state: 'paused', login: 'renamed', name: 'New Name' }],
  })
})

it('shares an in-flight lookup across collections with the same verified account', async () => {
  const { accounts } = await setup()
  const work = await connect(accounts, 'work')
  const pending = deferred<void>()
  const target = 'https://github.com/example/calendar/issues/1'
  const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
    await pending.promise
    return Response.json({
      data: {
        rateLimit: {
          remaining: 15,
          cost: 1,
          resetAt: new Date(Date.now() + 3600000).toISOString(),
        },
        t0: {
          visibility: 'PUBLIC',
          target: {
            __typename: 'Issue',
            number: 1,
            title: 'Dates',
            closedAt: null,
            state: 'OPEN',
            updatedAt: '2026-01-01T00:00:00Z',
            url: target,
          },
        },
      },
    })
  })
  onTestFinished(() => {
    fetch.mockRestore()
  })
  const first = accounts.readBatch(work.version, [target])
  await vi.waitFor(() => expect(fetch).toHaveBeenCalledOnce())
  const second = accounts.readBatch(work.version, [target])
  const controller = new AbortController()
  const cancelled = accounts.readBatch(work.version, [target], true, controller.signal)
  await accounts.drain()
  controller.abort()
  pending.resolve()
  expect(await cancelled).toBeUndefined()
  for (const result of await Promise.all([first, second]))
    expect(result).toMatchObject([{ ok: true, data: { url: target } }])
  expect(fetch).toHaveBeenCalledOnce()
  expect(accounts.backgroundAt(work.version, 1) - Date.now()).toBeGreaterThan(600000)
  expect(accounts.backgroundAt(work.version, 251) - Date.now()).toBeGreaterThan(3500000)
  await accounts.readBatch(work.version, [target])
  expect(fetch).toHaveBeenCalledTimes(2)
})

it('accepts only matching GitHub destination identities under the active binding', async () => {
  const { accounts } = await setup()
  const work = await connect(accounts, 'work')
  const repo = { id: 42, visibility: 'private', private: true, full_name: 'Example/Calendar' }
  const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => Response.json(repo))
  onTestFinished(() => {
    fetch.mockRestore()
  })
  expect(await accounts.destination(work.version, 'example/calendar')).toEqual({
    id: 42,
    visibility: 'private',
  })
  expect(await accounts.destination(work.version, 'example/other')).toBeUndefined()
  expect(await accounts.destination('stale', 'example/calendar')).toBeUndefined()
  expect(await accounts.destination(work.version, 'example/..')).toBeUndefined()
  expect(fetch).toHaveBeenCalledTimes(2)
})

it('defers other destinations on a REST limit without borrowing GraphQL allowance', async () => {
  const { accounts } = await setup()
  const clock = vi.spyOn(Date, 'now').mockReturnValue(2_000_000_000_000)
  const api = vi.spyOn(globalThis, 'fetch')
  onTestFinished(() => {
    api.mockRestore()
    clock.mockRestore()
  })
  api.mockResolvedValueOnce(Response.json({ id: 7, login: 'work' }))
  const preview = await accounts.run({
    action: 'verify-token',
    token: 'ghp_fixture',
    remember: false,
  })
  if (preview.kind !== 'preview') throw new Error(preview.kind)
  const { version } = preview.next
  await accounts.run({ action: 'confirm', preview: version })
  const repo = { id: 42, visibility: 'private', private: true, full_name: 'example/other' }
  api
    .mockResolvedValueOnce(
      new Response(null, {
        status: 429,
        headers: {
          'retry-after': '1',
          'x-ratelimit-remaining': '0',
          'x-ratelimit-reset': String(Date.now() / 1000 + 5),
        },
      }),
    )
    .mockImplementation(async () => Response.json(repo))
  expect(await accounts.destination(version, 'example/calendar')).toBeUndefined()
  expect(await accounts.destination(version, 'example/other')).toBeUndefined()
  clock.mockReturnValue(Date.now() + 4999)
  expect(await accounts.destination(version, 'example/other')).toBeUndefined()
  expect(api).toHaveBeenCalledTimes(2)
  expect(accounts.backgroundAt(version, 1)).toBe(0)
  clock.mockReturnValue(Date.now() + 1)
  expect(await accounts.destination(version, 'example/other')).toEqual({
    id: 42,
    visibility: 'private',
  })
  expect(api).toHaveBeenCalledTimes(3)
  api.mockResolvedValueOnce(new Response(null, { status: 429, headers: { 'retry-after': '90' } }))
  expect(await accounts.run({ action: 'recheck', version })).toEqual({ kind: 'unavailable' })
  // A verified PAT does not need another /user read to send the GraphQL query.
  api.mockResolvedValueOnce(
    Response.json({
      data: {
        viewer: { databaseId: 7 },
        assigned: { nodes: [], issueCount: 0, pageInfo: { hasNextPage: false } },
      },
    }),
  )
  expect(await accounts.readWork(version, { kind: 'overview' })).toMatchObject({ kind: 'overview' })
  expect(String(api.mock.calls.at(-1)?.[0])).toBe('https://api.github.com/graphql')
})

it('withdraws an in-flight work page when its account is removed and reconnected', async () => {
  const { accounts } = await setup()
  const original = await connect(accounts, 'work')
  const ended = vi.fn()
  const unsubscribe = accounts.onSessionEnded(ended)
  const pending = deferred<void>()
  const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
    await pending.promise
    const empty = { nodes: [], issueCount: 0, pageInfo: { hasNextPage: false } }
    return Response.json({
      data: { viewer: { databaseId: 1 }, authored: empty, assigned: empty, reviews: empty },
    })
  })
  onTestFinished(() => {
    fetch.mockRestore()
  })
  const request = { kind: 'overview' } as const
  const first = accounts.readWork(original.version, request)
  await vi.waitFor(() => expect(fetch).toHaveBeenCalledOnce())
  await accounts.run({ action: 'remove', version: original.version, confirmed: true })
  expect(ended).toHaveBeenCalledExactlyOnceWith(original.version)
  const next = await connect(accounts, 'work')
  expect(next.version).not.toBe(original.version)
  pending.resolve()
  const stale = { kind: 'error', reason: 'account' }
  expect(await first).toEqual(stale)
  expect(await accounts.readWork(original.version, request)).toEqual(stale)
  expect(fetch).toHaveBeenCalledOnce()
  expect(await accounts.readWork(next.version, request)).toMatchObject({
    kind: 'overview',
    partial: false,
  })
  expect(fetch).toHaveBeenCalledTimes(2)
  unsubscribe()
})

it('stops workspace reads after the last funded response without losing that page', async () => {
  const { accounts } = await setup()
  const { version } = await connect(accounts, 'work')
  const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async () =>
    Response.json({
      data: {
        viewer: { databaseId: 1 },
        rateLimit: { remaining: 0, cost: 1, resetAt: new Date(Date.now() + 120000).toISOString() },
        assigned: { nodes: [], issueCount: 0, pageInfo: { hasNextPage: false } },
      },
    }),
  )
  onTestFinished(() => {
    fetch.mockRestore()
  })
  expect(await accounts.readWork(version, { kind: 'overview' })).toMatchObject({
    kind: 'overview',
    partial: true,
  })
  expect(await accounts.readWork(version, { kind: 'read', target: 'example/calendar#42' })).toEqual(
    { kind: 'error', reason: 'limited' },
  )
  expect(
    await accounts.readStatus(version, 'https://github.com/example/calendar/issues/1'),
  ).toMatchObject({
    ok: false,
    error: { code: 'rate_limited', retryAt: expect.any(Date) },
  })
  expect(fetch).toHaveBeenCalledOnce()
})

it('keeps a saved login available for retry when work verification is offline', async () => {
  const { accounts, verify, dir } = await setup()
  const { version } = await connect(accounts, 'work')
  const restart = new Accounts(dir, verify)
  verify.mockRejectedValueOnce(new Error('offline'))
  expect(await restart.readWork(version, { kind: 'overview' })).toEqual({
    kind: 'error',
    reason: 'unavailable',
  })
  expect(await restart.run({ action: 'list' })).toMatchObject({
    accounts: [{ version, state: 'connected', status: 'unreachable' }],
  })
})

it('shares GitHub limits across work and status reads without blocking REST', async () => {
  const { accounts } = await setup()
  const { version } = await connect(accounts, 'work')
  const clock = vi.spyOn(Date, 'now').mockReturnValue(2_000_000_000_000)
  const api = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('Unexpected request'))
  onTestFinished(() => {
    api.mockRestore()
    clock.mockRestore()
  })
  const target = 'https://github.com/example/calendar/issues/1'
  const overview = () => accounts.readWork(version, { kind: 'overview' })
  const resetAt = new Date(Date.now() + 120_000)
  api.mockResolvedValueOnce(
    Response.json({
      data: {
        rateLimit: { remaining: 0, cost: 1, resetAt: resetAt.toISOString() },
        t0: {
          visibility: 'PUBLIC',
          target: {
            __typename: 'Issue',
            number: 1,
            title: 'Dates',
            closedAt: null,
            state: 'OPEN',
            updatedAt: '2026-01-01T00:00:00Z',
            url: target,
          },
        },
      },
    }),
  )
  expect(await accounts.readBatch(version, [target])).toMatchObject([{ ok: true }])
  expect(await overview()).toEqual({ kind: 'error', reason: 'limited' })
  expect(api).toHaveBeenCalledOnce()
  api.mockResolvedValueOnce(
    Response.json({ id: 42, visibility: 'private', private: true, full_name: 'example/other' }),
  )
  expect(await accounts.destination(version, 'example/other')).toEqual({
    id: 42,
    visibility: 'private',
  })

  clock.mockReturnValue(resetAt.getTime())
  api.mockResolvedValueOnce(
    Response.json(
      {
        data: {
          viewer: { databaseId: 1 },
          rateLimit: {
            remaining: 1200,
            cost: 1,
            resetAt: new Date(Date.now() + 3600_000).toISOString(),
          },
          assigned: { nodes: [], issueCount: 0, pageInfo: { hasNextPage: false } },
        },
        errors: [{ type: 'RATE_LIMITED', path: ['reviews'] }],
      },
      { headers: { 'retry-after': '90' } },
    ),
  )
  expect(await overview()).toMatchObject({ kind: 'overview', partial: true })
  const retryAt = new Date(Date.now() + 90_000)
  for (const shared of [true, false, 'automatic'] as const)
    expect(await accounts.readBatch(version, [target], shared)).toMatchObject([
      { ok: false, error: { code: 'rate_limited', retryAt } },
    ])
  expect(api).toHaveBeenCalledTimes(3)
  clock.mockReturnValue(retryAt.getTime())
  api.mockResolvedValueOnce(Response.json({ data: { t0: null } }))
  await accounts.readBatch(version, [target])
  expect(api).toHaveBeenCalledTimes(4)
})

it('retains a GitHub deadline across a restart and same-account replacement', async () => {
  const { accounts, dir, verify } = await setup()
  const { version } = await connect(accounts, 'work')
  const clock = vi.spyOn(Date, 'now').mockReturnValue(2_000_000_000_000)
  const api = vi
    .spyOn(globalThis, 'fetch')
    .mockImplementation(
      async () => new Response(null, { status: 429, headers: { 'retry-after': '90' } }),
    )
  onTestFinished(() => {
    api.mockRestore()
    clock.mockRestore()
  })
  const request = { kind: 'overview' } as const
  const limited = { kind: 'error', reason: 'limited' }
  const retryAt = new Date(Date.now() + 90_000)
  expect(await accounts.readWork(version, request)).toEqual(limited)
  const restart = new Accounts(dir, verify)
  const target = 'https://github.com/example/calendar/issues/1'
  expect(await restart.readStatus(version, target)).toMatchObject({
    ok: false,
    error: { code: 'rate_limited', retryAt },
  })
  expect(await restart.readWork(version, request)).toEqual(limited)
  const replacement = await connect(restart, 'work')
  expect(await restart.readWork(replacement.version, request)).toEqual(limited)
  expect(api).toHaveBeenCalledOnce()
  clock.mockReturnValue(retryAt.getTime())
  expect(await restart.readStatus(replacement.version, target)).toMatchObject({
    ok: false,
    error: { code: 'rate_limited' },
  })
  expect(await new Accounts(dir, verify).readWork(replacement.version, request)).toEqual(limited)
  expect(api).toHaveBeenCalledTimes(2)
})

it('keeps a session token and its deadline in memory while using a separate REST budget', async () => {
  const { accounts, file } = await setup()
  const api = vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) =>
    String(url).endsWith('/user')
      ? Response.json({ id: 7, login: 'work' })
      : Response.json({
          data: {
            viewer: { databaseId: 7 },
            rateLimit: { remaining: 0, resetAt: new Date(Date.now() + 120_000).toISOString() },
            assigned: { nodes: [], issueCount: 0, pageInfo: { hasNextPage: false } },
          },
        }),
  )
  onTestFinished(() => {
    api.mockRestore()
  })
  const login = async () => {
    const preview = await accounts.run({
      action: 'verify-token',
      token: 'ghp_fixture',
      remember: false,
    })
    if (preview.kind !== 'preview') throw new Error(preview.kind)
    const version = preview.next.version
    expect(await accounts.run({ action: 'confirm', preview: version })).toMatchObject({
      kind: 'accounts',
    })
    return version
  }
  const version = await login()
  expect(await accounts.readWork(version, { kind: 'overview' })).toMatchObject({ kind: 'overview' })
  const next = await login()
  expect(await accounts.readWork(next, { kind: 'overview' })).toEqual({
    kind: 'error',
    reason: 'limited',
  })
  expect(api).toHaveBeenCalledTimes(3)
  await expect(readFile(file)).rejects.toMatchObject({ code: 'ENOENT' })
})

async function cliFixture() {
  const { dir, file } = await setup()
  const install = (name: string) =>
    writeFile(join(dir, 'gh'), '#!/bin/sh\necho ' + name + '\n', { mode: 0o700 })
  await install('original')
  vi.stubEnv('PATH', dir)
  const clock = vi.spyOn(Date, 'now').mockReturnValue(2_000_000_000_000)
  const api = vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) =>
    String(url).endsWith('/user')
      ? Response.json({ id: 1, login: 'work' }, { headers: { 'x-oauth-scopes': 'repo' } })
      : Response.json({
          data: {
            viewer: { databaseId: 1 },
            assigned: { nodes: [], issueCount: 0, pageInfo: { hasNextPage: false } },
          },
        }),
  )
  onTestFinished(() => {
    vi.unstubAllEnvs()
    clock.mockRestore()
    api.mockRestore()
  })
  const accounts = new Accounts(dir)
  const { version } = await connect(accounts, 'work')
  const limit = () =>
    api.mockResolvedValueOnce(new Response(null, { status: 429, headers: { 'retry-after': '90' } }))
  return { accounts, dir, file, version, api, clock, install, limit }
}

it.each([
  'rejected',
  'late GraphQL rejection',
  'cancelled batch',
  'limited recovery',
  'renewed',
  'replaced',
])('handles CLI verification after a read stops waiting: %s', async (outcome) => {
  const { accounts, dir, version, api, clock, install } = await cliFixture()
  const ended = vi.fn()
  accounts.onSessionEnded(ended)
  accounts.onPaused = vi.fn()
  const timeout = new AbortController()
  const batch = outcome === 'cancelled batch'
  const timer = vi.spyOn(AbortSignal, 'timeout')
  if (!batch) timer.mockReturnValueOnce(timeout.signal)
  onTestFinished(() => timer.mockRestore())
  const identity = deferred<Response>()
  const started = deferred<void>()
  if (outcome === 'limited recovery') {
    await install('second')
    api.mockResolvedValueOnce(new Response(null, { status: 401 }))
  } else if (outcome !== 'late GraphQL rejection') clock.mockReturnValue(Date.now() + 125_000)
  api.mockImplementationOnce(async () => {
    started.resolve()
    return identity.promise
  })
  const read = batch
    ? accounts.readBatch(version, ['https://github.com/demo/map/issues/1'], true, timeout.signal)
    : accounts.readWork(version, { kind: 'overview' })
  await started.promise
  expect(new URL(String(api.mock.calls.at(-1)?.[0])).pathname).toBe(
    outcome === 'late GraphQL rejection' ? '/graphql' : '/user',
  )
  if (!batch) expect(timer).toHaveBeenCalledWith(20_000)
  timeout.abort()
  expect(await read).toEqual(batch ? undefined : { kind: 'error', reason: 'unavailable' })
  expect(ended).not.toHaveBeenCalled()

  const replacement = outcome === 'replaced' ? await connect(accounts, 'work') : undefined
  if (outcome === 'limited recovery')
    identity.resolve(new Response(null, { status: 429, headers: { 'retry-after': '90' } }))
  else if (batch || outcome === 'rejected' || outcome === 'late GraphQL rejection')
    identity.resolve(new Response(null, { status: 401 }))
  else
    identity.resolve(
      Response.json(
        { id: replacement ? 2 : 1, login: 'work' },
        { headers: { 'x-oauth-scopes': 'repo' } },
      ),
    )

  if (replacement || outcome === 'renewed') {
    const active = replacement?.version ?? version
    expect(await accounts.readWork(active, { kind: 'overview' })).toMatchObject({
      kind: 'overview',
    })
    expect(accounts.onPaused).not.toHaveBeenCalled()
    expect(ended).toHaveBeenCalledTimes(replacement ? 1 : 0)
    expect(await new Accounts(dir).run({ action: 'list' })).toMatchObject({
      accounts: [{ version: active, state: 'connected' }],
    })
    return
  }
  await vi.waitFor(() => expect(accounts.onPaused).toHaveBeenCalledExactlyOnceWith(version))
  expect(ended).toHaveBeenCalledExactlyOnceWith(version)
  const paused = {
    state: 'paused',
    status: 'rejected',
    ...(outcome === 'limited recovery' ? { retryAt: Date.now() + 90_000 } : {}),
  }
  for (const client of [accounts, new Accounts(dir)])
    expect(await client.run({ action: 'list' })).toMatchObject({ accounts: [paused] })
  expect(await accounts.readWork(version, { kind: 'overview' })).toEqual({
    kind: 'error',
    reason: 'account',
  })
})

function delayAccountSave() {
  const write = vi.mocked(writeFileAtomic)
  const started = deferred<void>()
  const release = deferred<void>()
  write.mockImplementationOnce(async (file, data, options) => {
    started.resolve()
    await release.promise
    await writeFileAtomic(file, data, options)
  })
  return { started: started.promise, release: () => release.resolve() }
}

function restLimitResponse(status: number, retryAt: number, id = 1, login = 'work') {
  if (status === 429) return new Response(null, { status, headers: { 'retry-after': '90' } })
  return Response.json(
    { id, login },
    {
      headers: {
        'x-oauth-scopes': 'repo',
        'x-ratelimit-resource': 'core',
        'x-ratelimit-remaining': '0',
        'x-ratelimit-reset': String(retryAt / 1000),
        'x-ratelimit-limit': '5000',
      },
    },
  )
}

it('checks the current REST deadline when restoring a saved CLI login', async () => {
  const { dir, api, version } = await cliFixture()
  const started = deferred<void>()
  const release = deferred<void>()
  const restored = new Accounts(dir, async (...args) => {
    if (args[1]) {
      started.resolve()
      await release.promise
    }
    return verifyCliAccount(...args)
  })
  const check = restored.run({ action: 'recheck', version })
  await started.promise
  const retryAt = Date.now() + 90_000
  api.mockResolvedValueOnce(restLimitResponse(429, retryAt))
  expect(await restored.run({ action: 'verify-cli', login: 'work' })).toEqual({
    kind: 'rate-limited',
    retryAt,
  })
  release.resolve()
  expect(await check).toEqual({ kind: 'unavailable' })
  expect(api).toHaveBeenCalledTimes(2)
})

it.each(['pause', 'sign out'])(
  'stops a cancelled CLI preview before sending a request after %s',
  async (action) => {
    const { dir, api, version } = await cliFixture()
    const started = deferred<void>()
    const release = deferred<void>()
    const restored = new Accounts(dir, async (...args) => {
      if (!args[1]) {
        started.resolve()
        await release.promise
      }
      return verifyCliAccount(...args)
    })
    const preview = restored.run({ action: 'verify-cli', login: 'work', replacing: version })
    await started.promise
    await restored.run({ action: 'cancel' })
    const retryAt = Date.now() + 90_000
    if (action === 'pause') {
      api.mockResolvedValueOnce(restLimitResponse(200, retryAt, 1, 'new-login'))
      expect(await restored.run({ action: 'recheck', version })).toMatchObject({
        accounts: [{ state: 'paused', retryAt }],
      })
    } else {
      api.mockResolvedValueOnce(restLimitResponse(429, retryAt))
      expect(await restored.run({ action: 'recheck', version })).toEqual({ kind: 'unavailable' })
      expect(await restored.run({ action: 'remove', version, confirmed: true })).toMatchObject({
        accounts: [],
      })
    }
    release.resolve()
    expect(await preview).toEqual({ kind: 'stale' })
    expect(api).toHaveBeenCalledTimes(2)
  },
)

it.each(['cli', 'restored', 'token', 'different user', 'renamed', 'renamed on restart'])(
  'keeps the final REST deadline only for the same user after losing access: %s',
  async (source) => {
    const { accounts, dir, api, version } = await cliFixture()
    let active = version
    if (source === 'token') {
      const token = await accounts.run({
        action: 'verify-token',
        token: 'ghp_fixture',
        remember: false,
      })
      if (token.kind !== 'preview') throw new Error(token.kind)
      active = token.next.version
      await accounts.run({ action: 'confirm', preview: active })
    }
    const client =
      source === 'restored' || source === 'renamed on restart' ? new Accounts(dir) : accounts
    const retryAt = Date.now() + 90_000
    const other = source === 'different user'
    const renamed = source.startsWith('renamed')
    const response = restLimitResponse(200, retryAt, other ? 2 : 1, renamed ? 'new-login' : 'work')
    if (!renamed) response.headers.set('x-oauth-scopes', 'notifications')
    api.mockResolvedValueOnce(response)
    await client.run({ action: 'recheck', version: active })
    const saved = source === 'token' ? client : new Accounts(dir)
    expect(await saved.run({ action: 'list' })).toMatchObject({ accounts: [{ state: 'paused' }] })
    const reconnect = await saved.run({
      action: 'verify-token',
      token: 'ghp_fixture',
      remember: false,
    })
    if (other) expect(reconnect.kind).toBe('preview')
    else expect(reconnect).toEqual({ kind: 'rate-limited', retryAt })
  },
)

it.each([200, 429])(
  'discards a cancelled preview but keeps the account deadline from HTTP %i',
  async (status) => {
    const { accounts, dir, api, version } = await cliFixture()
    const response = deferred<Response>()
    api.mockReturnValueOnce(response.promise)
    const preview = accounts.run({ action: 'verify-cli', login: 'work', replacing: version })
    await vi.waitFor(() => expect(api).toHaveBeenCalledTimes(2))
    await accounts.run({ action: 'cancel' })
    const retryAt = Date.now() + 90_000
    response.resolve(restLimitResponse(status, retryAt))
    expect(await preview).toEqual({ kind: 'stale' })
    expect(await accounts.run({ action: 'recheck', version })).toEqual({ kind: 'unavailable' })
    expect(api).toHaveBeenCalledTimes(2)
    expect(await new Accounts(dir).run({ action: 'list' })).toMatchObject({
      accounts: [{ version, state: 'connected', retryAt }],
    })
  },
)

it.each([200, 429])(
  'honors a concurrent 401 while saving a REST deadline from HTTP %i',
  async (status) => {
    const { accounts, dir, version, api } = await cliFixture()
    const response = deferred<Response>()
    api.mockReturnValueOnce(response.promise)
    const read = accounts.readWork(version, { kind: 'overview' })
    await vi.waitFor(() => expect(api).toHaveBeenCalledTimes(2))
    const retryAt = Date.now() + 90_000
    api.mockResolvedValueOnce(restLimitResponse(status, retryAt))
    const save = delayAccountSave()
    const check = accounts.run({ action: 'recheck', version })
    await save.started
    response.resolve(new Response(null, { status: 401 }))
    await new Promise((resolve) => setImmediate(resolve))
    save.release()
    await check
    expect(await read).toEqual({ kind: 'error', reason: 'account' })
    expect(await new Accounts(dir).run({ action: 'list' })).toMatchObject({
      accounts: [{ state: 'paused', retryAt }],
    })
  },
)

it.each([200, 429])(
  'keeps a REST deadline from a replaced token recheck (HTTP %i)',
  async (status) => {
    const { accounts, api, dir } = await cliFixture()
    const token = await accounts.run({
      action: 'verify-token',
      token: 'ghp_fixture',
      remember: false,
    })
    if (token.kind !== 'preview') throw new Error(token.kind)
    const version = token.next.version
    await accounts.run({ action: 'confirm', preview: version })
    const preview = await accounts.run({ action: 'verify-cli', login: 'work', replacing: version })
    if (preview.kind !== 'preview') throw new Error(preview.kind)
    const response = deferred<Response>()
    api.mockReturnValueOnce(response.promise)
    const check = accounts.run({ action: 'recheck', version })
    await vi.waitFor(() => expect(api).toHaveBeenCalledTimes(4))
    const next = preview.next.version
    expect(await accounts.run({ action: 'confirm', preview: next })).toMatchObject({
      accounts: [{ version: next }],
    })
    const retryAt = Date.now() + 90_000
    response.resolve(restLimitResponse(status, retryAt))
    expect(await check).toEqual({ kind: 'stale' })
    expect(await new Accounts(dir).run({ action: 'list' })).toMatchObject({
      accounts: [{ version: next, state: 'connected', retryAt }],
    })
  },
)

it('checks the GraphQL deadline again after a shared CLI renewal', async () => {
  const { accounts, clock, api, version } = await cliFixture()
  const response = deferred<Response>()
  api.mockReturnValueOnce(response.promise)
  const first = accounts.readWork(version, { kind: 'overview' })
  await vi.waitFor(() => expect(api).toHaveBeenCalledTimes(2))
  clock.mockReturnValue(Date.now() + 125_000)
  const identity = deferred<Response>()
  api.mockReturnValueOnce(identity.promise)
  const second = accounts.readWork(version, { kind: 'overview' })
  await vi.waitFor(() => expect(api).toHaveBeenCalledTimes(3))
  response.resolve(new Response(null, { status: 429, headers: { 'retry-after': '90' } }))
  const limited = { kind: 'error', reason: 'limited' }
  expect(await first).toEqual(limited)
  identity.resolve(
    Response.json({ id: 1, login: 'work' }, { headers: { 'x-oauth-scopes': 'repo' } }),
  )
  expect(await second).toEqual(limited)
  expect(api).toHaveBeenCalledTimes(3)
})

it.each(['REST', 'GraphQL'])(
  'keeps a %s limit received during a replacement save',
  async (resource) => {
    const { accounts, version, api, dir } = await cliFixture()
    const preview = await accounts.run({ action: 'verify-cli', login: 'work', replacing: version })
    if (preview.kind !== 'preview') throw new Error(preview.kind)
    const next = preview.next.version
    const response = deferred<Response>()
    api.mockReturnValueOnce(response.promise)
    const lookup = (account: Accounts, id: string) =>
      resource === 'REST'
        ? account.destination(id, 'demo/map')
        : account.readWork(id, { kind: 'overview' })
    const pending = lookup(accounts, version)
    await vi.waitFor(() => expect(api).toHaveBeenCalledTimes(3))
    const save = delayAccountSave()
    const confirm = accounts.run({ action: 'confirm', preview: next })
    await save.started
    response.resolve(new Response(null, { status: 429, headers: { 'retry-after': '90' } }))
    await new Promise((resolve) => setImmediate(resolve))
    save.release()
    expect(await confirm).toMatchObject({ accounts: [{ version: next }] })
    await pending
    await lookup(accounts, next)
    expect(api).toHaveBeenCalledTimes(3)
    await lookup(new Accounts(dir), next)
    expect(api.mock.calls.slice(3).map(([url]) => new URL(String(url)).pathname)).toEqual(
      resource === 'REST' ? [] : ['/user'],
    )
  },
)

for (const source of ['work', 'status', 'preview', 'destination'] as const) {
  it('shares the CLI verification deadline after a REST limit in ' + source, async () => {
    const { accounts, dir, file, version, clock, api, limit } = await cliFixture()
    clock.mockReturnValue(Date.now() + (source === 'destination' ? 119_000 : 125_000))
    limit()
    const preview = { action: 'verify-cli', login: 'work', replacing: version } as const
    const work = () => accounts.readWork(version, { kind: 'overview' })
    const retryAt = Date.now() + 90_000
    const limited = { kind: 'error', reason: 'limited' }
    if (source === 'work') expect(await work()).toEqual(limited)
    if (source === 'status')
      expect(
        await accounts.readStatus(version, 'https://github.com/demo/map/issues/1'),
      ).toMatchObject({ ok: false, error: { code: 'rate_limited' } })
    if (source === 'preview')
      expect(await accounts.run(preview)).toEqual({ kind: 'rate-limited', retryAt })
    if (source === 'destination') await accounts.destination(version, 'demo/map')
    clock.mockReturnValue(Date.now() + 2000)
    expect(await work()).toEqual(limited)
    expect(await accounts.run(preview)).toEqual({ kind: 'rate-limited', retryAt })
    expect(await new Accounts(dir).run({ action: 'recheck', version })).toEqual({
      kind: 'unavailable',
    })
    expect(api).toHaveBeenCalledTimes(2)
    expect(await readFile(file, 'utf8')).not.toContain('graphQLRetryAt')
    clock.mockReturnValue(retryAt)
    expect(await work()).toMatchObject({ kind: 'overview' })
    expect(api).toHaveBeenCalledTimes(4)
  })
}

it('locks prior previews only when the verified CLI credential changes', async () => {
  const { accounts, version, clock, install } = await cliFixture()
  accounts.onRotated = vi.fn()
  const lock = vi.fn()
  accounts.onSessionEnded(lock)
  const check = { action: 'recheck', version } as const
  expect(await accounts.run(check)).toMatchObject({ kind: 'accounts' })
  expect(lock).not.toHaveBeenCalled()
  expect(accounts.onRotated).not.toHaveBeenCalled()
  await install('second')
  expect(await accounts.run(check)).toMatchObject({ kind: 'accounts' })
  expect(lock).toHaveBeenCalledExactlyOnceWith(version)
  expect(accounts.onRotated).toHaveBeenCalledExactlyOnceWith(version)
  await install('third')
  clock.mockReturnValue(Date.now() + 120_001)
  expect(await accounts.readWork(version, { kind: 'overview' })).toMatchObject({ kind: 'overview' })
  expect(lock).toHaveBeenCalledTimes(2)
  expect(accounts.onRotated).toHaveBeenCalledTimes(2)
})

it('keeps the REST deadline if CLI recovery must pause a workspace login', async () => {
  const { accounts, dir, version, api, limit, install } = await cliFixture()
  await install('replacement')
  api.mockResolvedValueOnce(new Response(null, { status: 401 }))
  limit()
  expect(await accounts.readWork(version, { kind: 'overview' })).toEqual({
    kind: 'error',
    reason: 'account',
  })
  const retryAt = Date.now() + 90_000
  const restart = new Accounts(dir)
  expect(await restart.run({ action: 'list' })).toMatchObject({
    accounts: [{ state: 'paused', retryAt }],
  })
  expect(await restart.run({ action: 'verify-cli', login: 'work' })).toEqual({
    kind: 'rate-limited',
    retryAt,
  })
  expect(api).toHaveBeenCalledTimes(3)
})

it('pauses a rejected CLI credential when a prior REST limit prevents recovery', async () => {
  const { accounts, dir, version, api, limit } = await cliFixture()
  const ended = vi.fn()
  accounts.onSessionEnded(ended)
  limit()
  await accounts.destination(version, 'demo/map')
  const retryAt = Date.now() + 90_000
  const read = () => accounts.readWork(version, { kind: 'overview' })
  expect(await read()).toMatchObject({ kind: 'overview' })
  expect(ended).not.toHaveBeenCalled()
  api.mockResolvedValueOnce(new Response(null, { status: 401 }))
  expect(await read()).toEqual({ kind: 'error', reason: 'account' })
  expect(ended).toHaveBeenCalledExactlyOnceWith(version)
  const restart = new Accounts(dir)
  expect(await restart.run({ action: 'list' })).toMatchObject({
    accounts: [{ state: 'paused', retryAt }],
  })
  expect(await restart.run({ action: 'verify-cli', login: 'work' })).toEqual({
    kind: 'rate-limited',
    retryAt,
  })
  expect(api).toHaveBeenCalledTimes(4)
})

it('keeps the longest server delay across a late recheck and a pending replacement', async () => {
  const { accounts, dir, version, api } = await cliFixture()
  const preview = await accounts.run({ action: 'verify-cli', login: 'work', replacing: version })
  if (preview.kind !== 'preview') throw new Error(preview.kind)
  const repo = deferred<Response>()
  api.mockReturnValueOnce(repo.promise)
  const lookup = accounts.destination(version, 'demo/map')
  await vi.waitFor(() => expect(api).toHaveBeenCalledTimes(3))
  const pending = deferred<Response>()
  api.mockReturnValueOnce(pending.promise)
  const check = accounts.run({ action: 'recheck', version })
  await vi.waitFor(() => expect(api).toHaveBeenCalledTimes(4))
  repo.resolve(new Response(null, { status: 429, headers: { 'retry-after': '90' } }))
  await lookup
  const retryAt = Date.now() + 90_000
  pending.resolve(
    Response.json({ id: 1, login: 'work' }, { headers: { 'x-oauth-scopes': 'repo' } }),
  )
  expect(await check).toMatchObject({ accounts: [{ status: 'rate-limited', retryAt }] })
  expect(await accounts.run({ action: 'confirm', preview: preview.next.version })).toMatchObject({
    accounts: [{ version: preview.next.version, retryAt }],
  })
  const restart = new Accounts(dir)
  expect(await restart.run({ action: 'recheck', version: preview.next.version })).toEqual({
    kind: 'unavailable',
  })
  expect(api).toHaveBeenCalledTimes(4)
})

it('extends the rate limit when reconnecting a paused login', async () => {
  const { accounts, dir, api, version, limit, clock } = await cliFixture()
  api.mockResolvedValueOnce(new Response(null, { status: 401 }))
  expect(await accounts.readWork(version, { kind: 'overview' })).toMatchObject({
    reason: 'account',
  })
  const preview = { action: 'verify-cli', login: 'work' } as const
  for (let attempt = 0; attempt < 2; attempt++) {
    limit()
    const limited = { kind: 'rate-limited', retryAt: Date.now() + 90_000 }
    expect(await accounts.run(preview)).toEqual(limited)
    expect(await new Accounts(dir).run(preview)).toEqual(limited)
    expect(api).toHaveBeenCalledTimes(attempt + 3)
    clock.mockReturnValue(limited.retryAt)
  }
})

it.each(['workspace', 'destination'])(
  'honors the final REST point on CLI renewal from %s',
  async (source) => {
    const { accounts, dir, api, version, clock } = await cliFixture()
    clock.mockReturnValue(Date.now() + 125_000)
    const retryAt = Date.now() + 360_000
    api.mockResolvedValueOnce(restLimitResponse(200, retryAt))
    if (source === 'destination') {
      expect(await accounts.destination(version, 'demo/map')).toBeUndefined()
      expect(api.mock.calls.map(([url]) => new URL(String(url)).pathname)).toEqual([
        '/user',
        '/user',
      ])
    }
    expect(await accounts.readWork(version, { kind: 'overview' })).toMatchObject({
      kind: 'overview',
    })
    const preview = { action: 'verify-cli', login: 'work', replacing: version } as const
    expect(await accounts.run(preview)).toEqual({ kind: 'rate-limited', retryAt })
    expect(await new Accounts(dir).run(preview)).toEqual({ kind: 'rate-limited', retryAt })
    expect(api).toHaveBeenCalledTimes(3)
  },
)

it('revokes log and write access before dispatch when the named CLI token changes', async () => {
  const { accounts, version, install, api } = await cliFixture()
  const scope = new AbortController()
  const off = accounts.onSessionEnded((ended) => {
    if (ended === version) scope.abort()
  })
  const work = await accounts.session(version, scope.signal, () => true)
  if (!work) throw new Error('Expected a bound session.')
  await install('replacement')
  await expect(work.write('DELETE', '/notifications/threads/71')).rejects.toMatchObject({
    dispatched: false,
  })
  expect(scope.signal.aborted).toBe(true)
  expect(api.mock.calls.map(([url]) => String(url))).toEqual(
    Array(2).fill('https://api.github.com/user'),
  )
  off()
})

it('follows one trusted log redirect without forwarding the token or accepting another redirect', async () => {
  const { accounts, version, api } = await cliFixture()
  const work = await accounts.session(version, new AbortController().signal, () => true)
  if (!work) throw new Error('Expected a bound session.')
  const path = '/repos/demo/route/actions/jobs/721/steps/1/logs'
  const location = 'https://example.blob.core.windows.net/log?sig=fixture'
  const redirect = (where: string) =>
    new Response(null, { status: 302, headers: { location: where } })
  api.mockClear()
  api.mockResolvedValueOnce(redirect(location)).mockResolvedValueOnce(new Response('expected log'))
  expect(await new Response(await work.stream(path)).text()).toBe('expected log')
  expect(api).toHaveBeenCalledTimes(2)
  const [authorized, download] = api.mock.calls
  expect(String(authorized[0])).toBe('https://api.github.com' + path)
  expect(new Headers(authorized[1]?.headers).has('authorization')).toBe(true)
  expect(String(download[0])).toBe(location)
  expect(download[1]?.redirect).toBe('manual')
  expect(new Headers(download[1]?.headers).has('authorization')).toBe(false)
  api.mockClear()
  api.mockResolvedValueOnce(redirect(location))
  await work.verifyLog(path)
  expect(api.mock.calls.map(([url]) => String(url))).toEqual(['https://api.github.com' + path])
  for (const bad of [
    'http://example.blob.core.windows.net/log',
    'https://example.blob.core.windows.net.invalid/log',
    'https://127.0.0.1/',
    'https://x@host.actions.githubusercontent.com/',
  ]) {
    api.mockClear()
    api.mockResolvedValueOnce(redirect(bad))
    await expect(work.stream(path)).rejects.toMatchObject({ status: 403 })
    expect(api).toHaveBeenCalledTimes(1)
  }
  api.mockClear()
  api.mockResolvedValueOnce(redirect(location)).mockResolvedValueOnce(redirect(location))
  await expect(work.stream(path)).rejects.toMatchObject({ status: 302 })
  expect(api).toHaveBeenCalledTimes(2)
})

it('rejects ambient URLs, traversal and mutations on read channels before dispatch', async () => {
  const { accounts, version, api } = await cliFixture()
  const work = await accounts.session(version, new AbortController().signal, () => true)
  if (!work) throw new Error('Expected a bound session.')
  api.mockClear()
  for (const path of [
    '//example.com',
    '/repos/example/../profile',
    '/repos/example/%2e%2e/profile',
    '/user',
    '/notifications#title',
  ]) {
    await expect(work.read(path)).rejects.toMatchObject({ dispatched: false })
  }
  await expect(work.graphql('mutation Delete{result}', {})).rejects.toMatchObject({
    dispatched: false,
  })
  expect(api).not.toHaveBeenCalled()
})

it('does not replay an uncertain write or return its error details', async () => {
  const { accounts, version, api } = await cliFixture()
  const work = await accounts.session(version, new AbortController().signal, () => true)
  if (!work) throw new Error('Expected a bound session.')
  api.mockClear()
  const path = '/notifications/threads/71'
  api.mockImplementation(async (url) => {
    if (String(url).endsWith('/user'))
      return Response.json({ id: 1, login: 'work' }, { headers: { 'x-oauth-scopes': 'repo' } })
    throw new Error('private.example/secret')
  })
  const failure = await work.write('PATCH', path).catch((err: unknown) => err)
  expect(failure).toMatchObject({ dispatched: true, status: 0 })
  expect(String(failure)).not.toContain('secret')
  expect(api.mock.calls.filter(([url]) => String(url).endsWith(path))).toHaveLength(1)
})

it.each([
  ['checks', '/graphql'],
  ['log', '/repos/demo/route/actions/jobs/721/steps/1/logs'],
  ['write', '/notifications/threads/71'],
])(
  'recovers the bound CLI login without replaying a rejected %s request',
  async (operation, path) => {
    const { accounts, version, api, install, dir } = await cliFixture()
    const owner = new AbortController()
    accounts.onSessionEnded(() => owner.abort())
    accounts.onRotated = vi.fn()
    const work = (await accounts.session(version, owner.signal, () => true))!
    api.mockClear()
    const original = api.getMockImplementation()!
    api.mockImplementation(async (url, init) => {
      if (String(url).endsWith('/user')) return original(url, init)
      await install('replacement')
      return new Response(null, { status: 401 })
    })
    const read =
      operation === 'checks'
        ? work.graphql('query PullChecks { viewer { login } }', {})
        : operation === 'log'
          ? work.stream(path)
          : work.write('PATCH', path)
    await expect(read).rejects.toMatchObject({
      status: operation === 'write' ? 0 : 401,
      dispatched: true,
    })
    expect(owner.signal.aborted).toBe(true)
    expect(accounts.onRotated).toHaveBeenCalledExactlyOnceWith(version)
    expect(api.mock.calls.map(([url]) => new URL(String(url)).pathname)).toEqual(
      operation === 'write' ? ['/user', path, '/user'] : [path, '/user'],
    )
    for (const client of [accounts, new Accounts(dir)])
      expect(await client.run({ action: 'list' })).toMatchObject({
        accounts: [{ version, state: 'connected' }],
      })

    api.mockImplementation(original)
    expect(await accounts.readWork(version, { kind: 'overview' })).toMatchObject({
      kind: 'overview',
    })
    expect(new Headers(api.mock.calls.at(-1)?.[1]?.headers).get('authorization')).toMatch(
      / replacement$/,
    )
  },
)

it.each([
  ['unchanged token', 1, 'repo'],
  ['different identity', 2, 'repo'],
  ['different scopes', 1, 'repo, user'],
  ['unknown scopes', 1, ''],
  ['REST limit', 1, 'repo'],
] as const)(
  'pauses when a rejected step request cannot recover the CLI binding: %s',
  async (failure, id, scopes) => {
    const { accounts, version, api, install, dir } = await cliFixture()
    const work = (await accounts.session(version, new AbortController().signal, () => true))!
    if (failure !== 'unchanged token') await install('replacement')
    api.mockClear()
    api.mockResolvedValueOnce(
      new Response(null, {
        status: 401,
        headers: failure === 'REST limit' ? { 'retry-after': '90' } : {},
      }),
    )
    api.mockResolvedValueOnce(
      Response.json({ id, login: 'work' }, { headers: scopes ? { 'x-oauth-scopes': scopes } : {} }),
    )
    await expect(
      work.stream('/repos/demo/route/actions/jobs/721/steps/1/logs'),
    ).rejects.toMatchObject({
      status: 401,
    })
    expect(api).toHaveBeenCalledTimes(
      failure === 'REST limit' || failure === 'unchanged token' ? 1 : 2,
    )
    expect(await new Accounts(dir).run({ action: 'list' })).toMatchObject({
      accounts: [
        {
          state: 'paused',
          status: 'rejected',
          ...(failure === 'REST limit' ? { retryAt: Date.now() + 90_000 } : {}),
        },
      ],
    })
  },
)

it('shares REST throttling, keeps GraphQL independent and pauses after rejection', async () => {
  const { accounts, version, api, limit } = await cliFixture()
  const controller = new AbortController()
  accounts.onSessionEnded(() => controller.abort())
  const work = await accounts.session(version, controller.signal, () => true)
  if (!work) throw new Error('Expected a bound session.')
  limit()
  await expect(work.read('/notifications')).rejects.toMatchObject({ status: 429, dispatched: true })
  const requests = api.mock.calls.length
  await expect(work.read('/notifications')).rejects.toMatchObject({
    status: 429,
    dispatched: false,
  })
  expect(api).toHaveBeenCalledTimes(requests)
  api.mockResolvedValueOnce(new Response('sensitive error', { status: 401 }))
  await expect(work.graphql('query Who { viewer { login } }', {})).rejects.toMatchObject({
    status: 401,
  })
  expect(controller.signal.aborted).toBe(true)
  expect(await accounts.run({ action: 'list' })).toMatchObject({ accounts: [{ state: 'paused' }] })
})

it('shares secondary limits without treating ordinary access failures as throttling', async () => {
  const { accounts, api, version, clock } = await cliFixture()
  const session = () => accounts.session(version, new AbortController().signal, () => true)
  const work = (await session())!
  api.mockClear()
  api.mockResolvedValueOnce(Response.json({ message: 'Forbidden' }, { status: 403 }))
  await expect(work.read('/notifications')).rejects.toMatchObject({ status: 403, dispatched: true })
  api.mockResolvedValueOnce(
    Response.json(
      { message: 'You have exceeded a secondary rate limit.' },
      {
        status: 403,
        headers: { 'x-ratelimit-remaining': '803' },
      },
    ),
  )
  await expect(work.read('/notifications')).rejects.toMatchObject({ status: 429, dispatched: true })
  await expect((await session())!.read('/notifications')).rejects.toMatchObject({
    status: 429,
    dispatched: false,
  })
  const query = 'query Who { viewer { login } }'
  const limited = { errors: [{ extensions: { code: 'RATE_LIMITED' } }] }
  api.mockResolvedValueOnce(Response.json(limited))
  expect(await work.graphql(query, {})).toEqual(limited)
  await expect((await session())!.graphql(query, {})).rejects.toMatchObject({
    status: 429,
    dispatched: false,
  })
  expect(api).toHaveBeenCalledTimes(3)
  clock.mockReturnValue(Date.now() + 61_000)
  api.mockResolvedValueOnce(Response.json([]))
  expect(await work.read('/notifications')).toEqual([])
})

it.each([
  ['PATCH', 205, true],
  ['DELETE', 204, true],
  ['DELETE', 202, false],
  ['PATCH', 200, false],
] as const)(
  'requires the notification response for %s when GitHub returns %i',
  async (method, status, accepted) => {
    const { accounts, version, api } = await cliFixture()
    const work = (await accounts.session(version, new AbortController().signal, () => true))!
    api.mockImplementation(async (url) => {
      if (String(url).endsWith('/user'))
        return Response.json({ id: 1, login: 'work' }, { headers: { 'x-oauth-scopes': 'repo' } })
      return new Response(null, { status })
    })
    const attempt = work.write(method, '/notifications/threads/71')
    if (accepted) await expect(attempt).resolves.toBeNull()
    else await expect(attempt).rejects.toMatchObject({ status: 0, dispatched: true })
  },
)

it('keeps a dispatched write uncertain when its session ends before the response arrives', async () => {
  const { accounts, api, version } = await cliFixture()
  const owner = new AbortController()
  const work = (await accounts.session(version, owner.signal, () => true))!
  api.mockImplementation(async (url) => {
    if (String(url).endsWith('/user'))
      return Response.json({ id: 1, login: 'work' }, { headers: { 'x-oauth-scopes': 'repo' } })
    owner.abort()
    return Response.json({ data: { addComment: { id: 'new' } } })
  })
  await expect(
    work.write('POST', '/graphql', { query: 'mutation Post { addComment { id } }' }),
  ).rejects.toMatchObject({ status: 0, dispatched: true })
})

it('rechecks the PR guard after the CLI lookup and before dispatch', async () => {
  const { accounts, api, version } = await cliFixture()
  const work = (await accounts.session(version, new AbortController().signal, () => true))!
  const permitted = vi.fn().mockReturnValueOnce(true).mockReturnValue(false)
  await expect(
    work.write('POST', '/graphql', { query: 'mutation Post { addComment { id } }' }, permitted),
  ).rejects.toMatchObject({ dispatched: false })
  expect(permitted.mock.calls.length).toBeGreaterThanOrEqual(2)
  expect(api.mock.calls.every(([url]) => String(url).endsWith('/user'))).toBe(true)
})
