import { CollectionWatch } from './watch'
import { mkdir, mkdtemp, readFile, realpath, rename, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished, vi } from 'vitest'
import { Connections } from './connections'
import { Workspace } from './workspace'

async function setup() {
  const home = await realpath(await mkdtemp(join(tmpdir(), 'kiroku-connections-')))
  onTestFinished(() => rm(home, { recursive: true, force: true }))
  const profile = join(home, 'profile')
  await mkdir(profile)
  const connections = new Connections(profile)
  const workspace = new Workspace(async () => [], undefined, connections)
  const manifest = (path: string, id = 'example') =>
    writeFile(
      join(path, 'records.json'),
      JSON.stringify({ type: 'records', schemaVersion: 1, id, projects: [] }),
    )
  const create = async (name: string) => {
    const path = join(home, name, 'Records')
    await mkdir(path, { recursive: true })
    await manifest(path)
    return path
  }
  const a = await create('a')
  const b = await create('b')
  const open = (path: string) =>
    workspace.open(
      'new',
      async () => path,
      () => {},
    )
  const file = join(profile, 'workspace', 'connections.json')
  return { home, profile, connections, workspace, manifest, a, b, open, file }
}

it('rechecks both folder and source identity before resuming a saved copy', async () => {
  const { a, b, open, profile, manifest, connections, workspace } = await setup()
  await open(a)
  await open(b)
  const [first, second] = (await connections.list()).items
  expect(first.label).toBe(second.label)
  expect(first.path).toBe(a)
  expect(second.path).toBe(b)
  const restart = new Workspace(async () => [], undefined, new Connections(profile))
  expect(restart.current).toBeUndefined()
  const choose = vi.fn(async () => a)
  const resume = (connectionId: string) =>
    restart.open('resume', choose, () => {}, {
      connectionId,
      locate: false,
      language: 'en',
      confirm: async () => true,
    })
  expect(await resume(first.id)).toMatchObject({ status: 'ok', data: { connectionId: first.id } })
  expect(choose).not.toHaveBeenCalled()
  await manifest(b, 'unrelated')
  expect(await resume(second.id)).toMatchObject({ error: { code: 'IMPORT_FAILED' } })
  await rename(b, b + '-old')
  await mkdir(b)
  await manifest(b)
  expect(await resume(second.id)).toMatchObject({ error: { code: 'BINDING_CHANGED' } })
  expect(restart.current?.root.path).toBe(a)
  expect((await restart.connections!.list()).last).toBe(first.id)
  expect(
    await workspace.listRecords({ viewId: workspace.current!.view.viewId, projectId: 'x' }),
  ).toEqual({ status: 'error', error: { code: 'STALE_VIEW' } })
  expect(workspace.current).toBeUndefined()
})

it('requires a matching source and confirmation to move a binding and retires only its key', async () => {
  const { a, b, open, connections, workspace, manifest } = await setup()
  await open(a)
  const id = workspace.current!.view.connectionId!
  const initial = await connections.find(id)
  const locate = (allow: boolean) =>
    workspace.open(
      'locate',
      async () => b,
      () => {},
      {
        connectionId: id,
        locate: true,
        language: 'en',
        confirm: async (old, next) => allow && old === a && next === b,
      },
    )
  expect(await locate(false)).toEqual({ status: 'canceled' })
  await manifest(b, 'unrelated')
  expect(await locate(true)).toMatchObject({ error: { code: 'IMPORT_FAILED' } })
  expect(await connections.find(id)).toEqual(initial)
  await manifest(b)
  expect(await locate(true)).toMatchObject({ status: 'ok' })
  expect((await connections.find(id))?.path).toBe(b)
  expect((await connections.find(id))?.cacheKey).not.toBe(initial?.cacheKey)
  const remove = vi.fn(async () => {})
  await connections.cleanup(remove)
  expect(remove.mock.calls).toEqual([[initial?.cacheKey]])
})

