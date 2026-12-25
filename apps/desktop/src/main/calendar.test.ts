import {
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  realpath,
  rename,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished, vi } from 'vitest'
import type { ExampleAction } from '../shared/bridge'
import { parseRecord } from '../shared/records/parser'
import { Calendar } from './calendar'
import { Connections } from './connections'
import { authorizeRoot, createChild, createText } from './source'
import { Workspace } from './workspace'

async function setup() {
  const home = await realpath(await mkdtemp(join(tmpdir(), 'kiroku-calendar-')))
  onTestFinished(() => rm(home, { recursive: true, force: true }))
  const profile = join(home, 'profile')
  await mkdir(profile)
  const parent = join(home, 'Kiroku')
  const root = join(parent, 'examples')
  const choose = vi.fn<() => Promise<string | undefined>>().mockResolvedValue(undefined)
  const reveal = vi.fn()
  const launch = () => {
    const connections = new Connections(profile)
    const workspace = new Workspace(
      async (batch) => batch.map((input) => parseRecord(input)),
      undefined,
      connections,
    )
    const calendar = new Calendar(workspace, connections, home, choose, reveal)
    const run = (action: ExampleAction) => calendar.run(action, 'open', () => {})
    return { run, workspace, connections, calendar }
  }
  return { launch, home, root, parent, profile, choose, reveal, ...launch() }
}

