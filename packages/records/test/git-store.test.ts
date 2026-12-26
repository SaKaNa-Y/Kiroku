import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { createGitHubSync } from '@kiroku/github-sync'
import { destinationScope, gitSnapshotStore, type GitHost } from '@kiroku/records/git'
import { syncSnapshots, type SnapshotPreview } from '@kiroku/records/sync'

test('review one shared merge, commit both overviews and reopen offline', async (t) => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'kiroku-round-')))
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
  const write = (path: string, text: string) => writeFile(join(root, path), text)
  const url = 'https://github.com/example/calendar/pull/1'
  await write(
    'records.json',
    JSON.stringify({
      type: 'records',
      schemaVersion: 1,
      id: 'sample',
      projects: [{ id: 'app', path: 'calendar' }],
    }),
  )
  for (const [index, role] of ['fix', 'reference', 'reproduction'].entries()) {
    const dir = 'calendar/findings/00' + (index + 1) + '-cost'
    await mkdir(join(root, dir), { recursive: true })
    await write(
      dir + '/record.md',
      [
        '# Cost',
        '## Current summary',
        '- **ID** `' + crypto.randomUUID() + '`',
        '- **Assessment** `confirmed` Cost.',
        '- **Delivery** `' + role + '` `external` [Change](' + url + ').',
      ].join('\n'),
    )
  }
  git('add', '.')
  git('commit', '-qm', 'initial')
  await write('note', 'stage')
  git('add', 'note')
  await write('note', 'draft')
  const date = '2026-04-07T09:08:07Z'
  let calls = 0
  const client = createGitHubSync({
    provider: {
      async request() {
        calls++
        return {
          status: 200,
          headers: new Headers(),
          data: {
            data: {
              t0: {
                visibility: 'PUBLIC',
                target: {
                  __typename: 'PullRequest',
                  url,
                  number: 1,
                  state: 'MERGED',
                  title: 'Cost',
                  updatedAt: date,
                  isDraft: false,
                  closedAt: date,
                  mergedAt: date,
                  mergeCommit: { oid: 'a'.repeat(40) },
                },
              },
            },
          },
        }
      },
    },
  })
  let firstSave = true
  let scope = 'device'
  let allowCommit = true
  const host: GitHost = {
    root,
    sourceId: 'sample',
    async access() {
      return {
        scope,
        read: true,
        write: true,
        commit: allowCommit,
        firstSave,
        destination: 'public',
        privateSources: new Set(),
        verified: () => undefined,
      }
    },
    async check(inputs, changes, applied) {
      assert.equal(inputs.size, 4)
      for (const change of changes) {
        const text = await readFile(join(root, change.path), 'utf8').catch(() => null)
        assert.equal(text, applied ? change.after : change.before)
      }
    },
    async apply(_, commit, changes) {
      assert.ok(commit)
      for (const change of changes) await write(change.path, change.after!)
    },
    async complete(changes) {
      if (changes.length) firstSave = false
    },
  }
  const run = (confirm: (preview: SnapshotPreview) => Promise<boolean>) =>
    syncSnapshots({ client, store: gitSnapshotStore(host), confirm })
  const initial = git('status', '--porcelain')
  await write('.git/MERGE_HEAD', git('rev-parse', 'HEAD'))
  const paused = await run(async () => assert.fail('cannot save during merge'))
  assert.equal(calls, 1)
  assert.ok(paused.problems.some((item) => item.reason === 'write-blocked'))
  assert.equal(git('status', '--porcelain'), initial)
  await rm(join(root, '.git/MERGE_HEAD'))
  assert.equal((await run(async () => false)).status, 'cancelled')
  assert.equal(git('status', '--porcelain'), initial)
  assert.equal(
    (
      await run(async () => {
        scope = 'revoked'
        return true
      })
    ).status,
    'blocked',
  )
  assert.equal(git('status', '--porcelain'), initial)
  scope = 'device'
  await write('README.md', 'authored')
  git('add', 'README.md')
  await rm(join(root, 'README.md'))
  for (allowCommit of [false, true]) {
    await assert.rejects(
      run(async () => true),
      /changed in Git/,
    )
    assert.equal(git('show', ':README.md'), 'authored')
    await assert.rejects(readFile(join(root, 'README.md')), { code: 'ENOENT' })
  }
  git('update-index', '--force-remove', 'README.md')
  calls = 0
  const saved = await run(async ({ changes }) => {
    assert.deepEqual(changes.map((c) => c.path).sort(), [
      'README.md',
      'calendar/README.md',
      'calendar/github-status.json',
    ])
    return true
  })
  assert.equal(saved.status, 'saved')
  assert.equal(calls, 1)
  assert.equal(git('rev-list', '--count', 'HEAD'), '2')
  assert.equal(git('status', '--porcelain'), initial)
  assert.equal(git('show', ':note'), 'stage')
  assert.equal(await readFile(join(root, 'note'), 'utf8'), 'draft')
  assert.equal(git('show', 'HEAD:calendar/README.md').split('merged at ').length - 1, 3)
  assert.match(git('show', 'HEAD:README.md'), /1 merged/)
  assert.equal((await run(async () => assert.fail('unexpected preview'))).status, 'unchanged')
  assert.equal(git('rev-list', '--count', 'HEAD'), '2')
})

test('verify all effective push URLs and withhold private approval on a partial result', async (t) => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'kiroku-dest-')))
  t.after(() => rm(root, { recursive: true, force: true }))
  const git = (...args: string[]) =>
    execFileSync('git', args, {
      cwd: root,
      env: { PATH: process.env.PATH, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' },
    })
  git('init', '-q')
  git(
    '-c',
    'user.name=Calendar',
    '-c',
    'user.email=calendar@example.test',
    'commit',
    '-qm',
    'initial',
    '--allow-empty',
  )
  const calls: string[] = []
  const lookup = async (repo: string) => {
    calls.push(repo)
    return { id: 42, visibility: 'private' as const }
  }
  assert.equal((await destinationScope(root, lookup)).destination, 'no-remote')
  git('remote', 'add', 'origin', 'git@github.com:example/Calendar.git')
  assert.equal((await destinationScope(root)).destination, 'unknown')
  assert.equal(calls.length, 0)
  const one = await destinationScope(root, lookup)
  assert.equal(one.destination, 'private')
  assert.deepEqual(calls, ['example/calendar'])
  git('remote', 'add', 'mirror', 'https://github.com/example/mirror')
  const both = await destinationScope(root, async (repo) =>
    repo.endsWith('/mirror') ? undefined : lookup(repo),
  )
  assert.equal(both.destination, 'unknown')
  assert.notEqual(both.key, one.key)
  assert.equal(
    (
      await destinationScope(root, async (repo) =>
        repo.endsWith('/mirror') ? { id: 43, visibility: 'public' } : lookup(repo),
      )
    ).destination,
    'public',
  )
  git('remote', 'set-url', '--push', 'mirror', 'https://user@github.com/example/private')
  assert.equal((await destinationScope(root, lookup)).destination, 'unknown')
  assert.ok(!calls.includes('example/private'))
})
