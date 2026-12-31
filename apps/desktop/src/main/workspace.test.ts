import type { IpcMainInvokeEvent, WebContents } from 'electron'
import type { Accounts } from './accounts'
import { randomUUID } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { resolve } from 'node:path'
import { expect, it, vi } from 'vitest'
import { channels } from '../shared/bridge'
import { parseRecord } from '@kiroku/records'
import { registerImports } from './ipc'
import { ParserWorker } from './parser-worker'
import { Workspace } from './workspace'

const calendar = async () => resolve(import.meta.dirname, '../../../../examples/records/records')
const silent = () => {}
const canceled = { status: 'error', error: { code: 'IMPORT_CANCELED' } }

it('distinguishes an accepted stop before publication from a late stop after publication', async () => {
  const workspace = new Workspace(async (batch) => batch.map((input) => parseRecord(input)))
  await workspace.open('first', calendar, silent)
  const previous = workspace.current!
  expect(previous.view.collection.sourceId).toBe('example-workspace')
  for (const stage of ['scanning', 'parsing', 'checking']) {
    const cancel = vi.fn()
    const result = await workspace.open(stage, calendar, (update) => {
      if (update.stage !== stage) return
      cancel(workspace.cancel(update.importId))
      cancel(workspace.cancel(update.importId))
    })
    expect(result).toEqual(canceled)
    expect(cancel.mock.calls).toEqual([[true], [false]])
    expect(workspace.current).toBe(previous)
  }
  const result = await workspace.open('new', calendar, silent)
  expect(result.status).toBe('ok')
  expect(workspace.cancel('new')).toBe(false)
  expect(workspace.current?.view.viewId).not.toBe(previous.view.viewId)
  for (const reference of previous.files.keys())
    expect(workspace.current?.files.has(reference)).toBe(false)
})

it('rejects overlap and discards a batch that completes after cancellation', async () => {
  let started!: () => void
  let complete!: () => void
  const running = new Promise<void>((resolve) => {
    started = resolve
  })
  const finish = new Promise<void>((resolve) => {
    complete = resolve
  })
  const workspace = new Workspace(async (batch) => {
    started()
    await finish
    return batch.map((input) => parseRecord(input))
  })
  const first = workspace.open('one', calendar, silent)
  await running
  expect(await workspace.open('two', calendar, silent)).toMatchObject({
    error: { code: 'IMPORT_BUSY' },
  })
  expect(workspace.cancel('two')).toBe(false)
  expect(workspace.cancel('one')).toBe(true)
  complete()
  expect(await first).toEqual(canceled)
  expect(workspace.current).toBeUndefined()
})

it('revokes a picker result on reload and never leaks a thrown exception', async () => {
  const workspace = new Workspace(async () => [])
  const picker = workspace.open('stale', calendar, silent)
  workspace.reset()
  expect(await picker).toEqual(canceled)
  expect(
    await workspace.open(
      'error',
      async () => {
        throw new Error('private path')
      },
      silent,
    ),
  ).toEqual({ status: 'error', error: { code: 'INTERNAL' } })
})

