import type { IpcMainInvokeEvent, WebContents } from 'electron'
import { randomUUID } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { expect, it, vi } from 'vitest'
import { channels } from '../shared/bridge'
import type { RecordsSync } from './sync'
import type { Workspace } from './workspace'
import { registerImports } from './ipc'

function fixture() {
  const events = new EventEmitter()
  const request = vi.fn(async () => ({ folder: 'private' }))
  const sync = {
    request,
    subscribe(listener: (id: string) => void) {
      events.on('change', listener)
      return () => events.off('change', listener)
    },
  }
  function open(connectionId: string) {
    const view = { viewId: randomUUID(), connectionId }
    const workspace = { current: { view }, reset: vi.fn() }
    const handlers = new Map<
      string,
      (event: IpcMainInvokeEvent, input: unknown) => Promise<unknown>
    >()
    const frame = { url: 'file:///index.html', detached: false, send: vi.fn() }
    const contents = Object.assign(new EventEmitter(), {
      ipc: { handle: handlers.set.bind(handlers) },
      mainFrame: frame,
      isDestroyed: () => false,
    })
    registerImports(
      contents as unknown as WebContents,
      frame.url,
      workspace as unknown as Workspace,
      async () => undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      sync as unknown as RecordsSync,
    )
    function read(viewId = view.viewId, previewId?: string) {
      const event = { sender: contents, senderFrame: frame }
      return handlers.get(channels.sync)!(event as unknown as IpcMainInvokeEvent, {
        action: 'status',
        previewId,
        viewId,
      })
    }
    return { contents, frame, view, read, workspace }
  }
  return { events, request, open }
}

it('sends only a view ID to the current trusted frame of each affected window', () => {
  const { events, open } = fixture()
  const a = open('a')
  const b = open('b')
  events.emit('change', 'a')
  expect(a.frame.send.mock.calls).toEqual([[channels.syncChanged, { viewId: a.view.viewId }]])
  expect(b.frame.send).not.toHaveBeenCalled()
  a.frame.detached = true
  events.emit('change', 'a')
  a.frame.detached = false
  a.frame.url = 'file:///other.html'
  events.emit('change', 'a')
  expect(a.frame.send).toHaveBeenCalledOnce()
  b.contents.emit('destroyed')
  events.emit('change', 'b')
  expect(b.frame.send).not.toHaveBeenCalled()
  a.contents.emit('destroyed')
  expect(events.listenerCount('change')).toBe(0)
})

it('refuses cross-window reads and checks view ownership again before returning status', async () => {
  const { open, request } = fixture()
  const a = open('a')
  const b = open('b')
  const denied = { status: 'error', error: { code: 'ACCESS_DENIED' } }
  expect(await a.read(b.view.viewId)).toEqual(denied)
  expect(request).not.toHaveBeenCalled()
  expect(await b.read()).toEqual({ status: 'ok', data: { folder: 'private' } })
  const reply = a.read()
  a.workspace.current = b.workspace.current
  expect(await reply).toEqual(denied)
  expect(request).toHaveBeenCalledTimes(2)
})

it('accepts preview IDs only as validated inputs to the same authorized read', async () => {
  const { open, request } = fixture()
  const a = open('a')
  expect(await a.read(undefined, 'wrong')).toMatchObject({ error: { code: 'INVALID_REQUEST' } })
  expect(request).not.toHaveBeenCalled()
  const previewId = randomUUID()
  await a.read(undefined, previewId)
  expect(request).toHaveBeenCalledWith(
    a.workspace.current,
    { action: 'status', viewId: a.view.viewId, previewId },
    expect.any(Function),
  )
})

it.each([
  ['invalid-preview', 'INVALID_REQUEST'],
  ['access-changed', 'ACCESS_DENIED'],
  ['sign-in', 'ACCESS_DENIED'],
  ['storage error', 'INTERNAL'],
])('maps a preview read failure (%s) without leaking its details', async (reason, code) => {
  const { open, request } = fixture()
  request.mockRejectedValueOnce(new Error(reason))
  expect(await open('a').read(undefined, randomUUID())).toEqual({
    status: 'error',
    error: { code },
  })
})
