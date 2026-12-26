import { mkdtemp, readFile, rm, rename } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished, vi } from 'vitest'
import * as atomic from 'write-file-atomic'
import { Accounts } from './accounts'
import { createGitHubSync } from '@kiroku/github-sync'

vi.mock('write-file-atomic', { spy: true })

const classic = 'ghp_sentinel'
const fine = 'github_pat_sentinel'
const target = 'https://github.com/example/project/issues/1'

async function fixture() {
  const dir = await mkdtemp(join(tmpdir(), 'kiroku-token-'))
  const file = join(dir, 'github-accounts.json')
  const tokens = new Map<string, string>()
  const storage = {
    isAsyncEncryptionAvailable: vi.fn(async () => true),
    encryptStringAsync: vi.fn(async (token: string) => {
      const key = 'protected' + tokens.size
      tokens.set(key, token)
      return Buffer.from(key)
    }),
    decryptStringAsync: vi.fn(async (bytes: Buffer) => ({
      result: tokens.get(bytes.toString())!,
      shouldReEncrypt: false,
    })),
  }
  const api = { id: 1, status: 200 }
  const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => {
    if (api.status !== 200) return new Response(null, { status: api.status })
    if (String(url) !== 'https://api.github.com/user') throw new Error('Unexpected request')
    const auth = new Headers(init?.headers).get('authorization')
    return Response.json(
      { id: api.id, login: 'reader' },
      { headers: auth?.endsWith(classic) ? { 'x-oauth-scopes': 'notifications' } : {} },
    )
  })
  onTestFinished(async () => {
    fetch.mockRestore()
    await rm(dir, { recursive: true, force: true })
  })
  const cli = vi.fn(async (login: string) => ({
    login,
    id: 1,
    scopes: 'repo',
    provider: createGitHubSync({ token: 'fixture' }).forge,
    isPaused: () => false,
    recheck: async () => {},
  }))
  const restart = () => new Accounts(dir, cli, storage)
  const accounts = restart()
  const disk = () => readFile(file, 'utf8')
  return { accounts, api, storage, restart, disk, cli, fetch, dir }
}

async function connect(accounts: Accounts, token: string, remember?: boolean) {
  const preview = await accounts.run({ action: 'verify-token', token, remember })
  if (preview.kind !== 'preview') throw new Error(preview.kind)
  expect(JSON.stringify(preview)).not.toContain('sentinel')
  const result = await accounts.run({ action: 'confirm', preview: preview.next.version })
  expect(result.kind).toBe('accounts')
  expect(JSON.stringify(result)).not.toContain('sentinel')
  return preview.next
}

it('preserves locked ciphertext and rotates the key after unlock', async () => {
  const { accounts, storage, restart, disk, cli } = await fixture()
  const saved = await connect(accounts, classic)
  expect(storage.encryptStringAsync).toHaveBeenCalledTimes(1)
  const before = await disk()
  expect(before).not.toContain('sentinel')
  const restored = restart()
  expect(await restored.run({ action: 'list' })).toEqual({ kind: 'accounts', accounts: [saved] })
  expect(storage.decryptStringAsync).not.toHaveBeenCalled()
  storage.decryptStringAsync.mockRejectedValueOnce(new Error(classic))
  expect(await restored.run({ action: 'recheck', version: saved.version })).toEqual({
    kind: 'storage-unavailable',
  })
  const locked = await restored.run({ action: 'list' })
  if (locked.kind !== 'accounts') throw new Error(locked.kind)
  expect(locked.accounts[0]!.state).toBe('locked')
  expect(JSON.parse(await disk())[0].ciphertext).toBe(JSON.parse(before)[0].ciphertext)
  storage.decryptStringAsync.mockResolvedValueOnce({ result: classic, shouldReEncrypt: true })
  expect(
    await restored.run({ action: 'recheck', version: locked.accounts[0]!.version }),
  ).toMatchObject({ accounts: [{ state: 'connected' }] })
  expect(JSON.parse(await disk())[0].ciphertext).not.toBe(JSON.parse(before)[0].ciphertext)
  expect(cli).not.toHaveBeenCalled()
})

