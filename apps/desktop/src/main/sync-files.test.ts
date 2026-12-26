import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  chmod,
  mkdtemp,
  mkdir,
  writeFile,
  readFile,
  rename,
  symlink,
  rm,
  link,
  readdir,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished, vi } from 'vitest'
import type { SnapshotChange } from '@kiroku/records/sync'
import { authorizeRoot, publishSyncEntry, readSourceFile } from './source'
import { applySyncFiles, checkSyncFiles } from './sync-files'

const file = 'calendar/github-status.json'
const overview = 'calendar/README.md'
function change(path: string, before: string | null, after: string | null): SnapshotChange {
  return { path, before, after, projectId: 'demo', targets: [] }
}
async function fixture() {
  const home = await mkdtemp(join(tmpdir(), 'kiroku-sync-'))
  onTestFinished(() => rm(home, { recursive: true, force: true }))
  const path = (p: string) => join(home, 'records', p)
  await mkdir(path('calendar'), { recursive: true })
  const root = await authorizeRoot(path(''))
  const write = (p: string, text: string) => writeFile(path(p), text)
  const read = (p: string) => readFile(path(p), 'utf8')
  await write('records.json', 'declaration')
  const inputs = new Map([
    ['records.json', createHash('sha256').update('declaration').digest('hex')],
  ])
  return { path, root, inputs, read, write }
}
const allow = async () => {}
it('create, replace and remove shared snapshots with exact byte checks on both views', async () => {
  const { path, root, inputs, read, write } = await fixture()
  await write(overview, 'old')
  const batch = [
    change(file, null, '{}'),
    change(overview, 'old', '记录'),
    change('README.md', null, 'Root'),
  ]
  const authorize = vi.fn(allow)
  await checkSyncFiles(root, inputs, batch, false)
  await applySyncFiles(root, batch, authorize)
  expect(authorize).toHaveBeenCalledTimes(3)
  await checkSyncFiles(root, inputs, batch, true)
  expect(await read(file)).toBe('{}')
  expect(await read(overview)).toBe('记录')
  expect(await read('README.md')).toBe('Root')
  await applySyncFiles(root, [change(file, '{}', null)], allow)
  expect(await readdir(path('calendar'))).toEqual(['README.md'])
})
it('block a whole batch on a late conflict, changed input or edited bytes including a BOM', async () => {
  const { inputs, root, read, write } = await fixture()
  const batch = [change(file, null, '{}'), change(overview, 'old', 'new')]
  await write(overview, '\ufeffold')
  await expect(applySyncFiles(root, batch, allow)).rejects.toThrow('conflict')
  await expect(read(file)).rejects.toMatchObject({ code: 'ENOENT' })
  await write(overview, 'old')
  await write('records.json', 'changed')
  await expect(checkSyncFiles(root, inputs, batch, false)).rejects.toThrow('conflict')
  await expect(
    applySyncFiles(root, [change(overview, 'old', 'new')], async () => write(overview, 'edit')),
  ).rejects.toThrow('conflict')
  expect(await read(overview)).toBe('edit')
})
it.each([
  'alias',
  'symlink',
  'hard link',
  'directory',
  'parent link',
  'parent replaced',
  'root replaced',
  'occupied',
])('preserve competing files on %s', async (kind) => {
  const { path, root, write, read } = await fixture()
  await write('note', 'old')
  let before: string | null = 'old'
  if (kind === 'alias') await write('calendar/GITHUB-STATUS.json', 'old')
  else if (kind === 'symlink') await symlink(path('note'), path(file))
  else if (kind === 'hard link') await link(path('note'), path(file))
  else if (kind === 'directory') await mkdir(path(file))
  else if (kind === 'occupied') before = null
  else await write(file, 'old')
  const during = async () => {
    if (kind === 'parent link' || kind === 'parent replaced') {
      await rename(path('calendar'), path('other'))
      if (kind === 'parent link') await symlink(path('other'), path('calendar'))
      else {
        await mkdir(path('calendar'))
        await write(file, 'old')
      }
    }
    if (kind === 'root replaced') {
      await rename(path(''), path('../other'))
      await mkdir(path('calendar'), { recursive: true })
      await write(file, 'old')
    }
    if (kind === 'occupied') await write(file, 'mine')
  }
  await expect(applySyncFiles(root, [change(file, before, 'new')], during)).rejects.toThrow(
    'conflict',
  )
  if (kind === 'occupied') expect(await read(file)).toBe('mine')
  else if (kind === 'alias') expect(await read('calendar/GITHUB-STATUS.json')).toBe('old')
  else if (kind !== 'directory') expect(await read(file)).toBe('old')
  if (kind !== 'root replaced') expect(await read('note')).toBe('old')
})
it('require authorization before each output and detect a partial result on retry', async () => {
  const { root, inputs, read } = await fixture()
  const batch = [change(file, null, '{}'), change(overview, null, 'new')]
  let attempts = 0
  await expect(
    applySyncFiles(root, batch, async () => {
      if (++attempts === 2) throw new Error('revoked')
    }),
  ).rejects.toThrow('revoked')
  expect(await read(file)).toBe('{}')
  await expect(read(overview)).rejects.toMatchObject({ code: 'ENOENT' })
  for (const applied of [true, false])
    await expect(checkSyncFiles(root, inputs, batch, applied)).rejects.toThrow('conflict')
})
it('restrict sync to declared outputs and reject ambiguous batches', async () => {
  const { root } = await fixture()
  for (const path of [
    'records.json',
    'calendar/../README.md',
    '.git/README.md',
    'calendar/record.md',
    'github-status.json',
    '/README.md',
  ]) {
    await expect(applySyncFiles(root, [change(path, null, 'bad')], allow)).rejects.toThrow(
      'conflict',
    )
  }
  const create = change(file, null, '{}')
  await expect(applySyncFiles(root, [create, create], allow)).rejects.toThrow('conflict')
})