it('opens 001 once requested and keeps the edited copy separate after disconnect and restart', async () => {
  const { launch, root, run, connections, workspace, reveal, profile } = await setup()
  expect((await connections.list()).firstUse).toBe(true)
  await expect(readdir(root)).rejects.toMatchObject({ code: 'ENOENT' })
  const opened = await run('open')
  expect(opened).toMatchObject({
    status: 'ok',
    data: {
      collection: { label: 'Calendar Example' },
      projects: [{ recordCount: 8 }],
      initialRecord: { number: '001' },
    },
  })
  if (opened.status !== 'ok') throw new Error('Missing example')
  const id = opened.data.collection.sourceId
  expect(id).not.toBe('example-workspace')
  const file = join(profile, 'workspace', 'connections.json')
  expect(JSON.parse(await readFile(file, 'utf8'))).toMatchObject({
    version: 1,
    examples: [{ path: root, sourceId: id }],
  })
  const project = join(root, 'calendar')
  expect(await readFile(join(project, 'evidence/travel/README.md'), 'utf8')).toContain('#')
  const path = join(project, 'findings/002-lost-scroll-position/record.md')
  const edited = (await readFile(path, 'utf8')).replace(/^#.*/, '# Edited heading')
  await writeFile(path, edited)
  await workspace.disconnect(opened.data.connectionId!)
  const next = launch()
  expect(await next.connections.list()).toMatchObject({ items: [], firstUse: false })
  expect(await next.run('open')).toMatchObject({
    status: 'prompt',
    data: { kind: 'existing', count: 8, added: 0, edited: 1 },
  })
  const added = join(project, 'improvements/009-extra')
  await mkdir(added)
  await writeFile(join(added, 'record.md'), '# Extra record\n')
  expect(await next.run('reveal')).toMatchObject({
    data: { kind: 'existing', count: 9, added: 1, edited: 1 },
  })
  expect(reveal).toHaveBeenCalledWith(root)
  expect(await next.run('fresh')).toMatchObject({ data: { destination: root + '-2' } })
  const fresh = await next.run('create')
  if (fresh.status !== 'ok') throw new Error('Missing fresh copy')
  expect(fresh.data.collection.sourceId).not.toBe(id)
  expect(fresh.data.projects[0].recordCount).toBe(8)
  await next.run('open')
  expect(await next.run('reconnect')).toMatchObject({
    data: { collection: { sourceId: id }, projects: [{ recordCount: 9 }] },
  })
  expect(await readFile(path, 'utf8')).toBe(edited)
  expect((await next.connections.list()).items.map((row) => row.path)).toEqual([root + '-2', root])
  await next.workspace.disconnect(fresh.data.connectionId!)
  expect(await launch().run('open')).toMatchObject({
    data: { kind: 'existing', path: root + '-2' },
  })
})

it('does not recreate a removed example or infer setup from the absence of connections', async () => {
  const { root, run, launch, workspace } = await setup()
  const opened = await run('open')
  if (opened.status !== 'ok') throw new Error('Missing example')
  await workspace.disconnect(opened.data.connectionId!)
  await rm(root, { recursive: true })
  expect(await launch().connections.list()).toMatchObject({ firstUse: false, items: [] })
  await expect(readdir(root)).rejects.toMatchObject({ code: 'ENOENT' })
})

it('requests another confirmation when the proposed location becomes occupied and never follows a substituted parent', async () => {
  const { root, run, choose, home } = await setup()
  await mkdir(root, { recursive: true })
  const proposal = await run('open')
  expect(proposal).toMatchObject({ data: { kind: 'occupied', destination: root + '-2' } })
  expect(await run('change')).toEqual(proposal)
  await mkdir(root + '-2')
  expect(await run('create')).toMatchObject({ data: { kind: 'taken', destination: root + '-3' } })
  expect(await readdir(root + '-2')).toEqual([])
  expect(await readdir(root)).toEqual([])
  const destination = join(home, 'chosen'),
    other = join(home, 'other')
  await mkdir(destination)
  await mkdir(other)
  choose.mockResolvedValueOnce(destination)
  expect(await run('change')).toMatchObject({
    data: { destination: join(destination, 'examples') },
  })
  await rename(destination, destination + '-old')
  await symlink(other, destination)
  expect(await run('create')).toMatchObject({ data: { kind: 'denied' } })
  expect(await readdir(other)).toEqual([])
})

it('requires the original root and declaration for reconnect and protects private app data', async () => {
  const { root, profile, launch, run, choose, workspace } = await setup()
  const opened = await run('open')
  if (opened.status !== 'ok') throw new Error('Missing example')
  await workspace.disconnect(opened.data.connectionId!)
  const next = launch()
  expect(await next.run('open')).toMatchObject({ data: { kind: 'existing' } })
  await writeFile(
    join(root, 'records.json'),
    '{"type":"records","schemaVersion":1,"id":"unexpected","projects":[]}',
  )
  expect(await next.run('reconnect')).toMatchObject({ status: 'error' })
  expect(next.workspace.current).toBeUndefined()
  expect(await next.run('open')).toMatchObject({ data: { kind: 'occupied' } })
  choose.mockResolvedValueOnce(profile)
  const response = await next.run('change')
  expect(response).toMatchObject({ status: 'prompt' })
  expect(await next.run('create')).toMatchObject({ status: 'error' })
  await expect(readdir(join(profile, 'examples'))).rejects.toMatchObject({ code: 'ENOENT' })
})

it('protects the disconnected example, including selected subfolders, and blocks a damaged workspace', async () => {
  const { launch, root, run, choose, workspace, profile } = await setup()
  const original = await run('open')
  if (original.status !== 'ok') throw new Error('Missing example')
  await workspace.disconnect(original.data.connectionId!)
  const next = launch()
  await next.run('open')
  await next.run('fresh')
  const parent = join(root, 'calendar')
  choose.mockResolvedValueOnce(parent)
  expect(await next.run('change')).toMatchObject({ status: 'prompt', data: { kind: 'denied' } })
  expect(await next.run('create')).toMatchObject({ status: 'error' })
  await expect(readdir(join(parent, 'examples'))).rejects.toMatchObject({ code: 'ENOENT' })
  await writeFile(join(profile, 'workspace', 'connections.json'), '{')
  expect(await next.run('open')).toMatchObject({ status: 'error' })
  expect(await launch().run('open')).toMatchObject({ status: 'error' })
  await expect(readdir(root + '-2')).rejects.toMatchObject({ code: 'ENOENT' })
})

it('will not create through a link or reuse a directory replaced by a link', async () => {
  const { parent, home, run } = await setup()
  const other = join(home, 'other')
  await mkdir(other)
  await symlink(other, parent)
  expect(await run('open')).toMatchObject({ status: 'prompt', data: { kind: 'denied' } })
  expect(await readdir(other)).toEqual([])
})

it('cancels inspection without publishing a copy or falling through to creation', async () => {
  const { calendar, workspace, run, connections, root } = await setup()
  const opened = await run('open')
  if (opened.status !== 'ok') throw new Error('Missing example')
  await workspace.disconnect(opened.data.connectionId!)
  const result = await calendar.run('open', 'scan', () => calendar.cancel('scan'))
  expect(result).toMatchObject({ error: { code: 'IMPORT_CANCELED' } })
  expect((await connections.list()).items).toEqual([])
  expect(await run('open')).toMatchObject({ data: { kind: 'existing', path: root } })
})

it('revokes a pending launch when the document is replaced', async () => {
  const { calendar, run, connections, parent } = await setup()
  const pending = run('open')
  calendar.reset()
  expect(await pending).toMatchObject({ error: { code: 'IMPORT_CANCELED' } })
  await expect(readdir(parent)).rejects.toMatchObject({ code: 'ENOENT' })
  expect((await connections.list()).firstUse).toBe(true)
})

it('remembers the new location when a disconnected example is opened as an existing collection', async () => {
  const { run, workspace, root, home, launch } = await setup()
  const first = await run('open')
  if (first.status !== 'ok') throw new Error('Missing example')
  await workspace.disconnect(first.data.connectionId!)
  const moved = join(home, 'renamed')
  await rename(root, moved)
  const reopened = await workspace.open(
    'manual',
    async () => moved,
    () => {},
  )
  if (reopened.status !== 'ok') throw new Error('Missing moved example')
  expect(reopened.data.collection.label).toBe('Calendar Example')
  await workspace.disconnect(reopened.data.connectionId!)
  const next = launch()
  expect(await next.run('open')).toMatchObject({
    status: 'prompt',
    data: { kind: 'existing', path: moved },
  })
  expect(await next.connections.mayCreate(join(moved, 'calendar', 'examples'))).toBe(false)
  expect(await next.run('reconnect')).toMatchObject({
    data: { collection: { sourceId: first.data.collection.sourceId } },
  })
  await expect(readdir(root)).rejects.toMatchObject({ code: 'ENOENT' })
})

it('refuses an occupied child and never writes through a replacement directory', async () => {
  const { home } = await setup()
  const base = await authorizeRoot(home)
  const child = await createChild(base, 'example')
  await expect(createChild(base, 'example')).rejects.toMatchObject({ code: 'EEXIST' })
  await rename(child.path, child.path + '-old')
  await mkdir(child.path)
  await expect(createText(child, 'record.md', 'example')).rejects.toMatchObject({ code: 'EACCES' })
  expect(await readdir(child.path)).toEqual([])
  expect((await readdir(home)).sort()).toEqual(['example', 'example-old', 'profile'])
})
