import type { IpcRenderer } from 'electron'
import { EventEmitter } from 'node:events'
import { expect, it, vi } from 'vitest'
import { channels } from '../shared/bridge'
import { importBridge } from './imports'

it('forwards only the active payload, supports remounts and drops late messages', async () => {
  let deliver!: (value: unknown) => void
  const reply = new Promise<unknown>((resolve) => {
    deliver = resolve
  })
  const invoke = vi.fn((_channel: string, _input: { importId: string }) => reply)
  const ipc = Object.assign(new EventEmitter(), { invoke })
  const api = importBridge(ipc as unknown as IpcRenderer)
  const listener = vi.fn()
  api.onImportProgress(listener)()
  const remove = api.onImportProgress(listener)
  const result = api.openCollection()
  const [channel, request] = invoke.mock.calls[0]
  expect(channel).toBe(channels.openCollection)
  const update = { ...request, stage: 'scanning' }
  const emit = (payload: unknown) => ipc.emit(channels.progress, { sender: 'private' }, payload)
  emit({ ...update, importId: 'old' })
  emit(update)
  deliver({ status: 'canceled' })
  expect(await result).toEqual({ status: 'canceled' })
  emit(update)
  expect(listener.mock.calls).toEqual([[update]])
  remove()
  expect(ipc.listenerCount(channels.progress)).toBe(0)
})

it('returns a lost reply without replaying the request or exposing the error', async () => {
  const invoke = vi.fn().mockRejectedValue(new Error('private path'))
  const api = importBridge(Object.assign(new EventEmitter(), { invoke }) as unknown as IpcRenderer)
  expect(await api.openCollection()).toEqual({ status: 'error', error: { code: 'IPC_FAILURE' } })
  const list = { viewId: 'view', projectId: 'project' }
  const record = { viewId: 'view', recordRef: 'record' }
  expect(await api.listRecords(list)).toEqual({ status: 'error', error: { code: 'IPC_FAILURE' } })
  expect(await api.getRecord(record)).toEqual({ status: 'error', error: { code: 'IPC_FAILURE' } })
  const evidence = { ...record, target: { kind: 'citation', citationId: 'item' } } as const
  expect(await api.openEvidence(evidence)).toEqual({
    status: 'error',
    error: { code: 'IPC_FAILURE' },
  })
  expect(invoke).toHaveBeenCalledTimes(4)
  expect(invoke.mock.calls.slice(1)).toEqual([
    [channels.listRecords, list],
    [channels.getRecord, record],
    [channels.openEvidence, evidence],
  ])
})

it('shares import progress and exclusion with a manual refresh, releasing the slot after a lost reply', async () => {
  const invoke = vi.fn().mockRejectedValue(new Error('private'))
  const ipc = Object.assign(new EventEmitter(), { invoke })
  const api = importBridge(ipc as unknown as IpcRenderer)
  const listener = vi.fn()
  const off = api.onImportProgress(listener)
  const pending = api.refreshCollection({ viewId: 'current' })
  const [channel, request] = invoke.mock.calls[0]
  expect(channel).toBe(channels.refreshCollection)
  expect(request).toEqual({ viewId: 'current', importId: expect.any(String) })
  const event = { stage: 'scanning', importId: request.importId }
  ipc.emit(channels.progress, {}, event)
  const busy = api.openCollection()
  expect(await pending).toEqual({ status: 'error', error: { code: 'IPC_FAILURE' } })
  expect(await busy).toMatchObject({ error: { code: 'IMPORT_BUSY' } })
  ipc.emit(channels.progress, {}, event)
  expect(listener.mock.calls).toEqual([[event]])
  off()
  expect(await api.openCollection()).toMatchObject({ error: { code: 'IPC_FAILURE' } })
  expect(invoke).toHaveBeenCalledTimes(2)
})

it('passes only the changed sync view and removes one listener at a time', () => {
  const ipc = new EventEmitter()
  const api = importBridge(ipc as unknown as IpcRenderer)
  const first = vi.fn()
  const second = vi.fn()
  const off = api.onSyncChanged(first)
  const remove = api.onSyncChanged(second)
  off()
  ipc.emit(channels.syncChanged, { sender: 'private' }, { viewId: 'view', preview: 'private' })
  expect(first).not.toHaveBeenCalled()
  expect(second.mock.calls).toEqual([[{ viewId: 'view' }]])
  remove()
  expect(ipc.listenerCount(channels.syncChanged)).toBe(0)
})