it('rejects unauthorized senders and extra fields for every workspace request', async () => {
  const handlers = new Map<
    string,
    (event: IpcMainInvokeEvent, ...args: unknown[]) => Promise<unknown>
  >()
  const frame = { url: 'file:///app/index.html', send: vi.fn(), detached: false }
  const contents = Object.assign(new EventEmitter(), {
    mainFrame: frame,
    isDestroyed: () => false,
    ipc: { handle: handlers.set.bind(handlers) },
  })
  const workspace = new Workspace(async () => [])
  const choose = vi.fn(async () => undefined)
  const cancel = vi.spyOn(workspace, 'cancel')
  const activated = vi.fn(async () => false)
  const openForm = vi.fn(async (_url: string) => {})
  const readWork = vi.fn(async () => ({ kind: 'thread', body: 'Private conversation' }))
  const accounts = { readWork, onLibraryDenied: () => () => {}, onSessionEnded: () => () => {} }
  registerImports(
    contents as unknown as WebContents,
    frame.url,
    workspace,
    choose,
    undefined,
    undefined,
    undefined,
    activated,
    accounts as unknown as Accounts,
    openForm,
  )
  const event = { sender: contents, senderFrame: frame }
  const work = (request: unknown) =>
    handlers.get(channels.githubWork)!(event as unknown as IpcMainInvokeEvent, {
      version: randomUUID(),
      request,
    })
  expect(await work({ kind: 'overview' })).toMatchObject({ error: { code: 'ACCESS_DENIED' } })
  expect(await work({ kind: 'overview', query: 'raw' })).toMatchObject({
    error: { code: 'INVALID_REQUEST' },
  })
  expect(readWork).not.toHaveBeenCalled()
  const form = handlers.get(channels.openTokenForm)!
  const invoke = (type: string) => form(event as unknown as IpcMainInvokeEvent, { type })
  expect(await invoke('classic')).toMatchObject({ error: { code: 'ACCESS_DENIED' } })
  activated.mockResolvedValue(true)
  expect(await work({ kind: 'browser', url: 'https://example.com/other' })).toMatchObject({
    error: { code: 'INVALID_REQUEST' },
  })
  readWork.mockImplementationOnce(async () => {
    frame.detached = true
    return { kind: 'thread', body: 'Private conversation' }
  })
  expect(await work({ kind: 'read', target: 'demo/transit#81' })).toEqual({
    status: 'error',
    error: { code: 'ACCESS_DENIED' },
  })
  frame.detached = false
  expect(await invoke('other')).toMatchObject({ error: { code: 'INVALID_REQUEST' } })
  await invoke('classic')
  await invoke('fine-grained')
  expect(openForm.mock.calls).toEqual([
    ['https://github.com/settings/tokens/new?description=Kiroku'],
    [
      'https://github.com/settings/personal-access-tokens/new?name=Kiroku&issues=read&pull_requests=read',
    ],
  ])
  const input = { importId: randomUUID() }
  const viewId = randomUUID()
  const evidence = {
    viewId,
    recordRef: randomUUID(),
    target: { kind: 'citation', citationId: randomUUID() },
  }
  const preview = handlers.get(channels.openEvidence)!
  expect(
    await preview(event as unknown as IpcMainInvokeEvent, {
      ...evidence,
      target: { ...evidence.target, path: 'private' },
    }),
  ).toMatchObject({ error: { code: 'INVALID_REQUEST' } })
  for (const [channel, request] of [
    [channels.openTokenForm, { type: 'classic' }],
    [channels.githubAccounts, { action: 'verify-cli', login: 'reader' }],
    [channels.githubAccounts, { action: 'verify-token', token: 'ghp_sentinel' }],
    [channels.githubAccounts, { action: 'remove', version: randomUUID(), confirmed: true }],
    [channels.githubWork, { version: randomUUID(), request: { kind: 'overview' } }],
    [channels.listConnections, {}],
    [
      channels.resumeCollection,
      { ...input, connectionId: randomUUID(), locate: false, language: 'en' },
    ],
    [channels.disconnectCollection, { connectionId: randomUUID() }],
    [channels.openCollection, input],
    [channels.refreshCollection, { ...input, viewId }],
    [channels.openEvidence, evidence],
    [channels.revealEvidence, { viewId, recordRef: evidence.recordRef, fileId: randomUUID() }],
    [channels.openWebLink, { viewId, recordRef: evidence.recordRef, linkId: 'a'.repeat(64) }],
    [channels.cancelImport, input],
    [channels.listRecords, { viewId, projectId: 'calendar' }],
    [channels.getRecord, { viewId, recordRef: randomUUID() }],
  ] as const) {
    const invoke = handlers.get(channel)!
    for (const bad of [
      { ...event, sender: {} },
      { ...event, senderFrame: { ...frame } },
      { ...event, senderFrame: null },
    ])
      expect(await invoke(bad as unknown as IpcMainInvokeEvent, request)).toMatchObject({
        error: { code: 'ACCESS_DENIED' },
      })
    for (const args of [[], [request, 1], [{ ...request, path: '/other' }], [{ importId: 'x' }]])
      expect(await invoke(event as unknown as IpcMainInvokeEvent, ...args)).toMatchObject({
        error: { code: 'INVALID_REQUEST' },
      })
  }
  expect(choose).not.toHaveBeenCalled()
  expect(cancel).not.toHaveBeenCalled()
  expect(
    await handlers.get(channels.openCollection)!(event as unknown as IpcMainInvokeEvent, input),
  ).toEqual({ status: 'canceled' })
})

it('reuses the same worker and can retry after an exception or an unexpected exit', async () => {
  const worker = new ParserWorker(
    new URL(
      'data:text/javascript,' +
        encodeURIComponent(`
    import {parentPort} from 'node:worker_threads'
    let calls = 0
    parentPort.on('message', ({id,batch})=>{
      if(batch[0].text === 'throw') throw new Error('private path')
      if(batch[0].text === 'exit') process.exit(1)
      parentPort.postMessage({id,facts:[{number:String(++calls)}]})
    })
  `),
    ),
  )
  const parse = (text: string) =>
    worker.parse([{ text, number: '001', directory: 'findings', recordRef: 'r' }])
  try {
    expect(await parse('first')).toMatchObject([{ number: '1' }])
    expect(await parse('second')).toMatchObject([{ number: '2' }])
    for (const fault of ['throw', 'exit']) {
      await expect(parse(fault)).rejects.toThrow('Parser stopped')
      expect(await parse('retry')).toMatchObject([{ number: '1' }])
    }
  } finally {
    await worker.close()
  }
})