it('recheck the selected inode and bytes inside the native publication operation', async () => {
  const { root, write, path, read } = await fixture()
  await write('README.md', 'old')
  const { identity } = await readSourceFile(root, 'README.md')
  await write('README.md', 'new')
  await expect(publishSyncEntry(root, 'README.md', identity, 'old', 'proposed')).rejects.toThrow()
  expect(await read('README.md')).toBe('new')
  await rename(path('README.md'), path('other'))
  await write('README.md', 'old')
  await expect(publishSyncEntry(root, 'README.md', identity, 'old', null)).rejects.toThrow()
  await expect(publishSyncEntry(root, 'README.md', '', null, 'proposed')).rejects.toThrow()
  expect(await read('README.md')).toBe('old')
  expect(await readdir(path(''))).not.toContainEqual(expect.stringMatching(/^\.kiroku-sync-/))
})

it('protect executable mode edits on replacement and deletion', async () => {
  const { root, write, path, read } = await fixture()
  await write(file, 'original')
  await chmod(path(file), 0o755)
  for (const after of [null, 'updated']) {
    await expect(applySyncFiles(root, [change(file, 'original', after)], allow)).rejects.toThrow(
      'conflict',
    )
    const { identity } = await readSourceFile(root, file)
    const parent = {
      path: path('calendar'),
      identity: (await authorizeRoot(path('calendar'))).identity,
    }
    await expect(
      publishSyncEntry(parent, 'github-status.json', identity, 'original', after),
    ).rejects.toThrow()
    expect(await read(file)).toBe('original')
  }
})

it('remove the partial staging file when a write exceeds the process file limit', async () => {
  const { root, write, read, path } = await fixture()
  await write('README.md', 'old')
  const { identity } = await readSourceFile(root, 'README.md')
  const binding = join(import.meta.dirname, '../../out/native/source.node')
  // Keep the file size limit and SIGXFSZ handling in a disposable child.
  execFileSync('/bin/sh', [
    '-c',
    'trap "" XFSZ; ulimit -f 2 || exit 1; exec "$@"',
    'limit',
    process.execPath,
    '-e',
    `const [, binding, root, parent, original] = process.argv
     require(binding).accessEntry(root, parent, 'README.md', 'publish', original, 'old', 'x'.repeat(8192))
       .then(() => process.exitCode = 1, error => { if (error.code !== 'EACCES') throw error })`,
    binding,
    root.path,
    root.identity,
    identity,
  ])
  expect(await read('README.md')).toBe('old')
  expect(await readdir(path(''))).not.toContainEqual(expect.stringMatching(/^\.kiroku-sync-/))
})

it('keeps the original file when the collection disconnects before publication', async () => {
  const { root, read, write } = await fixture()
  await write(overview, 'original')
  const controller = new AbortController()
  await expect(
    applySyncFiles(
      root,
      [change(overview, 'original', 'new')],
      async () => controller.abort(),
      controller.signal,
    ),
  ).rejects.toMatchObject({ name: 'AbortError' })
  expect(await read(overview)).toBe('original')
})