it('previews access loss and leaves the existing connection intact until confirmation', async () => {
  const { accounts, storage, api, disk } = await fixture()
  const old = await connect(accounts, classic)
  const before = await disk()
  const input = { action: 'verify-token', token: fine, replacing: old.version } as const
  const preview = await accounts.run(input)
  if (preview.kind !== 'preview') throw new Error(preview.kind)
  expect(preview).toMatchObject({
    previous: { notifications: 'eligible' },
    next: { notifications: 'unavailable' },
    liveEvents: 'unavailable',
    repositories: 'unknown',
    review: 'unknown',
  })
  await accounts.run({ action: 'cancel' })
  expect(await accounts.run({ action: 'confirm', preview: preview.next.version })).toEqual({
    kind: 'stale',
  })
  api.status = 401
  expect(await accounts.run(input)).toEqual({ kind: 'rejected' })
  api.status = 200
  api.id = 2
  expect(await accounts.run(input)).toEqual({ kind: 'wrong-account' })
  api.id = 1
  storage.isAsyncEncryptionAvailable.mockResolvedValue(false)
  expect(await accounts.run(input)).toEqual({ kind: 'storage-unavailable' })
  expect(await disk()).toBe(before)
  const session = await connect(accounts, fine, false)
  expect(await disk()).toBe('[]')
  const cli = await accounts.run({
    action: 'verify-cli',
    login: 'reader',
    replacing: session.version,
  })
  if (cli.kind !== 'preview') throw new Error(cli.kind)
  expect(await accounts.run({ action: 'confirm', preview: cli.next.version })).toMatchObject({
    accounts: [cli.next],
  })
  const replaced = await connect(accounts, classic, false)
  expect(await accounts.run({ action: 'list' })).toEqual({ kind: 'accounts', accounts: [replaced] })
})

it('pauses a rejected token across restarts without retrying or switching accounts', async () => {
  const { accounts, api, fetch, restart } = await fixture()
  const original = await connect(accounts, classic)
  api.status = 403
  expect(await accounts.readStatus(original.version, target)).toMatchObject({
    error: { code: 'forbidden' },
  })
  api.status = 401
  fetch.mockClear()
  expect(await accounts.readStatus(original.version, target)).toMatchObject({
    error: { code: 'unauthorized' },
  })
  expect(fetch).toHaveBeenCalledTimes(1)
  const restored = restart()
  expect(await restored.run({ action: 'list' })).toMatchObject({
    accounts: [{ id: 1, state: 'paused' }],
  })
  expect(await restored.readStatus(original.version, target)).toBeUndefined()
  api.status = 200
  api.id = 2
  expect(await restored.run({ action: 'verify-token', token: fine, remember: false })).toEqual({
    kind: 'wrong-account',
  })
  api.id = 1
  const replacement = await connect(restored, classic)
  expect(
    await restored.run({ action: 'remove', version: original.version, confirmed: true }),
  ).toEqual({ kind: 'stale' })
  expect(
    await restored.run({ action: 'remove', version: replacement.version, confirmed: true }),
  ).toEqual({ kind: 'accounts', accounts: [] })
  expect(await restart().run({ action: 'list' })).toEqual({ kind: 'accounts', accounts: [] })
})

it('blocks reads after failed removal and allows cleanup to be retried', async () => {
  const { accounts, dir, disk, restart } = await fixture()
  const { version } = await connect(accounts, classic)
  const remove = () => accounts.run({ action: 'remove', version, confirmed: true })
  await rename(dir, dir + '-moved')
  try {
    const pending = accounts.drain()
    const removal = remove()
    expect(await pending).toEqual({ deactivationNotSaved: true })
    expect(await removal).toEqual({ kind: 'deactivation-not-saved' })
    expect(await accounts.run({ action: 'list' })).toMatchObject({
      accounts: [{ state: 'removing' }],
      deactivationNotSaved: true,
    })
    expect(await accounts.run({ action: 'verify-token', token: classic })).toEqual({
      kind: 'deactivation-not-saved',
    })
    expect(await accounts.readStatus(version, target)).toBeUndefined()
  } finally {
    await rename(dir + '-moved', dir)
  }
  expect(await restart().run({ action: 'list' })).toMatchObject({
    accounts: [{ state: 'connected' }],
  })
  expect(await remove()).toEqual({ kind: 'accounts', accounts: [] })
  expect(await accounts.drain()).toEqual({ deactivationNotSaved: false })
  expect(await disk()).toBe('[]')
})

it('ignores a late 401 after replacing a token and a late success after removal', async () => {
  const { accounts, fetch } = await fixture()
  let active = await connect(accounts, classic)
  for (const replace of [true, false]) {
    let resolve!: (response: Response) => void
    const delayed = new Promise<Response>((done) => {
      resolve = done
    })
    fetch.mockClear().mockReturnValueOnce(delayed)
    const pending = accounts.readStatus(active.version, target)
    await vi.waitFor(() => expect(fetch).toHaveBeenCalled())
    if (replace) active = await connect(accounts, fine)
    else await accounts.run({ action: 'remove', version: active.version, confirmed: true })
    resolve(replace ? new Response(null, { status: 401 }) : Response.json({}))
    expect(await pending).toBeUndefined()
    expect(await accounts.run({ action: 'list' })).toEqual({
      kind: 'accounts',
      accounts: replace ? [active] : [],
    })
  }
})