it('revokes access before saving, keeps failed disconnects retryable and never resumes another folder', async () => {
  const { a, b, open, connections, workspace, profile } = await setup()
  await open(a)
  await open(b)
  const [one, two] = (await connections.list()).items
  const current = workspace.current
  await workspace.disconnect(one.id)
  expect(workspace.current).toBe(current)
  const key = (await connections.find(two.id))?.cacheKey
  const dir = join(profile, 'workspace')
  await rename(dir, dir + '-old')
  const suspend = vi.fn()
  const pending = workspace.disconnect(two.id, suspend)
  expect(suspend).toHaveBeenCalledOnce()
  expect(workspace.current).toBeUndefined()
  expect(await pending).toEqual({ status: 'error', error: { code: 'SAVE_FAILED' } })
  await rename(dir + '-old', dir)
  expect((await new Connections(profile).list()).items).toEqual([two])
  expect(await workspace.disconnect(two.id)).toEqual({ status: 'ok', data: true })
  expect((await connections.list()).items).toEqual([])
  await open(b)
  const fresh = await connections.find(workspace.current!.view.connectionId!)
  expect(fresh?.cacheKey).not.toBe(key)
  await connections.cleanup(async () => {
    throw new Error('busy')
  })
  const remove = vi.fn(async () => {})
  await new Connections(profile).cleanup(remove)
  expect(remove).toHaveBeenCalledWith(key)
  expect(remove).not.toHaveBeenCalledWith(fresh?.cacheKey)
})

it('preserves unreadable or newer workspace state and retries after repair', async () => {
  const { a, file, profile, open, connections, workspace } = await setup()
  await mkdir(join(profile, 'workspace'), { recursive: true })
  for (const bytes of ['{', '{"version":2,"bindings":[],"retired":[],"examples":[]}']) {
    await writeFile(file, bytes)
    await expect(connections.list()).rejects.toThrow()
    expect(await open(a)).toMatchObject({ error: { code: 'SAVE_FAILED' } })
    expect(await readFile(file, 'utf8')).toBe(bytes)
  }
  await writeFile(file, '{"version":1,"bindings":[],"retired":[]}')
  expect(await open(a)).toMatchObject({ status: 'ok' })
  await writeFile(file, '{')
  await expect(connections.disconnect(workspace.current!.view.connectionId!)).rejects.toThrow()
  expect(await readFile(file, 'utf8')).toBe('{')
})

it('retains the live grant during an incomplete save and revokes it for a new source', async () => {
  const { a, workspace, manifest, open } = await setup()
  await open(a)
  const active = workspace.current!
  const watcher = new CollectionWatch(() => {})
  workspace.watch = watcher
  const revoke = vi.spyOn(watcher, 'revoke')
  const list = () => workspace.listRecords({ viewId: active.view.viewId, projectId: 'missing' })
  await writeFile(join(a, 'records.json'), '{')
  expect(await list()).toMatchObject({ error: { code: 'STALE_VIEW' } })
  expect(workspace.current).toBe(active)
  expect(revoke).not.toHaveBeenCalled()
  await manifest(a)
  expect(await list()).toMatchObject({ error: { code: 'INVALID_REQUEST' } })
  await manifest(a, 'other')
  expect(await list()).toMatchObject({ error: { code: 'STALE_VIEW' } })
  expect(revoke).toHaveBeenCalledOnce()
  expect(workspace.current).toBeUndefined()
})

it('preserves invalid UTF-8 in a saved path and accepts a literal replacement character', async () => {
  const { a, b, file, profile, open } = await setup()
  await open(a)
  const bytes = await readFile(file)
  const offset = bytes.indexOf('/Records')
  expect(offset).toBeGreaterThan(0)
  bytes[offset + 1] = 0xff
  await writeFile(file, bytes)

  const restart = new Connections(profile)
  await expect(restart.list()).rejects.toThrow()
  const workspace = new Workspace(async () => [], undefined, restart)
  const result = await workspace.open(
    'new',
    async () => b,
    () => {},
  )
  expect(result).toMatchObject({ error: { code: 'SAVE_FAILED' } })
  expect(await readFile(file)).toEqual(bytes)

  await writeFile(file, bytes.toString('utf8'))
  expect((await restart.list()).items[0].path).toBe(a.replace('/Records', '/�ecords'))
})
