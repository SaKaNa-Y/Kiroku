import { mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { expect, it, onTestFinished, vi } from 'vitest'
import { parseRecord, resolveInventory } from '@kiroku/records'
import { destinationScope, gitSnapshotStore } from '@kiroku/records/git'
import { targetResolver, type SyncResult } from '@kiroku/github-sync'
import type { SyncGrants } from '../shared/sync'
import type { ActiveCollection } from './collection'
import { SyncQueue } from './sync-queue'
import { RecordsSync } from './sync'

vi.mock('./archive', () => ({ archiveAfterSave: async () => undefined }))
vi.mock('./source', () => ({ verifyRoot: async () => {} }))
vi.mock('@kiroku/records/git', () => ({
  archiveBase: async () => ({ head: 'base', branch: 'main' }),
  destinationScope: vi.fn(async () => ({ destination: 'no-remote', key: 'local' })),
  gitSnapshotStore: vi.fn(),
}))

const url = 'https://github.com/example/calendar/pull/42'
const minute = 60000

async function setup() {
  const profile = await mkdtemp(join(tmpdir(), 'kiroku-schedule-'))
  const id = crypto.randomUUID()
  const viewId = crypto.randomUUID()
  const root = { path: join(profile, 'calendar'), identity: 'fixture' }
  const sourceId = 'calendar'
  const record = parseRecord({
    recordRef: crypto.randomUUID(),
    number: '001',
    directory: 'findings',
    text: [
      '# Date label',
      '## Current summary',
      '- **ID** `' + crypto.randomUUID() + '`',
      '- **Assessment** `confirmed` Label.',
      '- **Next action** `after-merge` Check [the label](' + url + ').',
    ].join('\n'),
  })
  const inventory = resolveInventory(sourceId, [{ projectId: 'app', records: [record] }])
  const view = {
    viewId,
    connectionId: id,
    collection: { sourceId, label: 'Calendar' },
    projects: [{ projectId: 'app', path: 'app', label: 'App', recordCount: 1 }],
    report: { root: 'calendar', diagnostics: [], ignored: [] },
  }
  const active: ActiveCollection = {
    root,
    view,
    files: new Map(),
    manifestDigest: 'digest',
    inventory,
  }
  const files = new Map<string, string | null>([['app', null]])
  const save = vi.fn()
  vi.mocked(gitSnapshotStore).mockImplementation((host) => ({
    load: async () => ({
      ...view,
      inventory,
      files,
      revision: 'base',
      writable: new Set(['app']),
      ...(await host.access()),
    }),
    save: async (_, changes, verified) => {
      for (const change of changes) files.set(change.projectId, change.after)
      save(changes)
      await host.complete(changes, verified)
      return true
    },
  }))
  let version = crypto.randomUUID()
  const ref = targetResolver()(url)
  if (ref?.kind !== 'pull_request') throw new Error('Invalid fixture')
  const merged: SyncResult = {
    ok: true,
    input: url,
    ref: { ...ref, kind: ref.kind },
    data: {
      url,
      state: 'merged',
      isDraft: false,
      title: 'Dates',
      checkedAt: new Date(),
      updatedAt: new Date(),
      mergedAt: new Date(),
      visibility: 'public',
    },
  }
  const readBatch = vi.fn(async (): Promise<SyncResult[]> => [merged])
  const destination = vi.fn(async (_version: string, _repo: string, _signal?: AbortSignal) => ({
    id: 123,
    visibility: 'private' as const,
  }))
  const sync = new RecordsSync(
    profile,
    { find: async () => ({ id, sourceId, ...root, cacheKey: id }) },
    {
      run: async () => ({
        kind: 'accounts',
        accounts: [
          {
            host: 'github.com',
            id: 1,
            login: 'calendar',
            method: 'cli',
            version,
            state: 'connected',
            notifications: 'unknown',
          },
        ],
      }),
      readBatch,
      destination,
    },
  )
  vi.useFakeTimers()
  sync.restore()
  onTestFinished(async () => {
    vi.useRealTimers()
    await sync.drain()
    await rm(profile, { recursive: true, force: true })
  })
  const configure = (frequency: SyncGrants['frequency'], overrides: Partial<SyncGrants> = {}) =>
    sync.request(active, {
      viewId,
      action: 'configure',
      grants: {
        managed: true,
        read: true,
        write: true,
        commit: false,
        frequency,
        privateSources: [],
        ...overrides,
      },
    })
  const status = () => sync.request(active, { viewId, action: 'status' })
  const start = () => sync.request(active, { viewId, action: 'start' })
  const decide = async (action: 'confirm' | 'cancel') => {
    const { preview } = await status()
    if (!preview) throw new Error('Expected a first preview.')
    await sync.request(active, { viewId, action, preview: preview.id })
    await vi.advanceTimersByTimeAsync(0)
  }
  await configure('15')
  return {
    sync,
    configure,
    status,
    start,
    decide,
    readBatch,
    destination,
    save,
    merged,
    archive: () => sync.request(active, { viewId, action: 'archive' }),
    rotate: () => {
      version = crypto.randomUUID()
    },
  }
}

it('drains during a lookup without waiting for a future preview and resumes scheduling after a cancelled quit', async () => {
  const { sync, start, status, readBatch, save, merged } = await setup()
  let release!: (results: SyncResult[]) => void
  const pending = new Promise<SyncResult[]>((resolve) => {
    release = resolve
  })
  readBatch.mockReturnValueOnce(pending)
  await start()
  await vi.advanceTimersByTimeAsync(0)
  expect(readBatch).toHaveBeenCalledOnce()
  const stopped = sync.drain()
  release([merged])
  await stopped
  expect(save).not.toHaveBeenCalled()
  sync.resume()
  expect((await status()).preview).toBeUndefined()
  await vi.advanceTimersByTimeAsync(15 * minute)
  expect(readBatch).toHaveBeenCalledTimes(2)
  expect((await status()).stage).toBe('preview')
})

it('does not publish a successful manual round after the owner cancels a preview', async () => {
  const { start, status, decide, save } = await setup()
  await start()
  await vi.advanceTimersByTimeAsync(0)
  await decide('cancel')
  expect(await status()).toMatchObject({ stage: 'idle', pending: 0 })
  expect((await status()).latestManual).toBeUndefined()
  expect(save).not.toHaveBeenCalled()
})

it('keeps the provider retry deadline when the owner selects a shorter interval', async () => {
  const { start, configure, status, readBatch } = await setup()
  const retryAt = new Date(Date.now() + 30 * minute)
  readBatch.mockResolvedValueOnce([
    { ok: false, ref: null, input: url, error: { code: 'rate_limited', retryAt, message: 'Wait' } },
  ])
  await start()
  await vi.advanceTimersByTimeAsync(0)
  expect((await status()).retryAt).toBe(retryAt.getTime())
  await configure('5')
  await vi.advanceTimersByTimeAsync(30 * minute - 1)
  expect(readBatch).toHaveBeenCalledOnce()
  await vi.advanceTimersByTimeAsync(1)
  expect(readBatch).toHaveBeenCalledTimes(2)
})

it('keeps verified merges across a frequency change without repeating the lookup', async () => {
  const { start, configure, status, readBatch, decide } = await setup()
  await start()
  await vi.advanceTimersByTimeAsync(0)
  await decide('confirm')
  const latest = (await status()).latestChange
  expect(latest?.changed).toBe(1)
  await configure('5')
  await vi.advanceTimersByTimeAsync(5 * minute)
  expect(readBatch).toHaveBeenCalledOnce()
  expect((await status()).checked).toBe(0)
  expect((await status()).latestChange).toEqual(latest)
})

it('drops an outstanding preview when a new account takes over', async () => {
  const { start, status, rotate, configure, save } = await setup()
  await start()
  await vi.advanceTimersByTimeAsync(0)
  expect((await status()).preview).toBeDefined()
  rotate()
  expect((await status()).preview).toBeUndefined()
  expect((await configure('off')).grants.read).toBe(true)
  expect(save).not.toHaveBeenCalled()
})

it('pauses scheduled checks and refuses unsaved permissions after storage failures', async () => {
  const { status, configure, readBatch } = await setup()
  const put = vi.spyOn(SyncQueue.prototype, 'put').mockImplementation(() => {
    throw new Error('full')
  })
  onTestFinished(() => {
    put.mockRestore()
  })
  await vi.advanceTimersByTimeAsync(15 * minute)
  expect((await status()).stage).toBe('blocked')
  expect((await configure('5')).grants.read).toBe(false)
  put.mockRestore()
  await vi.advanceTimersByTimeAsync(15 * minute)
  expect(readBatch).not.toHaveBeenCalled()
})

it('revokes access and closes pending previews on sign-out without a status poll', async () => {
  const { sync, start, status, save } = await setup()
  await start()
  await vi.advanceTimersByTimeAsync(0)
  expect((await status()).preview).toBeDefined()
  sync.accountChanged()
  await sync.drain()
  sync.resume()
  expect((await status()).grants.read).toBe(false)
  expect(save).not.toHaveBeenCalled()
})

it('bounds automatic retries for transient failures and keeps manual-only sync off', async () => {
  const { configure, start, status, readBatch } = await setup()
  readBatch.mockResolvedValue([
    { ok: false, ref: null, input: url, error: { code: 'network_error', message: 'Offline' } },
  ])
  await configure('off')
  await start()
  await vi.advanceTimersByTimeAsync(30 * minute)
  expect(readBatch).toHaveBeenCalledOnce()
  await configure('auto')
  await vi.advanceTimersByTimeAsync(2 * minute)
  for (const seconds of [5, 15, 30, 60, 300]) {
    expect((await status()).retryAt).toBe(Date.now() + seconds * 1000)
    await vi.advanceTimersByTimeAsync(seconds * 1000)
  }
  expect((await status()).stage).toBe('blocked')
  await vi.advanceTimersByTimeAsync(30 * minute)
  expect(readBatch).toHaveBeenCalledTimes(7)
})

it('keeps a private merge reminder local without permission to save its status', async () => {
  const { start, status, readBatch, merged } = await setup()
  readBatch.mockResolvedValueOnce([{ ...merged, data: { ...merged.data, visibility: 'private' } }])
  await start()
  await vi.advanceTimersByTimeAsync(0)
  const response = await status()
  expect(response.problems).toContainEqual(expect.objectContaining({ reason: 'local-only' }))
  expect(response.reminders).toMatchObject([{ title: 'Date label', closed: false }])
  expect(response.latestChange).toBeUndefined()
})

it('removes private sources when read permission is revoked without another lookup', async () => {
  const { configure, readBatch, start, decide } = await setup()
  await start()
  await vi.advanceTimersByTimeAsync(0)
  await decide('confirm')
  const sources = ['https://github.com/example/calendar']
  expect((await configure('5', { privateSources: sources })).grants.privateSources).toEqual(sources)
  const state = await configure('off', { read: false, privateSources: sources })
  expect(state.grants.privateSources).toEqual([])
  await vi.advanceTimersByTimeAsync(15 * minute)
  expect(readBatch).toHaveBeenCalledOnce()
})
it('pauses writes on a private to public change even after a failed visibility check', async () => {
  const { configure, start, status, decide } = await setup()
  await configure('off', { verifyRemote: true })
  const scope = vi.mocked(destinationScope)
  onTestFinished(() => {
    scope.mockResolvedValue({ key: 'local', destination: 'no-remote', proof: undefined })
  })
  scope.mockResolvedValue({ key: 'remote', destination: 'private', proof: '[123]' })
  await start()
  await vi.advanceTimersByTimeAsync(0)
  await decide('confirm')
  scope.mockResolvedValue({ key: 'remote', destination: 'unknown', proof: undefined })
  await start()
  await vi.advanceTimersByTimeAsync(0)
  scope.mockResolvedValue({ key: 'remote', destination: 'public', proof: undefined })
  await start()
  await vi.advanceTimersByTimeAsync(0)
  expect(await status()).toMatchObject({
    grants: { write: false },
    problems: [{ reason: 'exposure' }],
  })
})

it('stops checking further push destinations when access is revoked during wake', async () => {
  const { sync, configure, start, decide, destination } = await setup()
  await configure('off', { verifyRemote: true })
  await start()
  await vi.advanceTimersByTimeAsync(0)
  await decide('confirm')
  let release!: () => void
  const wait = new Promise<void>((resolve) => {
    release = resolve
  })
  destination.mockImplementationOnce(async () => {
    await wait
    return { id: 123, visibility: 'private' }
  })
  vi.mocked(destinationScope).mockImplementationOnce(async (_root, lookup) => {
    await lookup!('example/one')
    await lookup!('example/two')
    return { key: 'local', destination: 'private', proof: '[123,456]' }
  })
  sync.wake()
  await vi.advanceTimersByTimeAsync(0)
  expect(destination).toHaveBeenCalledOnce()
  await configure('off', { read: false })
  expect(destination.mock.calls[0][2]?.aborted).toBe(true)
  release()
  await vi.advanceTimersByTimeAsync(0)
  expect(destination).toHaveBeenCalledOnce()
})

it('keeps unresolved reads visible after a local archive check finds no work', async () => {
  const { configure, start, status, readBatch, merged, decide, archive } = await setup()
  readBatch.mockResolvedValueOnce([
    { ...merged, data: { ...merged.data, state: 'open', mergedAt: undefined } },
  ])
  await start()
  await vi.advanceTimersByTimeAsync(0)
  await decide('confirm')
  await configure('off', { commit: true, archive: true })
  readBatch.mockResolvedValueOnce([{ ...merged, data: { ...merged.data, visibility: 'private' } }])
  await start()
  await vi.advanceTimersByTimeAsync(0)
  const { problems } = await status()
  expect(problems).toContainEqual(expect.objectContaining({ reason: 'local-only' }))
  await archive()
  await vi.advanceTimersByTimeAsync(0)
  expect(await status()).toMatchObject({ stage: 'idle', evaluated: true, problems })
  expect(readBatch).toHaveBeenCalledTimes(2)
})
