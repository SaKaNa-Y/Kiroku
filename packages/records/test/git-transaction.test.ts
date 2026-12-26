import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtemp, readFile, realpath, rm, writeFile, mkdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { readSnapshotFiles } from '@kiroku/records/sync'
import { gitSource } from '#src/git-source'
import { commitSnapshots, recordsGit, repository, type Change } from '#src/git-transaction'

async function fixture(t: TestContext) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'kiroku-git-')))
  t.after(() => rm(root, { recursive: true, force: true }))
  const git = (...args: string[]) =>
    execFileSync('git', args, {
      cwd: root,
      encoding: 'utf8',
      env: { PATH: process.env.PATH, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' },
    }).trim()
  git('init', '-q')
  git('config', 'user.name', 'Calendar')
  git('config', 'user.email', 'calendar@example.test')
  git('config', 'commit.gpgSign', 'false')
  const write = (file: string, text: string) => writeFile(join(root, file), text)
  await mkdir(join(root, 'calendar'))
  await write('README.md', 'old')
  await write('note', 'original')
  git('add', '.')
  git('commit', '-qm', 'initial')
  const base = await repository(root)
  await write('note', 'staged')
  git('add', 'note')
  await write('note', 'unstaged')
  await write('draft', 'draft')
  const changes: Change[] = [
    { path: 'README.md', before: 'old', after: 'updated' },
    { path: 'calendar/github-status.json', before: null, after: '{}' },
  ]
  const batch = {
    root,
    base,
    changes,
    prepare: async () => {
      for (const change of changes) await write(change.path, change.after!)
    },
    verify: async () => {},
  }
  return { batch, git, write, root }
}

test('commit exactly the approved outputs and preserve both versions of an unrelated note', async (t) => {
  const { batch, git, write, root } = await fixture(t)
  await write('.git/hooks/reference-transaction', '#!/bin/sh\ntouch unexpected-hook\n')
  git('config', 'core.hooksPath', '.git/hooks')
  const { chmod } = await import('node:fs/promises')
  await chmod(join(root, '.git/hooks/reference-transaction'), 0o755)
  const commit = await commitSnapshots(batch)
  assert.equal(git('rev-parse', 'HEAD'), commit)
  assert.equal(
    git('diff', '--name-only', 'HEAD^', 'HEAD'),
    'README.md\ncalendar/github-status.json',
  )
  assert.equal(git('show', 'HEAD:note'), 'original')
  assert.equal(git('show', ':note'), 'staged')
  assert.equal(await readFile(join(root, 'note'), 'utf8'), 'unstaged')
  assert.equal(git('status', '--porcelain'), 'MM note\n?? draft')
  assert.equal(await commitSnapshots({ ...batch, changes: [] }), undefined)
  assert.equal(git('rev-list', '--count', 'HEAD'), '2')
})

for (const cause of [
  'merge',
  'rebase',
  'index',
  'staged',
  'new head',
  'unapproved path',
  'revoked',
]) {
  test('pause on ' + cause, async (t) => {
    const { batch, git, write, root } = await fixture(t)
    if (cause === 'merge') await write('.git/MERGE_HEAD', batch.base.head)
    if (cause === 'rebase') await mkdir(join(root, '.git/rebase-merge'))
    if (cause === 'index') await write('.git/index.lock', 'in use')
    if (cause === 'staged') {
      await write('README.md', 'mine')
      git('add', 'README.md')
    }
    if (cause === 'new head') git('commit', '-qm', 'other', '--allow-empty')
    if (cause === 'unapproved path') batch.changes[0].path = 'records.json'
    let prepared = false
    const head = git('rev-parse', 'HEAD')
    const before = await readFile(join(root, '.git/index'))
    await assert.rejects(
      commitSnapshots({
        ...batch,
        prepare: async () => {
          prepared = true
        },
        verify: async () => {
          throw new Error('revoked')
        },
      }),
    )
    assert.equal(prepared, cause === 'revoked')
    assert.equal(git('rev-parse', 'HEAD'), head)
    assert.deepEqual(await readFile(join(root, '.git/index')), before)
    if (cause === 'index')
      assert.equal(await readFile(join(root, '.git/index.lock'), 'utf8'), 'in use')
  })
}

test('reject a different branch at the same commit during the last authorization check', async (t) => {
  const { batch, git } = await fixture(t)
  git('branch', 'other')
  await assert.rejects(
    commitSnapshots({
      ...batch,
      prepare: async () => {},
      verify: async () => {
        git('symbolic-ref', 'HEAD', 'refs/heads/other')
      },
    }),
  )
  assert.equal(git('rev-parse', 'HEAD'), batch.base.head)
  assert.equal(git('rev-parse', batch.base.branch), batch.base.head)
})

