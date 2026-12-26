import { mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { expect, it, onTestFinished, vi } from 'vitest'
import { parseRecord, resolveInventory } from '@kiroku/records'
import { gitSnapshotStore } from '@kiroku/records/git'
import { targetResolver, type SyncResult } from '@kiroku/github-sync'
import type { SyncGrants } from '../shared/sync'
import type { ActiveCollection } from './collection'
import { SyncQueue } from './sync-queue'
import { RecordsSync } from './sync'

vi.mock('./source', () => ({ verifyRoot: async () => {} }))
vi.mock('@kiroku/records/git', () => ({
  destinationScope: async () => ({ destination: 'no-remote', key: 'local' }),
  gitSnapshotStore: vi.fn(),
}))

const url = 'https://github.com/example/calendar/pull/42'
const minute = 60000

const issue = 'https://github.com/example/calendar/issues/2'
async function setup(reference = false) {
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
      ...(reference ? ['- **Delivery** `reference` `external` [background](' + issue + ')'] : []),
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
  const preflight = vi.fn()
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
      preflight()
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
  const readBatch = vi.fn(
    async (
      _version: string,
      _targets: readonly string[],
      _shared?: boolean,
      _signal?: AbortSignal,
    ): Promise<SyncResult[]> => [merged],
  )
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
    },
  )
  vi.useFakeTimers()
  sync.restore()
  onTestFinished(async () => {
    vi.useRealTimers()
    await sync.drain()
    await rm(profile, { recursive: true, force: true })
  })
  const configure = (frequency: SyncGrants['frequency'], current?: () => boolean) =>
    sync.request(
      active,
      {
        viewId,
        action: 'configure',
        grants: {
          managed: true,
          read: true,
          write: true,
          commit: false,
          frequency,
          privateSources: [],
        },
      },
      current,
    )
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
    id,
    root,
    files,
    preflight,
    retry: () => sync.request(active, { viewId, action: 'retry' }),
    configure,
    status,
    start,
    decide,
    readBatch,
    save,
    merged,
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

it('suspends in-flight and scheduled reads even if the binding remains after disconnect', async () => {
  const { sync, id, readBatch, start, save, merged, status } = await setup()
  let finish!: (results: SyncResult[]) => void
  readBatch.mockReturnValueOnce(
    new Promise((resolve) => {
      finish = resolve
    }),
  )
  await start()
  await vi.advanceTimersByTimeAsync(0)
  sync.suspend(id)
  expect(readBatch.mock.calls[0][3]?.aborted).toBe(true)
  finish([merged])
  await vi.advanceTimersByTimeAsync(30 * minute)
  expect((await status()).grants.read).toBe(false)
  expect(readBatch).toHaveBeenCalledOnce()
  expect(save).not.toHaveBeenCalled()
})

it('retries a scheduled save offline without adding manual references', async () => {
  const { readBatch, preflight, decide, retry, status, files } = await setup(true)
  preflight.mockImplementationOnce(() => {
    throw new Error('conflict')
  })
  await vi.advanceTimersByTimeAsync(15 * minute)
  await decide('confirm')
  expect((await status()).stage).toBe('blocked')
  expect(files.get('app')).toBeNull()
  readBatch.mockRejectedValue(new Error('offline'))
  await retry()
  await vi.advanceTimersByTimeAsync(0)
  await decide('confirm')
  expect(readBatch).toHaveBeenCalledOnce()
  expect(files.get('app')).toContain(url)
  expect((await status()).latestManual).toBeUndefined()
})

it('keeps manual issue lookups on retry after a provider deadline', async () => {
  const { start, readBatch } = await setup(true)
  const limited = {
    ok: false,
    ref: null,
    input: url,
    error: { code: 'rate_limited', retryAt: new Date(Date.now() + minute), message: 'Wait' },
  } as const
  readBatch.mockResolvedValue([limited, { ...limited, input: issue }])
  await start()
  await vi.advanceTimersByTimeAsync(minute)
  expect(readBatch).toHaveBeenCalledTimes(2)
  expect(readBatch).toHaveBeenLastCalledWith(
    expect.any(String),
    expect.arrayContaining([url, issue]),
    true,
    expect.any(AbortSignal),
  )
})

it('binds rechecked merge evidence to the original snapshot until its facts change', async () => {
  const { files, merged, start, readBatch, status } = await setup()
  const entry = {
    state: 'merged',
    observedAt: '2026-01-02T00:00:00.000Z',
    mergedAt: '2026-01-01T00:00:00Z',
  }
  merged.data.mergedAt = new Date(entry.mergedAt)
  const snapshot = () => JSON.stringify({ schemaVersion: 1, targets: { [url]: entry } })
  files.set('app', snapshot())
  await start()
  await vi.advanceTimersByTimeAsync(15 * minute)
  expect(readBatch).toHaveBeenCalledOnce()
  expect(files.get('app')).toBe(snapshot())
  expect((await status()).latestChange).toBeUndefined()
  entry.mergedAt = '2025-12-31T00:00:00.000Z'
  files.set('app', snapshot())
  await start()
  await vi.advanceTimersByTimeAsync(0)
  expect(readBatch).toHaveBeenCalledTimes(2)
})

it.each([true, false])(
  'preserves first approval only on a move of the same copy (%s)',
  async (same) => {
    const { root, configure, start, decide, status, files } = await setup()
    await start()
    await vi.advanceTimersByTimeAsync(0)
    await decide('confirm')
    root.path += '-moved'
    if (!same) root.identity = 'clone'
    await configure('15')
    files.set('app', null)
    await start()
    await vi.advanceTimersByTimeAsync(0)
    expect((await status()).stage).toBe(same ? 'idle' : 'preview')
  },
)

it('does not resume a cancelled manual preview when the rate limit expires', async () => {
  const { start, readBatch, merged, decide, status } = await setup(true)
  readBatch.mockImplementationOnce(async (_, targets) =>
    targets.map((input) =>
      input === url
        ? merged
        : {
            ok: false,
            ref: null,
            input,
            error: {
              code: 'rate_limited',
              retryAt: new Date(Date.now() + minute),
              message: 'Wait',
            },
          },
    ),
  )
  await start()
  await vi.advanceTimersByTimeAsync(0)
  await decide('cancel')
  await vi.advanceTimersByTimeAsync(minute)
  expect((await status()).stage).toBe('idle')
  expect(readBatch).toHaveBeenCalledOnce()
  await vi.advanceTimersByTimeAsync(14 * minute)
  expect(readBatch.mock.calls[1][1]).toEqual([url])
})

it('rejects an old view that finishes configuring after disconnect', async () => {
  const { configure, sync, id, readBatch } = await setup()
  let current = true
  const saving = configure('5', () => current)
  current = false
  sync.suspend(id)
  await expect(saving).rejects.toThrow('access-changed')
  await vi.advanceTimersByTimeAsync(15 * minute)
  expect(readBatch).not.toHaveBeenCalled()
})

it('requires a fresh lookup if another writer changes a blocked snapshot', async () => {
  const { start, preflight, files, decide, retry, readBatch } = await setup()
  preflight.mockImplementationOnce(() => {
    throw new Error('conflict')
  })
  await start()
  await vi.advanceTimersByTimeAsync(0)
  await decide('confirm')
  files.set(
    'app',
    JSON.stringify({
      schemaVersion: 1,
      targets: { [url]: { state: 'open', isDraft: false, observedAt: '2026-01-01T00:00:00Z' } },
    }),
  )
  await retry()
  await vi.advanceTimersByTimeAsync(0)
  expect(readBatch).toHaveBeenCalledTimes(2)
})
