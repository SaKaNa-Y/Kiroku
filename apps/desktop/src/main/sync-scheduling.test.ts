import { mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { DatabaseSync } from 'node:sqlite'
import { expect, it, onTestFinished, vi } from 'vitest'
import { acquireSyncLock, SyncBusyError } from '@kiroku/records/sync'
import { parseRecord, resolveInventory } from '@kiroku/records'
import {
  destinationScope,
  archiveVerified,
  inspectArchive,
  gitSnapshotStore,
} from '@kiroku/records/git'
import { targetResolver, type SyncResult } from '@kiroku/github-sync'
import type { SyncGrants } from '../shared/sync'
import type { ActiveCollection } from './collection'
import { SyncQueue } from './sync-queue'
import { reconcile } from './sync-recovery'
import type { GitHubSession } from './github-session'
import { RecordsSync } from './sync'

vi.mock('@kiroku/records/sync', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@kiroku/records/sync')>()),
  acquireSyncLock: vi.fn(async () => async () => {}),
}))
vi.mock('./sync-recovery', () => ({ reconcile: vi.fn() }))
vi.mock('./sync-files', () => ({ applySyncFiles: async () => {} }))
vi.mock('./source', () => ({ verifyRoot: async () => {} }))
vi.mock('@kiroku/records/git', () => ({
  destinationScope: vi.fn(async () => ({ destination: 'no-remote', key: 'local' })),
  exposureReport: vi.fn(async () => ({ files: 3, history: 4, paths: [] })),
  gitSnapshotStore: vi.fn(),
  archiveBase: async () => ({ head: 'retest', branch: 'refs/heads/main' }),
  archiveVerified: vi.fn(),
  inspectArchive: vi.fn(),
}))

const url = 'https://github.com/example/calendar/pull/42'
const minute = 60000

