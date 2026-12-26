import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished, vi } from 'vitest'
import { createGitHubSync, type verifyCliAccount } from '@kiroku/github-sync'
import { Accounts } from './accounts'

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

it('pins each confirmed identity across restart and pauses a reassigned login independently', async () => {
  const { accounts, verify, dir, file } = await setup()
  const work = await connect(accounts, 'work')
  const personal = await connect(accounts, 'personal')
  expect(await readFile(file, 'utf8')).not.toContain('sentinel')
  const restart = new Accounts(dir, verify)
  expect(await restart.run({ action: 'list' })).toEqual({
    kind: 'accounts',
    accounts: [work, personal],
  })
  expect(verify).toHaveBeenCalledTimes(2)
  verify.mockRejectedValueOnce(new Error('offline'))
  expect(await restart.run({ action: 'recheck', version: work.version })).toEqual({
    kind: 'unavailable',
  })
  const original = verify.getMockImplementation()!
  verify.mockImplementationOnce(async (login) => ({ ...(await original(login)), id: 3 }))
  const check = () => restart.run({ action: 'recheck', version: work.version })
  await Promise.all([check(), check()])
  expect(verify).toHaveBeenCalledTimes(4)
  expect(verify).toHaveBeenLastCalledWith('work')
  expect(await new Accounts(dir, verify).run({ action: 'list' })).toMatchObject({
    accounts: [personal, { id: 1, state: 'paused' }],
  })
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
  const { writeFile } = await import('node:fs/promises')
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
  const first = accounts.readStatus(work.version, target)
  await vi.waitFor(() => expect(reads).toBe(1))
  await install('second')
  expect(await accounts.readStatus(work.version, target)).toMatchObject({ ok: true })
  delayed.resolve(Response.json({}))
  expect(await first).toMatchObject({ ok: false, error: { code: 'unauthorized' } })
  expect(await accounts.run({ action: 'list' })).toEqual({ kind: 'accounts', accounts: [work] })
})

it('persists a pause only when verification fails during 401 recovery', async () => {
  const { dir } = await setup()
  const { writeFile } = await import('node:fs/promises')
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
  const personal = await connect(accounts, 'personal')
  denyProbe = true
  const check = { action: 'recheck', version: work.version } as const
  expect(await accounts.run(check)).toEqual({ kind: 'unavailable' })
  denyProbe = false
  expect(await accounts.run(check)).toEqual({ kind: 'accounts', accounts: [work, personal] })
  await install('second')
  denyProbe = true
  const target = 'https://github.com/example/project/issues/1'
  expect(await accounts.readStatus(work.version, target)).toMatchObject({
    ok: false,
    error: { code: 'forbidden' },
  })
  const restart = new Accounts(dir)
  expect(await restart.run({ action: 'list' })).toMatchObject({
    accounts: [personal, { id: 1, state: 'paused' }],
  })
  denyProbe = false
  fetch.mockClear()
  expect(await restart.readStatus(work.version, target)).toBeUndefined()
  expect(fetch).not.toHaveBeenCalled()
})