it('keeps a committed deactivation across restart when final cleanup fails', async () => {
  const { accounts, restart } = await fixture()
  const { version } = await connect(accounts, classic)
  const write = vi.mocked(atomic.default)
  const original = write.getMockImplementation()!
  write.mockImplementationOnce(original).mockRejectedValueOnce(new Error('write failed'))
  expect(await accounts.run({ action: 'remove', version, confirmed: true })).toEqual({
    kind: 'cleanup-incomplete',
  })
  const restored = restart()
  expect(await restored.run({ action: 'list' })).toMatchObject({
    accounts: [{ state: 'removing' }],
  })
  expect(await restored.readStatus(version, target)).toBeUndefined()
  write.mockRejectedValueOnce(new Error('retry failed'))
  expect(await restored.run({ action: 'remove', version, confirmed: true })).toEqual({
    kind: 'cleanup-incomplete',
  })
  expect(await restored.run({ action: 'remove', version, confirmed: true })).toEqual({
    kind: 'accounts',
    accounts: [],
  })
})

it('does not prompt for session access after cancellation during encryption', async () => {
  const { accounts, storage } = await fixture()
  let reject!: (error: Error) => void
  storage.encryptStringAsync.mockImplementationOnce(
    () =>
      new Promise((_, fail) => {
        reject = fail
      }),
  )
  const pending = accounts.run({ action: 'verify-token', token: classic })
  await vi.waitFor(() => expect(storage.encryptStringAsync).toHaveBeenCalled())
  await accounts.run({ action: 'cancel' })
  reject(new Error('locked'))
  expect(await pending).toEqual({ kind: 'stale' })
})

it('reports when a rejected token could only be paused for this process', async () => {
  const { accounts, dir, api, restart } = await fixture()
  const { version } = await connect(accounts, classic)
  api.status = 401
  await rename(dir, dir + '-moved')
  try {
    expect(await accounts.run({ action: 'recheck', version })).toEqual({
      kind: 'deactivation-not-saved',
    })
    expect(await accounts.run({ action: 'list' })).toMatchObject({
      accounts: [{ state: 'paused' }],
      deactivationNotSaved: true,
    })
    expect(await accounts.drain()).toEqual({ deactivationNotSaved: true })
  } finally {
    await rename(dir + '-moved', dir)
  }
  expect(await restart().run({ action: 'list' })).toMatchObject({
    accounts: [{ state: 'connected' }],
  })
})

it.each([true, false])(
  'warns about a nonpersistent pause during a status read, restored=%s',
  async (restored) => {
    const { accounts, dir, api, restart } = await fixture()
    const { version } = await connect(accounts, classic)
    const reader = restored ? restart() : accounts
    await reader.run({ action: 'list' })
    api.status = 401
    await rename(dir, dir + '-moved')
    try {
      await expect(reader.readStatus(version, target)).rejects.toThrow(
        'Account paused only until restart.',
      )
      expect(await reader.readStatus(version, target)).toBeUndefined()
    } finally {
      await rename(dir + '-moved', dir)
    }
  },
)

it.each(['keep', 'remove', 'replace'])(
  'checks the binding after a delayed 403 (%s)',
  async (action) => {
    const { accounts, fetch } = await fixture()
    const { version } = await connect(accounts, classic)
    let finish!: (response: Response) => void
    fetch.mockClear().mockReturnValueOnce(
      new Promise((resolve) => {
        finish = resolve
      }),
    )
    const pending = accounts.run({ action: 'recheck', version })
    await vi.waitFor(() => expect(fetch).toHaveBeenCalled())
    if (action === 'remove')
      expect(await accounts.run({ action: 'remove', version, confirmed: true })).toEqual({
        kind: 'accounts',
        accounts: [],
      })
    if (action === 'replace') await connect(accounts, fine)
    finish(new Response(null, { status: 403 }))
    expect(await pending).toEqual({ kind: action === 'keep' ? 'unavailable' : 'stale' })
  },
)

it('connects, replaces and pauses session tokens without writing an account file', async () => {
  const { accounts, api, restart, disk, storage } = await fixture()
  await connect(accounts, classic, false)
  const { version } = await connect(accounts, fine, false)
  api.status = 401
  expect(await accounts.run({ action: 'recheck', version })).toMatchObject({
    kind: 'accounts',
    accounts: [{ state: 'paused', sessionOnly: true }],
  })
  expect(storage.encryptStringAsync).not.toHaveBeenCalled()
  await expect(disk()).rejects.toMatchObject({ code: 'ENOENT' })
  expect(await restart().run({ action: 'list' })).toEqual({ kind: 'accounts', accounts: [] })
})

it('persists a pause only for a rejected credential during a destination check', async () => {
  const { accounts, api, restart } = await fixture()
  const original = await connect(accounts, classic, true)
  for (const status of [404, 401]) {
    api.status = status
    expect(await accounts.destination(original.version, 'example/calendar')).toBeUndefined()
    expect(await restart().run({ action: 'list' })).toMatchObject({
      accounts: [{ state: status === 401 ? 'paused' : 'connected' }],
    })
  }
})