for (const path of [
  'calendar',
  'calendar/GITHUB-STATUS.json',
  'calendar/github-ſtatus.json',
  '\uFEFFcalendar',
]) {
  test('protect staged aliases and ancestors: ' + path, async (t) => {
    const { batch, git } = await fixture(t)
    if (path.startsWith('\uFEFF')) {
      git('update-index', '--force-remove', 'README.md', 'note')
      batch.changes = [{ path: path + '/github-status.json', before: null, after: '{}' }]
    }
    git('update-index', '--add', '--cacheinfo', '100644', git('rev-parse', 'HEAD:note'), path)
    const before = git('ls-files', '--stage')
    let prepared = false
    await assert.rejects(
      commitSnapshots({
        ...batch,
        prepare: async () => {
          prepared = true
        },
      }),
    )
    assert.equal(prepared, false)
    assert.equal(git('ls-files', '--stage'), before)
    assert.equal(git('rev-parse', 'HEAD'), batch.base.head)
  })
}
test('preserve trailing Unicode spaces in a branch name', async (t) => {
  const { batch, git, root } = await fixture(t)
  const branch = batch.base.branch + '\u3000'
  git('branch', branch.slice(11))
  git('symbolic-ref', 'HEAD', branch)
  const base = await repository(root)
  assert.equal(base.branch, branch)
  const saved = await commitSnapshots({ ...batch, base })
  assert.equal(git('rev-parse', batch.base.branch), batch.base.head)
  assert.equal(git('rev-parse', 'HEAD'), saved)
})

test('avoid two Git entries for equivalent project directory names', async (t) => {
  const { batch, git } = await fixture(t)
  git(
    'update-index',
    '--add',
    '--cacheinfo',
    '100644',
    git('rev-parse', ':note'),
    'ẞ/github-status.json',
  )
  batch.changes = [{ path: 'ß/github-status.json', before: null, after: '{}' }]
  await assert.rejects(
    commitSnapshots({
      ...batch,
      prepare: async () => {
        assert.fail('overlap')
      },
    }),
    /overlaps/,
  )
})

for (const committed of [false, true]) {
  for (const staged of [false, true]) {
    test(`snapshot BOM in HEAD: ${committed}, in index: ${staged}`, async (t) => {
      const { root, git, write, batch } = await fixture(t)
      const path = 'calendar/github-status.json'
      const text = '{"schemaVersion":1,"targets":{}}'
      const original = committed ? '\uFEFF' + text : text
      await write(path, original)
      git('add', path)
      git('commit', '-qm', 'save snapshot', '--', path)
      const base = await repository(root)
      await write(path, staged ? '\uFEFF' + text : text)
      git('add', path)
      await write(path, original)
      const source = await gitSource(recordsGit(root), base.head, 'Calendar')
      const files = await readSnapshotFiles(source, [
        { projectId: 'calendar', path: 'calendar', label: 'Calendar' },
      ])
      const before = files.get('calendar')
      assert.equal(before, text)
      const after = text + '\n'
      batch.changes.splice(0, batch.changes.length, { path, before, after })
      const index = await readFile(join(root, '.git/index'))
      if (committed !== staged) {
        await assert.rejects(commitSnapshots({ ...batch, base }), /changed in Git/)
        assert.equal(git('rev-parse', 'HEAD'), base.head)
        assert.deepEqual(await readFile(join(root, '.git/index')), index)
        assert.equal(await readFile(join(root, path), 'utf8'), original)
      } else {
        await commitSnapshots({ ...batch, base })
        const oid = git('hash-object', path)
        assert.equal(await readFile(join(root, path), 'utf8'), after)
        assert.equal(git('rev-parse', 'HEAD:' + path), oid)
        assert.equal(git('rev-parse', ':' + path), oid)
      }
    })
  }
}

test('stop revoked Git writes during preparation and before advancing the branch', async (t) => {
  const { batch, git } = await fixture(t)
  const objects = () => git('cat-file', '--batch-all-objects', '--batch-check=%(objectname)')
  const original = objects()
  const early = new AbortController()
  const saving = commitSnapshots({ ...batch, signal: early.signal })
  early.abort()
  await assert.rejects(saving, { name: 'AbortError' })
  assert.equal(objects(), original)
  const late = new AbortController()
  await assert.rejects(
    commitSnapshots({ ...batch, signal: late.signal, verify: async () => late.abort() }),
    { name: 'AbortError' },
  )
  assert.equal(git('rev-parse', 'HEAD'), batch.base.head)
})
