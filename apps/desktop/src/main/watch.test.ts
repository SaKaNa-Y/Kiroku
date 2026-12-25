import { mkdir, mkdtemp, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { EventEmitter } from 'node:events'
import { resolve } from 'node:path'
import type { FSWatcher } from 'chokidar'
import { afterEach, expect, it, vi } from 'vitest'
import { parseRecord } from '../shared/records/parser'
import { CollectionWatch } from './watch'
import { Workspace } from './workspace'

const choose = async () => resolve(import.meta.dirname, '../../../../examples/records/records')
const silent = () => {}
function setup() {
  const handles: FSWatcher[] = []
  const notify = vi.fn()
  const watcher = new CollectionWatch(notify, () => {
    const handle = Object.assign(new EventEmitter(), {
      close: vi.fn(async () => {}),
    }) as unknown as FSWatcher
    handles.push(handle)
    return handle
  })
  const workspace = new Workspace(async (batch) => batch.map((input) => parseRecord(input)))
  workspace.watch = watcher
  return { workspace, handles, notify }
}
afterEach(() => {
  vi.useRealTimers()
})

it('coalesces a burst, retains a pending notice and rejects events from the previous folder', async () => {
  const { workspace, handles, notify } = setup()
  await workspace.open('first', choose, silent)
  const first = workspace.current!.view.viewId
  vi.useFakeTimers()
  handles[0].emit('ready')
  for (let i = 0; i < 5; i++) {
    vi.advanceTimersByTime(300)
    handles[0].emit('change', 'record.md')
    handles[0].emit('all', 'change', 'record.md')
  }
  expect(notify.mock.calls).toEqual([[first, false]])
  vi.advanceTimersByTime(500)
  expect(notify).toHaveBeenLastCalledWith(first)
  await workspace.open('second', choose, silent)
  expect(handles[0].close).toHaveBeenCalledOnce()
  notify.mockClear()
  handles[0].emit('all', 'change', 'record.md')
  vi.advanceTimersByTime(1000)
  expect(notify).not.toHaveBeenCalled()
  expect(await workspace.refresh('stale', first, silent, true)).toMatchObject({
    error: { code: 'STALE_VIEW' },
  })
  workspace.reset()
  expect(handles[1].close).toHaveBeenCalledOnce()
})

it('keeps the badge through a successful read and a failed restart until ready', async () => {
  const { workspace, handles, notify } = setup()
  await workspace.open('one', choose, silent)
  const initial = workspace.current!.view.viewId
  handles[0].emit('error', new Error('offline'))
  expect(notify).toHaveBeenLastCalledWith(initial, true)
  await workspace.refresh('manual', initial, silent)
  const next = workspace.current!.view.viewId
  expect(next).not.toBe(initial)
  expect(notify).toHaveBeenLastCalledWith(next, true)
  await workspace.refresh('retry', next, silent, true)
  handles[1].emit('error', new Error('offline'))
  await workspace.refresh('retry2', workspace.current!.view.viewId, silent, true)
  const latest = workspace.current!.view.viewId
  expect(notify).toHaveBeenLastCalledWith(latest, true)
  handles[2].emit('ready')
  expect(notify).toHaveBeenLastCalledWith(latest, false)
  workspace.reset()
})

it('discards a scan interrupted by another edit and stops pending work on cancellation', async () => {
  const { workspace, handles, notify } = setup()
  await workspace.open('one', choose, silent)
  let scans = 0
  const view = workspace.current!.view
  const result = await workspace.refresh('two', view.viewId, (update) => {
    if (update.stage === 'scanning' && ++scans === 1) handles[0].emit('all', 'change', 'a.md')
  })
  expect(result.status).toBe('ok')
  expect(scans).toBe(2)
  expect(handles).toHaveLength(1)
  const current = workspace.current!
  vi.useFakeTimers()
  notify.mockClear()
  const canceled = await workspace.refresh('three', current.view.viewId, () => {
    handles[0].emit('all', 'change', 'b.md')
    workspace.cancel('three')
  })
  expect(canceled).toMatchObject({ error: { code: 'IMPORT_CANCELED' } })
  expect(workspace.current).toBe(current)
  vi.advanceTimersByTime(1000)
  expect(notify).not.toHaveBeenCalled()
  handles[0].emit('all', 'change', 'later.md')
  vi.advanceTimersByTime(500)
  expect(notify).toHaveBeenCalledWith(current.view.viewId)
  workspace.reset()
})

it('observes a newly declared folder after an incomplete checkout and ignores unrelated trees', async () => {
  const root = await mkdtemp(join(tmpdir(), 'kiroku-watch-'))
  const file = join(root, 'records.json')
  const manifest = (projects: string[]) =>
    JSON.stringify({
      type: 'records',
      schemaVersion: 1,
      id: 'one',
      projects: projects.map((path) => ({ id: path, path })),
    })
  const workspace = new Workspace(async (batch) => batch.map((input) => parseRecord(input)))
  const notices: string[] = []
  let revoked: string | undefined
  const ready = vi.fn()
  workspace.watch = new CollectionWatch((id, failed) => {
    if (failed === undefined) notices.push(id)
    else if (failed === 'revoked') revoked = id
    else if (!failed) ready()
  })
  try {
    await writeFile(file, manifest([]))
    await workspace.open('one', async () => root, silent)
    const id = workspace.current!.view.viewId
    await vi.waitFor(() => expect(notices).toContain(id), { timeout: 3000 })
    await writeFile(file, manifest(['travel.tmp']))
    const result = await workspace.refresh('partial', id, silent)
    expect(result.status).toBe('error')
    await vi.waitFor(() => expect(ready).toHaveBeenCalledTimes(2))
    // Consume the readiness check before testing which directories the watcher sees.
    await workspace.refresh('check', id, silent)
    notices.length = 0
    await mkdir(join(root, 'other'))
    await new Promise((resolve) => setTimeout(resolve, 750))
    expect(notices).toEqual([])
    await mkdir(join(root, 'shared.tmp'))
    await mkdir(join(root, 'travel.tmp/findings/001-plan.tmp'), { recursive: true })
    await writeFile(
      join(root, 'travel.tmp/findings/001-plan.tmp/record.md'),
      '# Plan\n\n[Report](../../../shared.tmp/report.md)',
    )
    await vi.waitFor(() => expect(notices).toContain(id), { timeout: 3500 })
    expect(await workspace.refresh('complete', id, silent)).toMatchObject({
      status: 'ok',
      data: { projects: [{ path: 'travel.tmp' }] },
    })
    const active = workspace.current!
    await vi.waitFor(() => expect(ready.mock.calls.length).toBeGreaterThanOrEqual(3))
    await workspace.refresh('ready', active.view.viewId, silent)
    notices.length = 0
    const current = workspace.current!
    await writeFile(join(root, 'travel.tmp/findings/001-plan.tmp/record.md'), '# Updated plan')
    await vi.waitFor(() => expect(notices).toContain(current.view.viewId), { timeout: 3000 })
    workspace.watch.consume()
    notices.length = 0
    await writeFile(join(root, 'shared.tmp/report.md'), 'Changed')
    await vi.waitFor(() => expect(notices).toContain(current.view.viewId), { timeout: 3000 })
    await writeFile(file, manifest([]).replace('"one"', '"replacement"'))
    const recordRef = Array.from(current.files.keys())[0]
    expect(await workspace.getRecord({ viewId: current.view.viewId, recordRef })).toMatchObject({
      error: { code: 'STALE_VIEW' },
    })
    expect(workspace.current).toBeUndefined()
    expect(revoked).toBe(current.view.viewId)
  } finally {
    workspace.reset()
    await rm(root, { recursive: true, force: true })
  }
}, 12000)

it('watches the same directory that the importer accepts on case-insensitive volumes', async ({
  skip,
}) => {
  const root = await mkdtemp(join(tmpdir(), 'kiroku-case-'))
  const workspace = new Workspace(async (batch) => batch.map((input) => parseRecord(input)))
  const notify = vi.fn()
  workspace.watch = new CollectionWatch(notify)
  try {
    const folder = join(root, 'Travel/findings/001-plan')
    await mkdir(folder, { recursive: true })
    if (!(await stat(join(root, 'travel')).catch(() => undefined))) return skip()
    await writeFile(
      join(root, 'Records.json'),
      JSON.stringify({
        type: 'records',
        schemaVersion: 1,
        id: 'one',
        projects: [{ id: 'one', path: 'travel' }],
      }),
    )
    const file = join(folder, 'record.md')
    await writeFile(file, '# Plan')
    await workspace.open('open', async () => root, silent)
    const id = workspace.current!.view.viewId
    await vi.waitFor(() => expect(notify).toHaveBeenCalledWith(id), { timeout: 3000 })
    workspace.watch.consume()
    notify.mockClear()
    await writeFile(file, '# New plan')
    await vi.waitFor(() => expect(notify).toHaveBeenCalledWith(id), { timeout: 3000 })
    workspace.watch.consume()
    notify.mockClear()
    await rm(join(root, 'Travel'), { recursive: true })
    await vi.waitFor(() => expect(notify).toHaveBeenCalledWith(id), { timeout: 3000 })
    workspace.watch.consume()
    notify.mockClear()
    await rm(join(root, 'Records.json'))
    await vi.waitFor(() => expect(notify).toHaveBeenCalledWith(id), { timeout: 3000 })
  } finally {
    await workspace.watch.close()
    await rm(root, { recursive: true, force: true })
  }
}, 12000)