const issue = 'https://github.com/example/calendar/issues/2'
async function setup(reference = false, waits = [url]) {
  const profile = await mkdtemp(join(tmpdir(), 'kiroku-schedule-'))
  const id = crypto.randomUUID()
  const viewId = crypto.randomUUID()
  const root = { path: join(profile, 'calendar'), identity: 'fixture' }
  const roots = new Map<string, typeof root>([[id, root]])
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
      ...waits.map(
        (target) => '- **Next action** `after-merge` Check [the label](' + target + ').',
      ),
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
  const source = { revision: 'base', inventory }
  const preflight = vi.fn()
  const acquired = vi.fn()
  const released = vi.fn()
  const save = vi.fn()
  vi.mocked(gitSnapshotStore).mockImplementation((host) => ({
    load: async () => ({
      ...view,
      ...source,
      files,
      writable: new Set(files.keys()),
      ...(await host.access()),
    }),
    save: async (_, changes, verified) => {
      preflight()
      const commit = (await host.access()).commit && changes.length ? 'status' : undefined
      if (changes.length) await host.beforeWrite?.()
      if (changes.length) {
        acquired()
        try {
          await host.apply('base', commit, changes, 'refs/heads/main', verified, source.inventory)
        } finally {
          released()
        }
      }
      for (const change of changes) files.set(change.projectId, change.after)
      save(changes)
      await host.complete(changes, verified, commit)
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
      _shared?: boolean | 'automatic',
      _signal?: AbortSignal,
    ): Promise<SyncResult[]> => [merged],
  )
  const destination = vi.fn(async (_version: string, _repo: string, _signal?: AbortSignal) => ({
    id: 123,
    visibility: 'private' as const,
  }))
  const backgroundAt = vi.fn(() => 0)
  let onPaused: ((version: string) => void) | undefined
  let onRotated: ((version: string) => void) | undefined
  const graphql = vi.fn<GitHubSession['graphql']>(async () => undefined)
  const create = () =>
    new RecordsSync(
      profile,
      {
        find: async (id) => {
          const copy = roots.get(id)
          return copy && { id, sourceId, ...copy, cacheKey: id }
        },
      },
      {
        session: async (_, _signal, current) =>
          ({ current, graphql, account: { id: 1 } }) as unknown as GitHubSession,
        set onPaused(handler: typeof onPaused) {
          onPaused = handler
        },
        set onRotated(handler: typeof onRotated) {
          onRotated = handler
        },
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
        destination,
        backgroundAt,
        readBatch,
      },
    )
  let sync = create()
  vi.useFakeTimers()
  sync.restore()
  onTestFinished(async () => {
    vi.useRealTimers()
    await sync.drain()
    await rm(profile, { recursive: true, force: true })
  })
  const configure = (
    frequency: SyncGrants['frequency'],
    current?: () => boolean,
    overrides: Partial<SyncGrants> = {},
  ) =>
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
          ...overrides,
        },
      },
      current,
    )
  const status = (previewId?: string) =>
    sync.request(active, { viewId, action: 'status', previewId })
  const start = () => sync.request(active, { viewId, action: 'start' })
  const decide = async (action: 'confirm' | 'cancel') => {
    const { preview } = await status()
    if (!preview) throw new Error('Expected a first preview.')
    await sync.request(active, { viewId, action, preview: preview.id })
    await vi.advanceTimersByTimeAsync(0)
  }
  await configure('15')
  return {
    get sync() {
      return sync
    },
    async addCollection(frequency: SyncGrants['frequency']) {
      const connectionId = crypto.randomUUID()
      const other = { path: join(profile, 'planner'), identity: 'planner' }
      roots.set(connectionId, other)
      const next = { ...view, connectionId, viewId: crypto.randomUUID() }
      const { grants } = await status()
      await sync.request(
        { ...active, root: other, view: next },
        { action: 'configure', viewId: next.viewId, grants: { ...grants, frequency } },
      )
    },
    graphql,
    compare: (correction: string) =>
      sync.request(active, { viewId, action: 'compare', correction }),
    database: join(profile, 'sync.sqlite'),
    queue: new SyncQueue(profile),
    archive: () => sync.request(active, { viewId, action: 'archive' }),
    archiveGrants: (archive: boolean, privateSources: string[] = []) =>
      sync.request(active, {
        viewId,
        action: 'configure',
        grants: {
          managed: true,
          read: true,
          write: true,
          commit: true,
          archive,
          frequency: 'off',
          privateSources,
        },
      }),
    dismiss: (plan: string) => sync.request(active, { viewId, action: 'dismiss', plan }),
    restart: async () => {
      await sync.drain()
      sync = create()
      sync.restore()
      await vi.advanceTimersByTimeAsync(0)
    },
    id,
    root,
    inventory,
    view,
    source,
    files,
    preflight,
    acquired,
    released,
    retry: () => sync.request(active, { viewId, action: 'retry' }),
    configure,
    status,
    start,
    decide,
    destination,
    backgroundAt,
    readBatch,
    save,
    merged,
    renew: () => onRotated?.(version),
    pause: () => {
      const rejected = version
      version = crypto.randomUUID()
      onPaused?.(rejected)
    },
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

it.each([false, true])(
  'retries a scheduled save offline (change interval: %s)',
  async (changeInterval) => {
    const { configure, readBatch, preflight, decide, retry, status, files } = await setup(true)
    preflight.mockImplementationOnce(() => {
      throw new Error('conflict')
    })
    await vi.advanceTimersByTimeAsync(15 * minute)
    await decide('confirm')
    expect((await status()).stage).toBe('blocked')
    expect(files.get('app')).toBeNull()
    if (changeInterval) await configure('5')
    readBatch.mockRejectedValue(new Error('offline'))
    await retry()
    await vi.advanceTimersByTimeAsync(0)
    await decide('confirm')
    expect(readBatch).toHaveBeenCalledOnce()
    expect(files.get('app')).toContain(url)
    expect((await status()).latestManual).toBeUndefined()
  },
)

it('keeps manual issue lookups on retry after a provider deadline', async () => {
  const { start, retry, status, readBatch } = await setup(true)
  const limited = {
    ok: false,
    ref: null,
    input: url,
    error: { code: 'rate_limited', retryAt: new Date(Date.now() + minute), message: 'Wait' },
  } as const
  readBatch.mockResolvedValue([limited, { ...limited, input: issue }])
  await start()
  await vi.advanceTimersByTimeAsync(0)
  expect(await status()).toMatchObject({
    retryScheduled: false,
    retryAt: limited.error.retryAt.getTime(),
  })
  await retry()
  await vi.advanceTimersByTimeAsync(minute)
  expect(readBatch).toHaveBeenCalledOnce()
  await retry()
  await vi.advanceTimersByTimeAsync(0)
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

async function interrupt(frequency: 'off' | '15' = 'off') {
  const test = await setup(true)
  await test.configure(frequency)
  const pull: SyncResult =
    frequency === 'off'
      ? test.merged
      : { ...test.merged, data: { ...test.merged.data, state: 'open', mergedAt: undefined } }
  const retryAt = Date.now() + minute
  test.readBatch.mockImplementationOnce(async (_, targets) =>
    targets.map((input) =>
      input === url
        ? pull
        : {
            ok: false,
            ref: null,
            input,
            error: { code: 'rate_limited', retryAt: new Date(retryAt), message: 'Wait' },
          },
    ),
  )
  await test.start()
  await vi.advanceTimersByTimeAsync(0)
  const snapshots: ReturnType<SyncQueue['all']> = []
  const save = SyncQueue.prototype.put
  const capture = vi.spyOn(SyncQueue.prototype, 'put').mockImplementation(function (
    this: SyncQueue,
    row,
  ) {
    save.call(this, row)
    snapshots.push(this.all()[0])
  })
  try {
    await test.decide('confirm')
  } finally {
    capture.mockRestore()
  }
  const pending = snapshots.find((row) => row.pending)
  if (!pending) throw new Error('Missing plan')
  expect(snapshots.some((row) => row.state.stage === 'saving' && !row.pending)).toBe(false)
  expect(test.queue.all()[0].state.latestChange?.changed).toBe(1)
  test.queue.put(pending)
  return {
    ...test,
    retryAt,
    get sync() {
      return test.sync
    },
  }
}

it('restores a pending write after malformed archive and observation rows', async () => {
  const test = await interrupt()
  const [saved] = test.queue.all()
  test.queue.remove(test.id)
  const db = new DatabaseSync(test.database)
  const archiveDue = { revision: 'status', branch: 'refs/heads/main', targets: [url] }
  try {
    const insert = db.prepare('INSERT INTO sessions(connection, data) VALUES (?, ?)')
    for (const invalid of [
      { archiveDue, state: { ...saved.state, stage: 'idle', problems: [{}] } },
      { archiveDue: { ...archiveDue, targets: null } },
      { observations: { [url]: null } },
      {
        archivePlan: {
          id: crypto.randomUUID(),
          commit: 'archive',
          branch: archiveDue.branch,
          plan: { sourceId: saved.sourceId, revision: 'status', moves: [{}], changes: [] },
        },
      },
      {
        observations: {
          [url]: { visibility: 'public', entry: { state: 'merged', observedAt: 'bad' } },
        },
      },
    ]) {
      const connection = crypto.randomUUID()
      insert.run(
        connection,
        JSON.stringify({ ...saved, pending: undefined, connection, ...invalid }),
      )
    }
  } finally {
    db.close()
  }
  test.queue.put(saved)
  vi.mocked(reconcile).mockResolvedValueOnce('completed')
  await test.restart()
  expect(await test.status()).toMatchObject({ latestChange: { changed: 1 } })
  expect(test.queue.all().map((row) => row.connection)).toEqual([test.id])
})

it('keeps an unseen pending write when the startup read fails and settings change after unlock', async () => {
  const test = await interrupt()
  const [saved] = test.queue.all()
  const db = new DatabaseSync(test.database)
  try {
    db.exec('BEGIN EXCLUSIVE')
    await test.restart()
  } finally {
    db.close()
  }
  const state = await test.configure('5')
  expect(test.queue.all()[0]).toEqual(saved)
  expect(state).toMatchObject({
    stage: 'blocked',
    problems: [{ reason: 'queue' }],
    grants: { read: false },
  })
  vi.mocked(reconcile).mockResolvedValueOnce('completed')
  await test.restart()
  expect(await test.status()).toMatchObject({ latestChange: { changed: 1 } })
})

it('keeps the manual deadline and the saved result through two restarts', async () => {
  const test = await interrupt()
  vi.mocked(reconcile).mockResolvedValueOnce('completed')
  for (let i = 0; i < 2; i++) {
    await test.restart()
    expect(await test.status()).toMatchObject({
      stage: 'waiting',
      pending: 1,
      retryAt: test.retryAt,
      latestChange: { changed: 1 },
    })
    expect(test.queue.all()[0].pending).toBeUndefined()
    expect(test.queue.all()[0].observations[url].entry.state).toBe('merged')
  }
  expect(test.save).toHaveBeenCalledOnce()
  expect(test.readBatch).toHaveBeenCalledOnce()
  await vi.advanceTimersByTimeAsync(minute)
  await test.retry()
  await vi.advanceTimersByTimeAsync(0)
  expect(test.readBatch.mock.calls[1][1]).toEqual([issue])
})

it('keeps automatic checks after recovering a partially successful manual write', async () => {
  const test = await interrupt('15')
  vi.mocked(reconcile).mockResolvedValueOnce('completed')
  await test.restart()
  expect(await test.status()).toMatchObject({ latestChange: { changed: 1 }, retryAt: test.retryAt })
  await vi.advanceTimersByTimeAsync(15 * minute - 1)
  expect(test.readBatch).toHaveBeenCalledOnce()
  await vi.advanceTimersByTimeAsync(1)
  expect(test.readBatch).toHaveBeenCalledTimes(2)
  expect(test.readBatch.mock.calls[1].slice(1, 3)).toEqual([[url], 'automatic'])
})

it('leaves a recovered manual preview open without repeatedly dispatching overdue work', async () => {
  const test = await setup()
  test.released.mockImplementationOnce(() => {
    throw new Error('Interrupted after journaling')
  })
  await test.start()
  await vi.advanceTimersByTimeAsync(0)
  await test.decide('confirm')
  expect(test.queue.all()[0].pending).toBeDefined()
  vi.mocked(reconcile).mockResolvedValueOnce('retry')
  await test.retry()
  await vi.advanceTimersByTimeAsync(0)
  const { preview } = await test.status()
  expect(preview).toBeDefined()
  await vi.advanceTimersByTimeAsync(15 * minute + 1)
  const listener = vi.fn()
  const unsubscribe = test.sync.subscribe(listener)
  await vi.advanceTimersByTimeAsync(20)
  unsubscribe()
  expect((await test.status()).preview?.id).toBe(preview!.id)
  expect(listener).not.toHaveBeenCalled()
  expect(test.readBatch).toHaveBeenCalledOnce()
  await test.decide('confirm')
  expect(test.save).toHaveBeenCalledOnce()
})

it('keeps the untouched plan when Retry is too early', async () => {
  const test = await interrupt()
  test.files.set('app', null)
  vi.mocked(reconcile).mockResolvedValue('retry')
  await test.restart()
  await test.retry()
  await vi.advanceTimersByTimeAsync(0)
  expect(await test.status()).toMatchObject({ stage: 'waiting', pending: 1, retryAt: test.retryAt })
  expect(test.queue.all()[0].pending).toBeDefined()
  await vi.advanceTimersByTimeAsync(minute)
  expect(test.readBatch).toHaveBeenCalledOnce()
  await test.retry()
  await vi.advanceTimersByTimeAsync(0)
  expect(test.readBatch).toHaveBeenCalledTimes(2)
  expect(test.readBatch.mock.calls[1][1]).toEqual([issue])
})

it('requires explicit dismissal of the old plan and new grants after signing in again', async () => {
  const test = await interrupt()
  vi.mocked(reconcile).mockResolvedValue('blocked')
  await test.restart()
  test.sync.accountChanged()
  test.rotate()
  await test.restart()
  const blocked = await test.configure('off')
  expect(blocked.grants.read).toBe(false)
  expect(blocked.pending).toBe(1)
  expect(test.queue.all()[0].unsaved).toBeUndefined()
  await expect(test.dismiss(crypto.randomUUID())).rejects.toThrow('access-changed')
  expect((await test.dismiss(blocked.dismissible!)).grants.read).toBe(false)
  expect(test.queue.all()).toHaveLength(0)
  expect((await test.configure('off')).grants.read).toBe(true)
  expect(test.queue.all()[0].confirmed).toBe(false)
  expect(test.save).toHaveBeenCalledOnce()
})

it('keeps a paused background batch until explicit retry and reuses its offline result', async () => {
  const test = await interrupt()
  const [row] = test.queue.all()
  row.manual = false
  row.state.retryAt = undefined
  row.accountRetryAt = undefined
  test.queue.put(row)
  test.files.set('app', null)
  vi.mocked(reconcile).mockResolvedValue('retry')
  await test.restart()
  expect((await test.status()).stage).toBe('blocked')
  expect(test.queue.all()[0].pending).toBeDefined()
  test.readBatch.mockRejectedValue(new Error('offline'))
  await test.retry()
  await vi.advanceTimersByTimeAsync(0)
  expect((await test.status()).stage).toBe('preview')
  await test.decide('confirm')
  expect(test.files.get('app')).toContain(url)
  expect(test.readBatch).toHaveBeenCalledOnce()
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
  expect(await status()).toMatchObject({
    stage: 'waiting',
    retryAt: Date.now() + 2 * minute,
    problems: [{ url, reason: 'network_error' }],
  })
  await configure('off')
  await configure('auto')
  await vi.advanceTimersByTimeAsync(2 * minute)
  expect((await status()).retryAt).toBe(Date.now() + 2 * minute)
  await vi.advanceTimersByTimeAsync(28 * minute)
  expect(readBatch).toHaveBeenCalledTimes(22)
})

it('keeps the later network deadline when applying settings during a provider wait', async () => {
  const test = await setup(false, [url, url + '1'])
  test.readBatch.mockImplementation(async (_, targets) =>
    targets.map((input) => ({
      ok: false,
      input,
      ref: null,
      error:
        input === url
          ? { code: 'network_error', message: 'Offline' }
          : { code: 'rate_limited', message: 'Wait', retryAt: new Date(Date.now() + 1000) },
    })),
  )
  await test.configure('auto')
  await vi.advanceTimersByTimeAsync(2 * minute)
  expect(test.readBatch.mock.calls[0][1]).toHaveLength(2)
  await test.configure('auto')
  expect((await test.status()).retryAt).toBe(Date.now() + 5000)
  await vi.advanceTimersByTimeAsync(4999)
  expect(test.readBatch).toHaveBeenCalledOnce()
  await vi.advanceTimersByTimeAsync(1)
  expect(test.readBatch).toHaveBeenCalledTimes(2)
})

it.each([false, true])(
  'restores the account deadline before another collection reads (disconnect first: %s)',
  async (disconnect) => {
    const test = await setup()
    await test.configure('auto')
    await test.addCollection('5')
    const retryAt = new Date(Date.now() + 22 * minute)
    test.readBatch.mockResolvedValueOnce([
      {
        ok: false,
        input: url,
        ref: null,
        error: { code: 'rate_limited', message: 'Wait', retryAt },
      },
    ])
    await vi.advanceTimersByTimeAsync(2 * minute)
    expect(test.readBatch).toHaveBeenCalledOnce()
    if (disconnect) test.sync.disconnect(test.id)
    await test.restart()
    await vi.advanceTimersByTimeAsync(20 * minute - 1)
    expect(test.readBatch).toHaveBeenCalledOnce()
    await vi.advanceTimersByTimeAsync(1)
    expect(test.readBatch).toHaveBeenCalledTimes(disconnect ? 2 : 3)
  },
)

it.each(['auto', '5'] as const)(
  'rechecks the account allowance before dispatch on %s',
  async (frequency) => {
    const { configure, backgroundAt, readBatch, start, decide } = await setup()
    await configure('off')
    await start()
    await vi.advanceTimersByTimeAsync(0)
    await decide('cancel')
    backgroundAt.mockReturnValue(Date.now() + 12 * minute)
    await configure(frequency)
    await vi.advanceTimersByTimeAsync(5 * minute)
    expect(readBatch).toHaveBeenCalledOnce()
    // Another collection spends the rest of the allowance.
    backgroundAt.mockReturnValue(Date.now() + 20 * minute)
    await vi.advanceTimersByTimeAsync(20 * minute - 1)
    expect(readBatch).toHaveBeenCalledOnce()
    await vi.advanceTimersByTimeAsync(1)
    expect(readBatch).toHaveBeenCalledTimes(2)
    expect(readBatch.mock.calls[1][2]).toBe('automatic')
  },
)

it('shows the actual automatic retry and allows a manual read after switching off', async () => {
  const { configure, backgroundAt, readBatch, start, status } = await setup()
  await configure('auto')
  readBatch.mockResolvedValue([
    { ok: false, ref: null, input: url, error: { code: 'network_error', message: 'Offline' } },
  ])
  await vi.advanceTimersByTimeAsync(2 * minute)
  const next = Date.now() + 12 * minute
  backgroundAt.mockReturnValue(next)
  expect(await status()).toMatchObject({ retryAt: next, retryScheduled: true })
  await vi.advanceTimersByTimeAsync(12 * minute - 1)
  expect(readBatch).toHaveBeenCalledOnce()
  await vi.advanceTimersByTimeAsync(1)
  expect(readBatch).toHaveBeenCalledTimes(2)
  expect(await configure('off')).toMatchObject({ stage: 'idle', pending: 0 })
  await start()
  await vi.advanceTimersByTimeAsync(0)
  expect(readBatch).toHaveBeenCalledTimes(3)
})

it('uses the provider backoff for secondary limits', async () => {
  const { configure, readBatch, retry, status } = await setup()
  let attempts = 0
  readBatch.mockImplementation(async () => [
    {
      ok: false,
      ref: null,
      input: url,
      error: {
        code: 'rate_limited',
        message: 'Wait',
        retryAt: new Date(Date.now() + ++attempts * minute),
      },
    },
  ])
  await configure('auto')
  await vi.advanceTimersByTimeAsync(2 * minute)
  expect((await status()).retryAt).toBe(Date.now() + minute)
  await retry()
  await vi.advanceTimersByTimeAsync(minute - 1)
  expect(readBatch).toHaveBeenCalledOnce()
  await vi.advanceTimersByTimeAsync(1)
  expect(readBatch).toHaveBeenCalledTimes(2)
  expect((await status()).retryAt).toBe(Date.now() + 2 * minute)
})

it('respects repeated provider deadlines and keeps the final deadline on explicit retry', async () => {
  const { configure, readBatch, retry, status, restart } = await setup()
  readBatch.mockImplementation(async () => [
    {
      ok: false,
      ref: null,
      input: url,
      error: { code: 'rate_limited', message: 'Wait', retryAt: new Date(Date.now() + minute) },
    },
  ])
  await configure('auto')
  await vi.advanceTimersByTimeAsync(4 * minute)
  await restart()
  await vi.advanceTimersByTimeAsync(3 * minute)
  expect(await status()).toMatchObject({
    stage: 'waiting',
    problems: [{ url, reason: 'rate_limited' }],
  })
  expect((await status()).retryScheduled).toBe(true)
  await retry()
  await vi.advanceTimersByTimeAsync(2 * minute)
  expect(readBatch).toHaveBeenCalledTimes(8)
  await retry()
  await vi.advanceTimersByTimeAsync(0)
  expect(readBatch).toHaveBeenCalledTimes(8)
  expect((await status()).stage).toBe('waiting')
})

it('keeps a private merge reminder local without permission to save its status', async () => {
  const { start, status, readBatch, merged, restart } = await setup()
  readBatch.mockResolvedValueOnce([{ ...merged, data: { ...merged.data, visibility: 'private' } }])
  await start()
  await vi.advanceTimersByTimeAsync(0)
  const response = await status()
  expect(response.problems).toContainEqual(expect.objectContaining({ reason: 'local-only' }))
  expect(response.reminders).toMatchObject([{ title: 'Date label', closed: false }])
  expect(response.waits).toEqual([{ uuid: expect.any(String), line: 5, url, state: 'merged' }])
  expect(response.latestChange).toBeUndefined()
  await restart()
  expect((await status()).reminders).toEqual([])
  expect((await status()).waits).toEqual([])
})

it.each(['cancel', 'configure'])(
  'retires a stale private reminder before preview %s',
  async (action) => {
    const { start, status, readBatch, merged, inventory, decide, configure, save } = await setup()
    const data = { ...merged.data, visibility: 'private' as const, mergedAt: undefined }
    readBatch.mockResolvedValueOnce([
      { ...merged, data: { ...data, state: 'closed', closedAt: new Date() } },
    ])
    await start()
    await vi.advanceTimersByTimeAsync(0)
    expect((await status()).reminders).toMatchObject([{ closed: true }])

    const other = 'https://github.com/example/public/pull/43'
    const ref = targetResolver()(other)
    if (ref?.kind !== 'pull_request') throw new Error('Invalid fixture')
    inventory.projects[0].records.push(
      parseRecord({
        recordRef: crypto.randomUUID(),
        number: '002',
        directory: 'findings',
        text: [
          '# Public change',
          '## Current summary',
          '- **ID** `' + crypto.randomUUID() + '`',
          '- **Assessment** `confirmed` Label.',
          '- **Delivery** `fix` `ours` [Other](' + other + ').',
        ].join('\n'),
      }),
    )
    readBatch.mockResolvedValueOnce([
      action === 'cancel'
        ? { ...merged, data: { ...data, state: 'open' } }
        : { ok: false, ref: null, input: url, error: { code: 'forbidden', message: 'Denied' } },
      {
        ...merged,
        input: other,
        ref: { ...ref, kind: ref.kind },
        data: { ...merged.data, url: other },
      },
    ])
    await start()
    await vi.advanceTimersByTimeAsync(0)
    expect((await status()).stage).toBe('preview')
    if (action === 'cancel') await decide('cancel')
    else await configure('5')
    await vi.advanceTimersByTimeAsync(0)
    expect(await status()).toMatchObject({ stage: 'idle', reminders: [] })
    expect(save.mock.calls).toEqual([[[]]])
  },
)

it('rechecks a pending public merge after a private source change without another status commit', async () => {
  const test = await setup()
  await test.archiveGrants(true)
  vi.mocked(archiveVerified).mockRejectedValueOnce(new Error('pending edit'))
  await test.start()
  await vi.advanceTimersByTimeAsync(0)
  await test.decide('confirm')
  expect(test.queue.all()[0].archiveDue?.targets).toEqual([url])
  await test.archiveGrants(true, ['https://github.com/example/other'])
  expect(test.queue.all()[0].observations).toEqual({})
  vi.mocked(archiveVerified).mockImplementationOnce(async (host) => {
    expect(host.unverified.has(url)).toBe(true)
    throw new Error('archive-unverified')
  })
  test.readBatch.mockResolvedValueOnce([
    { ok: false, ref: null, input: url, error: { code: 'timeout', message: 'Timeout' } },
  ])
  await test.retry()
  await vi.advanceTimersByTimeAsync(0)
  expect(test.queue.all()[0].archiveDue?.targets).toEqual([url])
  expect((await test.status()).problems).toEqual([
    { reason: 'archive-unverified' },
    { reason: 'timeout', url },
  ])
  vi.mocked(archiveVerified).mockResolvedValueOnce({ commit: 'archive', count: 1 })
  await test.retry()
  await vi.advanceTimersByTimeAsync(0)
  expect(test.readBatch).toHaveBeenCalledTimes(3)
  expect(archiveVerified).toHaveBeenLastCalledWith(
    expect.objectContaining({ revision: 'status', branch: 'refs/heads/main' }),
  )
  expect(test.queue.all()[0].archiveDue).toBeUndefined()
  expect((await test.status()).latestChange).toMatchObject({ changed: 0, archiveCommit: 'archive' })
})

it('keeps retained merge evidence and the full move plan across interrupted archive recovery', async () => {
  const test = await setup()
  await test.archiveGrants(true)
  const [row] = test.queue.all()
  const entry = {
    state: 'merged' as const,
    mergedAt: '2026-03-01T12:00:00Z',
    observedAt: '2026-03-01T12:02:00Z',
    mergeCommit: 'b'.repeat(40),
  }
  row.observations[url] = {
    entry,
    visibility: 'public',
    retained: [['app', { ...entry, observedAt: '2026-03-01T12:01:00Z' }]],
  }
  row.destinationKey = 'local'
  row.archiveDue = { revision: 'status', branch: 'refs/heads/main', targets: [url] }
  row.archivePlan = {
    id: crypto.randomUUID(),
    commit: 'archive',
    branch: row.archiveDue.branch,
    plan: {
      sourceId: row.sourceId,
      revision: row.archiveDue.revision,
      moves: [
        {
          from: 'app/findings/001-label',
          to: 'app/archive/001-label',
          uuid: crypto.randomUUID(),
          kind: 'finding',
          outcome: 'resolved',
          reason: 'The label fits.',
          on: '2026-03-01',
        },
      ],
      changes: [{ path: 'app/README.md', before: null, after: 'Calendar' }],
    },
  }
  test.queue.put(row)
  vi.mocked(inspectArchive).mockRejectedValueOnce(new Error('partial move'))
  await test.restart()
  expect(test.queue.all()[0]).toMatchObject({
    observations: row.observations,
    archiveDue: row.archiveDue,
    archivePlan: row.archivePlan,
  })
})

for (const completed of [true, false]) {
  it(
    'checks an interrupted archive without new move authority, completed=' + completed,
    async () => {
      const test = await setup()
      await test.archiveGrants(true)
      const [row] = test.queue.all()
      row.destinationKey = 'local'
      row.archiveDue = { revision: 'status', branch: 'refs/heads/main', targets: [url] }
      row.archivePlan = {
        id: crypto.randomUUID(),
        commit: 'archive',
        branch: 'refs/heads/main',
        plan: { sourceId: row.sourceId, revision: 'status', moves: [], changes: [] },
      }
      test.queue.put(row)
      vi.mocked(inspectArchive).mockRejectedValueOnce(new Error('partial move'))
      await test.restart()
      expect((await test.status()).stage).toBe('blocked')
      await test.archiveGrants(false)
      vi.mocked(inspectArchive).mockRejectedValueOnce(new Error('still partial'))
      await test.retry()
      await vi.advanceTimersByTimeAsync(0)
      expect(test.queue.all()[0].archivePlan).toBeDefined()
      vi.mocked(inspectArchive).mockResolvedValueOnce(completed)
      await test.retry()
      await vi.advanceTimersByTimeAsync(0)
      expect(test.queue.all()[0].archivePlan).toBeUndefined()
      expect((await test.status()).latestChange?.archiveCommit).toBe(
        completed ? 'archive' : undefined,
      )
      await test.start()
      await vi.advanceTimersByTimeAsync(0)
      expect((await test.status()).stage).toBe('preview')
      await test.decide('cancel')
    },
  )
}

it('removes private sources when read permission is revoked without another lookup', async () => {
  const { configure, readBatch, start, decide } = await setup()
  await start()
  await vi.advanceTimersByTimeAsync(0)
  await decide('confirm')
  const sources = ['https://github.com/example/calendar']
  expect(
    (await configure('5', undefined, { privateSources: sources })).grants.privateSources,
  ).toEqual(sources)
  const state = await configure('off', undefined, { read: false, privateSources: sources })
  expect(state.grants.privateSources).toEqual([])
  await vi.advanceTimersByTimeAsync(15 * minute)
  expect(readBatch).toHaveBeenCalledOnce()
})
it('pauses writes on a private to public change even after a failed visibility check', async () => {
  const { configure, start, status, decide } = await setup()
  await configure('off', undefined, { verifyRemote: true })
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
  await configure('off', undefined, { verifyRemote: true })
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
  await configure('off', undefined, { read: false })
  expect(destination.mock.calls[0][2]?.aborted).toBe(true)
  release()
  await vi.advanceTimersByTimeAsync(0)
  expect(destination).toHaveBeenCalledOnce()
})

async function privatePreview() {
  const test = await setup()
  const scope = vi.mocked(destinationScope)
  const original = { key: 'original', destination: 'private' as const, proof: '[123]' }
  scope.mockResolvedValue(original)
  onTestFinished(() => {
    scope.mockResolvedValue({ key: 'local', destination: 'no-remote', proof: undefined })
  })
  const grants = { verifyRemote: true, privateSources: ['https://github.com/example/calendar'] }
  test.readBatch.mockResolvedValue([
    { ...test.merged, data: { ...test.merged.data, visibility: 'private' } },
  ])
  await test.configure('off', undefined, { verifyRemote: true })
  await test.start()
  await vi.advanceTimersByTimeAsync(0)
  await test.configure('off', undefined, grants)
  await test.start()
  await vi.advanceTimersByTimeAsync(0)
  const { preview } = await test.status()
  expect((await test.status(preview!.id)).preview?.changes).toHaveLength(1)
  test.save.mockClear()
  return { ...test, scope, original, grants }
}

it('checks a changed push URL remotely only after releasing the writer', async () => {
  const { scope, acquired, released, decide, status, save } = await privatePreview()
  const lookupMirror = vi.fn()
  acquired.mockImplementationOnce(() => {
    scope.mockImplementation(async (_, lookup) => {
      if (lookup) lookupMirror()
      return { key: 'mirror', destination: lookup ? 'public' : 'unknown', proof: undefined }
    })
  })
  await decide('confirm')
  expect(released).toHaveBeenCalledBefore(lookupMirror)
  expect(lookupMirror).toHaveBeenCalledOnce()
  expect(save).not.toHaveBeenCalled()
  expect(await status()).toMatchObject({
    problems: [{ reason: 'exposure' }],
    grants: { privateSources: [], write: false },
  })
})

it('retires private grants even if a public mirror disappears before retry', async () => {
  const { scope, original, decide, retry, status, files } = await privatePreview()
  scope.mockImplementation(async (_, lookup) => ({
    key: 'mirror',
    destination: lookup ? 'public' : 'unknown',
    proof: undefined,
  }))
  await decide('confirm')
  expect(await status()).toMatchObject({
    problems: [{ reason: 'exposure' }],
    grants: { privateSources: [], write: false },
    exposure: { files: 3, history: 4 },
  })
  scope.mockResolvedValue(original)
  await retry()
  await vi.advanceTimersByTimeAsync(0)
  expect(await status()).toMatchObject({
    grants: { privateSources: [] },
    problems: [{ reason: 'exposure' }, { reason: 'local-only' }],
  })
  expect(files.get('app')).toBeNull()
})

it('aborts a late private result after settings discover public visibility', async () => {
  const { scope, original, grants, configure, decide, status, files, save } = await privatePreview()
  let release!: () => void
  const delayed = new Promise<void>((resolve) => {
    release = resolve
  })
  let probes = 0
  scope.mockImplementation(async (_, lookup) => {
    if (!lookup) return original
    if (++probes === 1) {
      await delayed
      return original
    }
    return { key: original.key, destination: 'public', proof: undefined }
  })
  await decide('confirm')
  expect(probes).toBe(1)
  const changed = await configure('5', undefined, grants)
  release()
  await vi.advanceTimersByTimeAsync(0)
  expect(changed.grants.write).toBe(false)
  expect((await status()).problems).toEqual([{ reason: 'exposure' }])
  expect(save).not.toHaveBeenCalled()
  expect(files.get('app')).toBeNull()
})

it('keeps the local warning through a stale start and pending recovery on restart', async () => {
  const test = await privatePreview()
  test.scope.mockResolvedValue({ key: 'original', destination: 'public', proof: undefined })
  await test.configure('5', undefined, test.grants)
  await test.start()
  await vi.advanceTimersByTimeAsync(0)
  expect((await test.status()).problems?.[0].reason).toBe('exposure')
  const [row] = test.queue.all()
  row.pending = { head: 'base', branch: 'refs/heads/main', changes: [] }
  test.queue.put(row)
  vi.mocked(reconcile).mockResolvedValueOnce('blocked')
  await test.restart()
  expect(await test.status()).toMatchObject({
    problems: [{ reason: 'exposure' }, { reason: 'conflict' }],
    exposure: { files: 3, history: 4 },
  })
})

it('reconciles the same private destination after an outage without restoring consent', async () => {
  const test = await privatePreview()
  await test.decide('cancel')
  const [row] = test.queue.all()
  row.pending = { head: 'base', branch: 'refs/heads/main', changes: [] }
  test.queue.put(row)
  const recover = async (_: unknown, authorize: () => Promise<void>) => {
    try {
      await authorize()
      return 'completed' as const
    } catch {
      return 'blocked' as const
    }
  }
  vi.mocked(reconcile).mockImplementationOnce(recover).mockImplementationOnce(recover)
  test.scope.mockResolvedValue({ key: 'original', destination: 'unknown', proof: undefined })
  await test.restart()
  expect((await test.status()).stage).toBe('blocked')
  test.scope.mockResolvedValue(test.original)
  await test.retry()
  await vi.advanceTimersByTimeAsync(0)
  expect(test.queue.all()[0].pending).toBeUndefined()
  expect((await test.status()).grants.privateSources).toEqual([])
})

it('asks for a fresh sync when enabling archives clears a saved public merge', async () => {
  const test = await setup()
  await test.archiveGrants(false)
  await test.start()
  await vi.advanceTimersByTimeAsync(0)
  await test.decide('confirm')
  expect(test.queue.all()[0].observations[url]?.entry.state).toBe('merged')
  await test.archiveGrants(true)
  expect(await test.archive()).toMatchObject({ stage: 'idle', archiveResult: 'needMerge' })
  expect(test.readBatch).toHaveBeenCalledOnce()
  await test.start()
  await vi.advanceTimersByTimeAsync(0)
  expect((await test.status()).archiveResult).toBeUndefined()
  vi.mocked(archiveVerified).mockResolvedValueOnce(undefined)
  await test.archive()
  await vi.advanceTimersByTimeAsync(0)
  expect(archiveVerified).toHaveBeenLastCalledWith(expect.objectContaining({ revision: 'retest' }))
  expect(await test.status()).toMatchObject({ stage: 'idle', archiveResult: 'noArchive' })
  expect(test.readBatch).toHaveBeenCalledTimes(2)
})

function openIssue(visibility: 'public' | 'private'): SyncResult {
  const ref = targetResolver()(issue)
  if (ref?.kind !== 'issue') throw new Error('Invalid fixture')
  return {
    ok: true,
    input: issue,
    ref: { ...ref, kind: ref.kind },
    data: {
      url: issue,
      title: 'Dates',
      state: 'open',
      visibility,
      checkedAt: new Date(),
      updatedAt: new Date(),
    },
  }
}

it('keeps a busy manual save available for offline retry across an automatic poll', async () => {
  const test = await setup(true, [])
  test.readBatch.mockResolvedValueOnce([openIssue('public')])
  test.preflight.mockImplementationOnce(() => {
    throw new SyncBusyError()
  })
  await test.start()
  await vi.advanceTimersByTimeAsync(0)
  await test.decide('confirm')
  const busy = {
    stage: 'waiting',
    pending: 1,
    retryScheduled: false,
    problems: [{ reason: 'sync-busy' }],
  }
  expect(await test.status()).toMatchObject(busy)
  expect(test.queue.all()[0].next).toBe(Date.now() + 15 * minute)
  test.readBatch.mockRejectedValue(new Error('Offline'))
  await vi.advanceTimersByTimeAsync(15 * minute)
  expect(await test.status()).toMatchObject(busy)
  const [saved] = test.queue.all()
  expect(saved.next).toBe(Date.now() + 15 * minute)
  expect(saved.unsaved?.results[issue]).toBeDefined()
  await test.retry()
  await vi.advanceTimersByTimeAsync(0)
  await test.decide('confirm')
  expect(test.readBatch).toHaveBeenCalledOnce()
  expect(test.files.get('app')).toContain(issue)
  expect(test.queue.all()[0].unsaved).toBeUndefined()
})

it('drops superseded manual evidence only for targets rechecked by a poll', async () => {
  const test = await setup(true)
  test.readBatch.mockImplementationOnce(async (_, targets) =>
    targets.map((target) => (target === issue ? openIssue('public') : test.merged)),
  )
  test.preflight.mockImplementationOnce(() => {
    throw new SyncBusyError()
  })
  await test.start()
  await vi.advanceTimersByTimeAsync(0)
  await test.decide('confirm')
  test.readBatch.mockResolvedValue([
    { ok: false, input: url, ref: null, error: { code: 'forbidden', message: 'Denied' } },
  ])
  await vi.advanceTimersByTimeAsync(15 * minute)
  await test.restart()
  await test.retry()
  await vi.advanceTimersByTimeAsync(0)
  await test.decide('confirm')
  expect(test.readBatch.mock.calls.map((call) => call[1]).slice(1)).toEqual([[url], [url]])
  expect(test.files.get('app')).toContain(issue)
  expect(test.files.get('app')).not.toContain(url)
})

it('keeps unrelated read warnings after empty and blocked manual archive checks', async () => {
  const test = await setup(true)
  await test.archiveGrants(true)
  const privateIssue = openIssue('private')
  test.readBatch.mockImplementationOnce(async (_, targets) =>
    targets.map((target) => (target === issue ? privateIssue : test.merged)),
  )
  await test.start()
  await vi.advanceTimersByTimeAsync(0)
  await test.decide('confirm')
  const { problems } = await test.status()
  expect(problems).toContainEqual(expect.objectContaining({ url: issue, reason: 'local-only' }))
  await test.archive()
  await vi.advanceTimersByTimeAsync(0)
  expect(await test.status()).toMatchObject({ stage: 'idle', archiveResult: 'noArchive', problems })
  vi.mocked(archiveVerified).mockRejectedValueOnce(new Error('pending edit'))
  await test.archive()
  await vi.advanceTimersByTimeAsync(0)
  expect((await test.status()).problems).toEqual([{ reason: 'archive-blocked' }, ...problems!])
  expect(test.readBatch).toHaveBeenCalledOnce()
})

it('keeps manual sync available when turning off a schedule owned by another process', async () => {
  const test = await setup()
  vi.mocked(acquireSyncLock).mockResolvedValueOnce(undefined)
  await test.restart()
  expect((await test.status()).problems?.[0].reason).toBe('schedule-busy')
  expect(await test.configure('off')).toMatchObject({ stage: 'idle', pending: 0 })
  await test.start()
  await vi.advanceTimersByTimeAsync(0)
  await test.decide('cancel')
  await vi.advanceTimersByTimeAsync(15 * minute)
  expect(test.readBatch).toHaveBeenCalledOnce()
})

it('reacquires the schedule after a temporary failure to access the folder', async () => {
  const test = await setup()
  vi.mocked(acquireSyncLock).mockRejectedValueOnce(new Error('Unavailable'))
  await test.restart()
  expect((await test.status()).problems?.[0].reason).toBe('queue')
  test.readBatch.mockResolvedValue([
    { ...test.merged, data: { ...test.merged.data, state: 'open', mergedAt: undefined } },
  ])
  await test.retry()
  await vi.advanceTimersByTimeAsync(0)
  await test.decide('confirm')
  await vi.advanceTimersByTimeAsync(15 * minute)
  expect(test.readBatch).toHaveBeenCalledTimes(2)
  expect(test.readBatch.mock.calls[1][2]).toBe('automatic')
})

it('resumes regular checks after retrying a changed destination', async () => {
  const test = await setup()
  const scope = vi.mocked(destinationScope)
  const original = { key: 'remote', destination: 'private' as const, proof: '[123]' }
  onTestFinished(() => {
    scope.mockResolvedValue({ key: 'local', destination: 'no-remote', proof: undefined })
  })
  scope.mockResolvedValue(original)
  test.readBatch.mockResolvedValue([
    { ...test.merged, data: { ...test.merged.data, state: 'open', mergedAt: undefined } },
  ])
  await test.configure('auto', undefined, { verifyRemote: true })
  await vi.advanceTimersByTimeAsync(2 * minute)
  await test.decide('confirm')
  scope.mockResolvedValue({ ...original, proof: '[456]' })
  test.sync.wake()
  await vi.advanceTimersByTimeAsync(0)
  expect((await test.status()).problems?.[0].reason).toBe('access-changed')
  scope.mockResolvedValue(original)
  await test.retry()
  await vi.advanceTimersByTimeAsync(0)
  expect((await test.status()).stage).toBe('idle')
  expect(test.readBatch).toHaveBeenCalledTimes(2)
  await vi.advanceTimersByTimeAsync(2 * minute)
  expect(test.readBatch).toHaveBeenCalledTimes(3)
  expect(test.readBatch.mock.calls[2][2]).toBe('automatic')
})

it('does not resume an automatic write when another process owns scheduling', async () => {
  const test = await interrupt()
  const row = test.queue.all()[0]
  row.manual = false
  row.state.grants.frequency = 'auto'
  test.queue.put(row)
  vi.mocked(reconcile).mockClear()
  vi.mocked(acquireSyncLock).mockResolvedValueOnce(undefined)
  await test.restart()
  expect(reconcile).not.toHaveBeenCalled()
  expect((await test.status()).problems?.[0]?.reason).toBe('schedule-busy')
  vi.mocked(reconcile).mockResolvedValueOnce('completed')
  await test.retry()
  await vi.advanceTimersByTimeAsync(0)
  expect(reconcile).toHaveBeenCalledOnce()
})

it.each([true, false])(
  'notifies observers when recovery ends, including after a pause (%s)',
  async (paused) => {
    const test = await interrupt()
    vi.mocked(reconcile).mockResolvedValueOnce('blocked')
    await test.restart()
    let finish!: (result: 'blocked') => void
    vi.mocked(reconcile).mockReturnValueOnce(
      new Promise((resolve) => {
        finish = resolve
      }),
    )
    const listener = vi.fn()
    const unsubscribe = test.sync.subscribe(listener)
    await test.retry()
    if (paused) {
      test.pause()
      expect((await test.status()).dismissible).toBeUndefined()
    }
    listener.mockClear()
    finish('blocked')
    await vi.advanceTimersByTimeAsync(0)
    expect(test.queue.all()[0].state.stage).toBe('blocked')
    expect((await test.status()).dismissible).toBe(test.queue.all()[0].pending!.id)
    expect(listener).toHaveBeenCalledWith(test.id)
    unsubscribe()
  },
)

it('sends only the preview identity until the authorized view requests its changes', async () => {
  const { start, status, decide } = await setup()
  await start()
  await vi.advanceTimersByTimeAsync(0)
  const state = await status()
  expect(state.preview?.changes).toEqual([])
  const id = state.preview!.id
  expect((await status(id)).preview?.changes.length).toBeGreaterThan(0)
  await decide('cancel')
  await expect(status(id)).rejects.toThrow('invalid-preview')
})

it('rejects an unknown preview without stopping the first scheduled round', async () => {
  const { configure, status, readBatch } = await setup()
  await configure('auto')
  await expect(status(crypto.randomUUID())).rejects.toThrow('invalid-preview')
  expect((await status()).stage).toBe('idle')
  await vi.advanceTimersByTimeAsync(2 * minute)
  expect(readBatch).toHaveBeenCalledOnce()
})

it('notifies a manual archive observer when the final queue write fails', async () => {
  const test = await setup()
  await test.archiveGrants(true)
  await test.start()
  await vi.advanceTimersByTimeAsync(0)
  await test.decide('confirm')
  let finish!: (result: undefined) => void
  vi.mocked(archiveVerified).mockReturnValueOnce(
    new Promise((resolve) => {
      finish = resolve
    }),
  )
  await test.archive()
  await vi.advanceTimersByTimeAsync(0)
  expect((await test.status()).stage).toBe('checking')
  const listener = vi.fn()
  const unsubscribe = test.sync.subscribe(listener)
  const put = vi.spyOn(SyncQueue.prototype, 'put').mockImplementationOnce(() => {
    throw new Error('queue')
  })
  onTestFinished(() => put.mockRestore())
  finish(undefined)
  await vi.advanceTimersByTimeAsync(0)
  expect(await test.status()).toMatchObject({ stage: 'blocked', problems: [{ reason: 'queue' }] })
  expect(listener).toHaveBeenCalledWith(test.id)
  unsubscribe()
})

it.each([true, false])(
  'refreshes a waiting view only when another collection moves its retry (%s)',
  async (delayed) => {
    const test = await setup()
    await test.configure('auto')
    await vi.advanceTimersByTimeAsync(1000)
    await test.addCollection('auto')
    test.readBatch.mockResolvedValueOnce([
      { ok: false, ref: null, input: url, error: { code: 'network_error', message: 'Offline' } },
    ])
    await vi.advanceTimersByTimeAsync(2 * minute - 1000)
    const first = Date.now() + 5000
    expect(await test.status()).toMatchObject({
      stage: 'waiting',
      retryAt: first,
      retryScheduled: true,
    })
    const next = Date.now() + 1000 + 30 * minute
    test.readBatch.mockImplementationOnce(async () => {
      if (delayed) test.backgroundAt.mockReturnValue(next)
      return [test.merged]
    })
    const listener = vi.fn()
    const unsubscribe = test.sync.subscribe(listener)
    await vi.advanceTimersByTimeAsync(1000)
    expect((await test.status()).retryAt).toBe(delayed ? next : first)
    expect(listener.mock.calls.some(([id]) => id === test.id)).toBe(delayed)
    unsubscribe()
  },
)

it('withdraws an open private preview when a background check pauses its account', async () => {
  const test = await privatePreview()
  const listener = vi.fn()
  const unsubscribe = test.sync.subscribe(listener)
  test.pause()
  expect(listener).toHaveBeenCalledWith(test.id)
  expect((await test.status()).preview).toBeUndefined()
  expect((await test.status()).grants.read).toBe(false)
  expect(test.save).not.toHaveBeenCalled()
  unsubscribe()
})

it('discards a late local-only result after the CLI credential changes during a read', async () => {
  const test = await setup()
  let finish!: (results: SyncResult[]) => void
  test.readBatch.mockReturnValueOnce(
    new Promise((resolve) => {
      finish = resolve
    }),
  )
  await test.start()
  await vi.advanceTimersByTimeAsync(0)
  expect(test.readBatch).toHaveBeenCalledOnce()
  test.renew()
  expect(test.readBatch.mock.calls[0][3]?.aborted).toBe(true)
  finish([{ ...test.merged, data: { ...test.merged.data, visibility: 'private' } }])
  await vi.advanceTimersByTimeAsync(0)
  const response = await test.status()
  expect(response.stage).toBe('blocked')
  expect(response.reminders).toBeUndefined()
  expect(response.waits).toBeUndefined()
  expect(test.queue.all()[0].observations).toEqual({})
  expect(response.grants.read).toBe(true)
  expect(test.save).not.toHaveBeenCalled()
  await test.start()
  await vi.advanceTimersByTimeAsync(0)
  await test.decide('confirm')
  expect(test.readBatch).toHaveBeenCalledTimes(2)
  expect((await test.status()).reminders).toHaveLength(1)
})

it.each([false, true])(
  'retires local-only evidence on CLI renewal after a replan: %s',
  async (replan) => {
    const other = 'https://github.com/example/trips/pull/33'
    const ref = targetResolver()(other)
    if (ref?.kind !== 'pull_request') throw new Error('Invalid fixture')
    const test = await setup(false, [url, other])
    const privateResult: SyncResult = {
      ...test.merged,
      input: other,
      ref: { ...ref, kind: ref.kind },
      data: { ...test.merged.data, url: other, visibility: 'private' },
    }
    test.readBatch.mockImplementationOnce(async () => {
      if (replan) {
        // The next revision removes the private reference without changing the snapshot.
        const current = structuredClone(test.inventory)
        current.projects[0].records[0].nextActions.pop()
        test.source.inventory = current
        test.source.revision = 'public-only'
      }
      return [test.merged, privateResult]
    })
    await test.start()
    await vi.advanceTimersByTimeAsync(0)
    const initial = await test.status()
    expect(initial.grants.privateSources).toEqual([])
    const local = expect.objectContaining({ reason: 'local-only', url: other })
    if (replan) expect(initial.problems).not.toContainEqual(local)
    else expect(initial.problems).toContainEqual(local)
    const id = initial.preview!.id
    expect((await test.status(id)).preview?.changes[0].targets).toEqual([url])
    test.renew()
    if (replan) {
      test.source.inventory = test.inventory
      test.source.revision = 'reference-restored'
    }
    await vi.advanceTimersByTimeAsync(0)
    await expect(test.status(id)).rejects.toThrow('invalid-preview')
    expect(test.save).not.toHaveBeenCalled()
    test.readBatch.mockResolvedValueOnce([
      test.merged,
      { ok: false, ref: null, input: other, error: { code: 'forbidden', message: 'Denied' } },
    ])
    await test.start()
    await vi.advanceTimersByTimeAsync(0)
    await test.decide('confirm')
    expect(test.readBatch).toHaveBeenCalledTimes(2)
    expect((await test.status()).reminders).toHaveLength(1)
    expect(Object.keys(test.queue.all()[0].observations)).toEqual([url])
    expect(test.files.get('app')).not.toContain(other)
  },
)

it('withdraws a private preview on CLI rotation and checks the new credential before showing it again', async () => {
  const test = await privatePreview()
  const id = (await test.status()).preview!.id
  const listener = vi.fn()
  const unsubscribe = test.sync.subscribe(listener)
  test.renew()
  await vi.advanceTimersByTimeAsync(0)
  await expect(test.status(id)).rejects.toThrow('invalid-preview')
  expect(listener).toHaveBeenCalledWith(test.id)
  expect((await test.status()).grants).toMatchObject(test.grants)
  expect(test.save).not.toHaveBeenCalled()
  test.readBatch.mockClear()
  await test.start()
  await vi.advanceTimersByTimeAsync(0)
  expect(test.readBatch).toHaveBeenCalledOnce()
  const next = (await test.status()).preview
  expect(next).toBeDefined()
  expect(next?.id).not.toBe(id)
  await test.decide('cancel')
  unsubscribe()
})

it.each(
  [[], ['https://github.com/example/unrelated'], ['https://github.com/example/calendar']].map(
    (privateSources) => ({ privateSources }),
  ),
)(
  'keeps a public preview through CLI renewal with grants $privateSources',
  async ({ privateSources }) => {
    const { start, renew, status, configure, decide, save } = await setup()
    await start()
    await vi.advanceTimersByTimeAsync(0)
    await decide('cancel')
    await configure('15', undefined, { privateSources })
    await start()
    await vi.advanceTimersByTimeAsync(0)
    const id = (await status()).preview!.id
    renew()
    expect((await status(id)).preview?.changes.length).toBeGreaterThan(0)
    await decide('confirm')
    expect(save).toHaveBeenCalledOnce()
    expect((await status()).grants.privateSources).toEqual(privateSources)
  },
)

const previous = 'b'.repeat(40)
const corrected = 'c'.repeat(40)
const tested = 'a'.repeat(40)
const archived = (linked = true) => {
  const uuid = crypto.randomUUID()
  const build = 'commit:example/calendar@' + tested
  const criteria = { kind: 'tree', source: 'record', assessment: 'met', evidence: 'compare' }
  const ids = ['day', 'month', 'year']
  const uses = ids.map((caseId, i) => ({
    decisionId: 'display',
    caseId,
    from: 'original',
    tested: build,
    target: 'local:b',
    phase: 'integrated',
    merge: { delivery: url, mergeCommit: previous },
    conditions: i === 1 ? undefined : [criteria],
  }))
  const item = parseRecord({
    directory: 'archive',
    number: '002',
    recordRef: crypto.randomUUID(),
    text: [
      '# Calendar',
      '## Current summary',
      '- **ID** `' + uuid + '`',
      '- **Assessment** `confirmed` Dates.',
      '- **Archive** `finding` `resolved` Dates fit.' +
        (linked ? ' [Archive evidence](#archive-evidence)' : ''),
      '- **Delivery** `fix` `ours` [PR](' + url + ')',
      '## 2026-01-01',
      '- **Decision** `selected` `id=display` Show the date.',
      ...ids.map((id) => '  - **Case** `' + id + '` Show the ' + id + '.'),
      '### `integrated` `for=display` [Tested](https://github.com/example/calendar/commit/' +
        tested +
        ')',
      '- **Check** Display both parts.',
      '  - `passed` `covers=day,month,year` `id=original`',
      '### `integrated` `for=display`',
      ...ids.flatMap((id) => [
        '- **Reuse** `build=b`',
        '  - `covers=' + id + '` `from=original`',
        '  - **Change** Only a comment changed. [Target](' + url + '/commits/' + previous + ')',
        '  - **Reason** The layout is identical.',
      ]),
      '## Compare',
      'Display the date.',
      '## Archive evidence',
      '```json',
      JSON.stringify({ record: uuid, reused: uses }),
      '```',
      '## Revision comparison',
      '```json',
      JSON.stringify({
        record: uuid,
        cases: [
          {
            decisionId: 'display',
            caseId: 'year',
            from: 'original',
            tested: build,
            corrected,
            retest: true,
          },
        ],
      }),
      '```',
    ].join('\n'),
  })
  const [record] = resolveInventory('calendar', [{ projectId: 'app', records: [item] }]).projects[0]
    .records
  expect(record.diagnostics).toEqual([])
  return record
}

function trees(oid = corrected, tree = tested) {
  return {
    data: {
      viewer: { databaseId: 1 },
      repository: {
        nameWithOwner: 'Example/Calendar',
        visibility: 'PUBLIC',
        tested: { oid: tested, tree: { oid: tested } },
        corrected: { oid, tree: { oid: tree } },
      },
    },
  }
}
async function correctionFixture() {
  const fixture = await setup()
  const { merged, inventory, files } = fixture
  if (!merged.ok) throw new Error('Missing merged result')
  merged.data.mergeCommit = corrected
  const at = '2026-01-01T00:00:00Z'
  const old = { state: 'merged', observedAt: at, mergedAt: at, mergeCommit: previous }
  const snapshot = JSON.stringify({ schemaVersion: 1, targets: { [url]: old } })
  files.set('app', snapshot)
  const records = inventory.projects[0].records
  records.push(archived(), archived(), archived(false))
  return { ...fixture, old, snapshot, records, merged }
}
it('compares only a verified correction, shares tree reads and keeps each archived record separate', async () => {
  const f = await correctionFixture()
  const before = structuredClone(f.records)
  f.graphql.mockResolvedValue(trees())
  await f.start()
  await vi.advanceTimersByTimeAsync(0)
  expect((await f.status()).corrections).toBeUndefined()
  expect(f.graphql).not.toHaveBeenCalled()
  await f.decide('confirm')
  const changes = (await f.status()).corrections!
  expect(f.records).toEqual(before)
  expect(f.graphql).toHaveBeenCalledOnce()
  expect(f.graphql.mock.calls[0][1]).toEqual({
    owner: 'example',
    repo: 'calendar',
    tested,
    corrected,
  })
  expect(changes).toHaveLength(3)
  expect(changes[0]).toMatchObject({
    previous,
    corrected,
    cases: [
      { caseId: 'year', status: 'review' },
      { caseId: 'month', status: 'unknown' },
      { caseId: 'day', status: 'match' },
    ],
  })
  expect(changes[1].uuid).not.toBe(changes[0].uuid)
  expect(changes[2]).toMatchObject({ gap: true, cases: [] })
  await f.restart()
  await f.start()
  await vi.advanceTimersByTimeAsync(0)
  expect(f.readBatch).toHaveBeenCalledOnce()
  expect(f.graphql).toHaveBeenCalledOnce()
  expect((await f.status()).corrections).toEqual(changes)
  f.rotate()
  expect((await f.status()).corrections).toBeUndefined()
})

it('retries an unavailable tree in place without polling the PR, writing or following another repository', async () => {
  const f = await correctionFixture()
  f.graphql.mockResolvedValueOnce(trees(previous))
  await f.start()
  await vi.advanceTimersByTimeAsync(0)
  await f.decide('confirm')
  const [first] = (await f.status()).corrections!
  expect(first.cases.find((c) => c.caseId === 'day')?.status).toBe('unknown')
  f.graphql.mockResolvedValueOnce(trees(corrected, 'f'.repeat(40)))
  await f.compare(first.id)
  const [retry] = (await f.status()).corrections!
  expect(retry).toMatchObject({ id: first.id, at: first.at, previous, corrected })
  expect(retry.cases.find((c) => c.caseId === 'day')?.status).toBe('review')
  expect(f.readBatch).toHaveBeenCalledOnce()
  expect(f.save).toHaveBeenCalledOnce()
  await f.configure('off', undefined, { read: false })
  await expect(f.compare(first.id)).rejects.toThrow()
  expect(f.graphql).toHaveBeenCalledTimes(2)
})
it.each(['cancel', 'blocked', 'timestamp', 'unknown', 'archive-only', 'edited'] as const)(
  'never compares or delivers a correction for %s',
  async (control) => {
    const f = await correctionFixture()
    if (control === 'blocked')
      f.preflight.mockImplementationOnce(() => {
        throw new Error('conflict')
      })
    if (control === 'timestamp') f.merged.data.mergeCommit = previous
    if (control === 'unknown') delete f.merged.data.mergeCommit
    if (control === 'archive-only') f.records.shift()
    if (control === 'edited') f.files.set('app', f.snapshot.replace(previous, 'f'.repeat(40)))
    await f.start()
    await vi.advanceTimersByTimeAsync(0)
    if ((await f.status()).preview) await f.decide(control === 'cancel' ? 'cancel' : 'confirm')
    if (control === 'archive-only') expect(f.readBatch).not.toHaveBeenCalled()
    if (control === 'cancel' || control === 'blocked')
      expect(f.files.get('app')).toEqual(f.snapshot)
    expect(f.graphql).not.toHaveBeenCalled()
    expect((await f.status()).corrections).toBeUndefined()
  },
)

it('keeps the same events across JSON reformatting and a second verified correction', async () => {
  const f = await correctionFixture()
  f.graphql.mockResolvedValueOnce(trees())
  await f.start()
  await vi.advanceTimersByTimeAsync(0)
  await f.decide('confirm')
  const first = (await f.status()).corrections!
  const record = f.records[1]
  const original = record.archiveEvidence!
  const { record: uuid, reused } = JSON.parse(original)
  record.archiveEvidence = JSON.stringify({ reused, record: uuid }, null, 2)
  await f.restart()
  expect((await f.status()).corrections).toEqual(first)
  // A substituted target cannot inherit this correction.
  record.archiveEvidence = original.replaceAll(previous, 'e'.repeat(40))
  expect((await f.status()).corrections?.some((c) => c.uuid === uuid)).toBe(false)
  record.archiveEvidence = JSON.stringify({ record: uuid, reused }, null, 4)
  const next = 'd'.repeat(40)
  f.merged.data.mergeCommit = next
  f.graphql.mockResolvedValueOnce(trees(next))
  // A new write grant requires a fresh observation in this scope.
  await f.configure('15', undefined, { commit: true })
  await f.start()
  await vi.advanceTimersByTimeAsync(0)
  const changes = (await f.status()).corrections!
  expect(changes.slice(3)).toEqual(first)
  expect(changes[0]).toMatchObject({ original: previous, previous: corrected, corrected: next })
  expect(changes[0].id).not.toBe(first[0].id)
  expect(f.graphql.mock.calls[1][1]).toMatchObject({ tested, corrected: next })
})

it('publishes a journaled correction only after the saved change passes recovery', async () => {
  const f = await correctionFixture()
  f.save.mockImplementationOnce(() => {
    throw new Error('interrupted')
  })
  await f.start()
  await vi.advanceTimersByTimeAsync(0)
  await f.decide('confirm')
  const [row] = f.queue.all()
  const event = row.pending?.corrections?.[0]
  expect(event?.previous).toBe(previous)
  expect((await f.status()).corrections).toBeUndefined()
  vi.mocked(reconcile).mockResolvedValueOnce('blocked')
  await f.restart()
  expect((await f.status()).corrections).toBeUndefined()
  expect(f.graphql).not.toHaveBeenCalled()
  vi.mocked(reconcile).mockResolvedValueOnce('completed')
  f.graphql.mockResolvedValue(trees())
  await f.restart()
  expect((await f.status()).corrections?.[0].id).toEqual(event?.id)
  await f.restart()
  expect((await f.status()).corrections).toHaveLength(3)
  expect(f.graphql).toHaveBeenCalledOnce()
})

it('does not authorize a comparison after account rotation during a tree request', async () => {
  const f = await correctionFixture()
  f.graphql.mockImplementationOnce(async () => {
    f.pause()
    return trees()
  })
  await f.start()
  await vi.advanceTimersByTimeAsync(0)
  await f.decide('confirm')
  expect(f.graphql).toHaveBeenCalledOnce()
  expect((await f.status()).corrections).toBeUndefined()
  expect(f.queue.all()).toEqual([])
})

it.each([false, true])(
  'requires verified earlier facts before changing an archive-only project (trusted: %s)',
  async (trusted) => {
    const f = await correctionFixture()
    const archiveRecords = f.records.splice(1)
    f.inventory.projects.push({ projectId: 'earlier', records: archiveRecords })
    f.view.projects.push({
      projectId: 'earlier',
      path: 'earlier',
      label: 'Earlier',
      recordCount: 3,
    })
    f.files.set('earlier', f.snapshot)
    const other = { ...f.old, mergeCommit: 'f'.repeat(40) }
    f.files.set('app', JSON.stringify({ schemaVersion: 1, targets: { [url]: other } }))
    if (trusted) {
      const [saved] = f.queue.all()
      saved.destinationKey = 'local'
      saved.observations[url] = {
        entry: { ...other, state: 'merged' },
        visibility: 'public',
        retained: [['earlier', { ...f.old, state: 'merged' }]],
      }
      f.queue.put(saved)
      await f.restart()
    }
    f.graphql.mockResolvedValue(trees())
    await f.start()
    await vi.advanceTimersByTimeAsync(0)
    await f.decide('confirm')
    expect(f.readBatch).toHaveBeenCalledOnce()
    expect(f.save).toHaveBeenCalledOnce()
    expect(f.files.get('app')).toContain(corrected)
    if (trusted) {
      expect(f.files.get('earlier')).toContain(corrected)
      expect((await f.status()).corrections).toHaveLength(3)
    } else {
      expect(f.files.get('earlier')).toEqual(f.snapshot)
      expect((await f.status()).corrections).toBeUndefined()
      expect(f.graphql).not.toHaveBeenCalled()
    }
  },
)
it('withholds a denied private correction from the journal, tree reader and renderer', async () => {
  const f = await correctionFixture()
  f.merged.data.visibility = 'private'
  await f.start()
  await vi.advanceTimersByTimeAsync(0)
  expect((await f.status()).corrections).toBeUndefined()
  expect(f.queue.all()[0].corrections).toBeUndefined()
  expect(f.files.get('app')).toEqual(f.snapshot)
  expect(f.graphql).not.toHaveBeenCalled()
})
