import { expect, it, vi } from 'vitest'
import type { DesktopBridge } from '../../shared/bridge'
import type { SyncState } from '../../shared/sync'
import { observeSync, readPreview } from './sync-status'

const state: SyncState = {
  grants: {
    managed: false,
    read: true,
    write: false,
    commit: false,
    frequency: 'off',
    privateSources: [],
  },
  stage: 'idle',
  pending: 0,
  folder: 'example',
}
const success = { status: 'ok', data: state } as const
const denied = { status: 'error', error: { code: 'ACCESS_DENIED' } } as const

function heldRead() {
  type Result = Awaited<ReturnType<DesktopBridge['sync']>>
  let resolve!: (result: Result) => void
  const promise = new Promise<Result>((done) => {
    resolve = done
  })
  return { promise, resolve }
}

function fixture() {
  const listeners = new Set<(notice: { viewId: string }) => void>()
  const sync = vi.fn<DesktopBridge['sync']>().mockResolvedValue(success)
  const api = {
    sync,
    onSyncChanged(listener: (notice: { viewId: string }) => void) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
  }
  const notify = () => listeners.forEach((listener) => listener({ viewId: 'one' }))
  return { api, notify, listeners }
}

it('reads once more after a burst during the first read and skips unrelated views', async () => {
  const { api, notify, listeners } = fixture()
  const held = heldRead()
  api.sync.mockReturnValueOnce(held.promise)
  const publish = vi.fn()
  const one = observeSync(api, 'one', publish)
  const two = observeSync(api, 'two', vi.fn())
  for (let i = 0; i < 10; i++) notify()
  expect(api.sync).toHaveBeenCalledTimes(2)
  held.resolve({ ...success, data: { ...state, folder: 'old' } })
  await vi.waitFor(() => expect(publish.mock.calls).toEqual([[state, 'status']]))
  expect(api.sync.mock.calls.map(([request]) => request.viewId)).toEqual(['one', 'two', 'one'])
  one.close()
  two.close()
  expect(listeners.size).toBe(0)
})

it('hides a cached preview on denial and reads again for a new account', async () => {
  const { api, notify } = fixture()
  const publish = vi.fn()
  api.sync.mockResolvedValueOnce({
    ...success,
    data: { ...state, preview: { id: 'private', changes: [] } },
  })
  const old = observeSync(api, 'one', publish)
  await vi.waitFor(() => expect(publish).toHaveBeenCalledOnce())
  const held = heldRead()
  api.sync.mockResolvedValueOnce(denied).mockReturnValueOnce(held.promise)
  notify()
  notify()
  await vi.waitFor(() => expect(publish).toHaveBeenLastCalledWith(undefined, 'status'))
  notify()
  old.close()
  const current = observeSync(api, 'one', publish)
  held.resolve({ ...success, data: { ...state, folder: 'old' } })
  await vi.waitFor(() => expect(publish).toHaveBeenLastCalledWith(state, 'status'))
  expect(api.sync).toHaveBeenCalledTimes(4)
  expect(publish).toHaveBeenCalledTimes(3)
  current.close()
})

it('ignores an earlier status failure after a successful command and reads again', async () => {
  const { api } = fixture()
  const publish = vi.fn()
  const current = observeSync(api, 'one', publish)
  await vi.waitFor(() => expect(publish).toHaveBeenCalledOnce())
  const held = heldRead()
  api.sync.mockReturnValueOnce(held.promise)
  const reading = current.read()
  await current.request({ action: 'start', viewId: 'one' })
  held.resolve(denied)
  await reading
  expect(publish.mock.calls).toEqual([
    [state, 'status'],
    [state, 'start'],
    [state, 'status'],
  ])
  current.close()
})

it('coalesces notifications during a command without replaying the command', async () => {
  const { api, notify } = fixture()
  const publish = vi.fn()
  const current = observeSync(api, 'one', publish)
  await vi.waitFor(() => expect(publish).toHaveBeenCalledOnce())
  const held = heldRead()
  api.sync.mockReturnValueOnce(held.promise)
  const request = current.request({ action: 'start', viewId: 'one' })
  notify()
  notify()
  held.resolve(success)
  await request
  await vi.waitFor(() => expect(publish).toHaveBeenCalledTimes(3))
  expect(api.sync.mock.calls.map(([request]) => request.action)).toEqual([
    'status',
    'start',
    'status',
  ])
  current.close()
})

it('reads file changes only for the requested preview with current grants', async () => {
  const { api } = fixture()
  const grants = { ...state.grants, managed: true, write: true }
  const preview = {
    id: 'current',
    changes: [{ path: 'file', before: 'private', after: null, projectId: 'app', targets: [] }],
  }
  api.sync.mockResolvedValue({ status: 'ok', data: { ...state, grants, preview } })
  await expect(readPreview(api, 'one', 'old')).rejects.toThrow('ACCESS_DENIED')
  await expect(readPreview(api, 'one', 'current')).resolves.toEqual(preview.changes)
  expect(api.sync).toHaveBeenLastCalledWith({
    action: 'status',
    viewId: 'one',
    previewId: 'current',
  })
  api.sync.mockResolvedValue({ status: 'ok', data: { ...state, preview } })
  await expect(readPreview(api, 'one', 'current')).rejects.toThrow('ACCESS_DENIED')
})
