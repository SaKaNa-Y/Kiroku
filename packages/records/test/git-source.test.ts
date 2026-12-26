import { recordsGit } from '#src/git-transaction'
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { cp, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { type TestContext } from 'node:test'
import { promisify } from 'node:util'
import { readCollection } from '@kiroku/records'
import { readSnapshotFiles } from '@kiroku/records/sync'
import { gitSource } from '#src/git-source'

async function repository(t: TestContext) {
  const cwd = await mkdtemp(join(tmpdir(), 'kiroku-tree-'))
  t.after(() => rm(cwd, { recursive: true, force: true }))
  const git = async (args: string[]) =>
    (
      await promisify(execFile)('git', ['-c', 'core.hooksPath=/dev/null', ...args], {
        cwd,
        encoding: 'buffer',
        env: { PATH: process.env.PATH, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' },
      })
    ).stdout
  await git(['init', '-q'])
  async function commit() {
    await git(['add', '.'])
    await git([
      '-c',
      'user.name=Test',
      '-c',
      'user.email=test@example.org',
      'commit',
      '-qm',
      'Fixture',
    ])
    return (await git(['rev-parse', 'HEAD'])).toString().trim()
  }
  return { cwd, git, commit }
}

test('read the selected commit after a branch update, staged changes and local edits', async (t) => {
  const { cwd, git, commit } = await repository(t)
  await cp(join(import.meta.dirname, '../../../examples/records/records'), cwd, { recursive: true })
  const snapshot = '{"schemaVersion":1,"targets":{}}'
  const file = join(cwd, 'calendar/github-status.json')
  await writeFile(file, snapshot)
  const revision = await commit()
  await writeFile(file, 'new HEAD')
  await commit()
  await writeFile(join(cwd, 'records.json'), 'invalid')
  await git(['add', 'records.json'])
  await writeFile(file, 'local edit')
  const source = await gitSource(recordsGit(cwd), revision, 'Calendar')
  const collection = await readCollection(source)
  assert.equal(collection.files.size, 8)
  assert.deepEqual(collection.report.diagnostics, [])
  const files = await readSnapshotFiles(source, collection.projects)
  assert.equal(files.get('example-calendar'), snapshot)
  assert.equal((await git(['show', ':records.json'])).toString(), 'invalid')
})

test('distinguish identical entries and refuse links, invalid text and mutable refs', async (t) => {
  const { cwd, git, commit } = await repository(t)
  await writeFile(join(cwd, 'one'), 'same')
  const name = 'two\t三\n'
  await writeFile(join(cwd, name), 'same')
  await writeFile(join(cwd, 'invalid'), Buffer.from([0xff]))
  await symlink('one', join(cwd, 'link'))
  const revision = await commit()
  await assert.rejects(gitSource(git, 'HEAD', 'Example'), /full Git object ID/)
  const source = await gitSource(git, revision, 'Example')
  const read = (path: string) => source.readSourceFile(path, new AbortController().signal)
  const first = await read('one')
  const second = await read(name)
  assert.notEqual(first.identity, second.identity)
  assert.equal(first.digest, second.digest)
  assert.equal((await source.listDirectory('')).find((item) => item.name === 'link')?.kind, 'link')
  await assert.rejects(read('link'), /regular file/)
  await assert.rejects(read('invalid'), TypeError)
  await assert.rejects(read('../one'))
  await assert.rejects(source.directoryChain('link'))
})
