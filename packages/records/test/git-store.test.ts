import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { createGitHubSync } from '@kiroku/github-sync'
import { SQLiteSyncStorage } from '@kiroku/records/sync/sqlite'
import {
  exposureReport,
  destinationScope,
  gitSnapshotStore,
  type GitHost,
} from '@kiroku/records/git'
import {
  journalWrites,
  reconcileWrite,
  acquireSyncLock,
  planNextSync,
  runSync,
  syncSnapshots,
  type JournalEntry,
  type SnapshotPreview,
} from '@kiroku/records/sync'

async function fixture(t: TestContext, distinctTargets = false) {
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
  const pull = 'https://github.com/example/calendar/pull/'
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
    const url = pull + (distinctTargets ? index + 1 : 1)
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
  const state = { calls: 0, scope: 'device', write: true, commit: true, merge: 'a'.repeat(40) }
  const client = createGitHubSync({
    provider: {
      async request() {
        state.calls++
        return {
          status: 200,
          headers: new Headers(),
          data: {
            data: {
              t0: {
                visibility: 'PUBLIC',
                target: {
                  __typename: 'PullRequest',
                  url: pull + 1,
                  number: 1,
                  state: 'MERGED',
                  title: 'Cost',
                  updatedAt: date,
                  isDraft: false,
                  closedAt: date,
                  mergedAt: date,
                  mergeCommit: { oid: state.merge },
                },
              },
            },
          },
        }
      },
    },
  })
  let firstSave = true
  const host: GitHost = {
    root,
    sourceId: 'sample',
    async access() {
      return {
        scope: state.scope,
        read: true,
        write: state.write,
        commit: state.commit,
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
        if (text !== (applied ? change.after : change.before)) throw new Error('conflict')
      }
    },
    async apply(_, commit, changes) {
      assert.equal(!!commit, state.commit)
      for (const change of changes) await write(change.path, change.after!)
    },
    async complete(changes) {
      if (changes.length) firstSave = false
    },
  }
  const run = (confirm: (preview: SnapshotPreview) => Promise<boolean>) =>
    syncSnapshots({ client, store: gitSnapshotStore(host), confirm })
  return { root, git, write, run, state, host, client }
}

test('review one shared merge, commit both overviews and reopen offline', async (t) => {
  const { root, git, write, run, state } = await fixture(t)
  const initial = git('status', '--porcelain')
  await write('.git/MERGE_HEAD', git('rev-parse', 'HEAD'))
  const paused = await run(async () => assert.fail('cannot save during merge'))
  assert.equal(state.calls, 1)
  assert.ok(paused.problems.some((item) => item.reason === 'write-blocked'))
  assert.equal(git('status', '--porcelain'), initial)
  await rm(join(root, '.git/MERGE_HEAD'))
  assert.equal((await run(async () => false)).status, 'cancelled')
  assert.equal(git('status', '--porcelain'), initial)
  assert.equal(
    (
      await run(async () => {
        state.scope = 'revoked'
        return true
      })
    ).status,
    'blocked',
  )
  assert.equal(git('status', '--porcelain'), initial)
  state.scope = 'device'
  await write('README.md', 'authored')
  git('add', 'README.md')
  await rm(join(root, 'README.md'))
  for (state.commit of [false, true]) {
    await assert.rejects(
      run(async () => true),
      /changed in Git/,
    )
    assert.equal(git('show', ':README.md'), 'authored')
    await assert.rejects(readFile(join(root, 'README.md')), { code: 'ENOENT' })
  }
  git('update-index', '--force-remove', 'README.md')
  state.calls = 0
  const saved = await run(async ({ changes }) => {
    assert.deepEqual(changes.map((c) => c.path).sort(), [
      'README.md',
      'calendar/README.md',
      'calendar/github-status.json',
    ])
    return true
  })
  assert.equal(saved.status, 'saved')
  assert.equal(state.calls, 1)
  assert.equal(git('rev-list', '--count', 'HEAD'), '2')
  assert.equal(git('status', '--porcelain'), initial)
  assert.equal(git('show', ':note'), 'stage')
  assert.equal(await readFile(join(root, 'note'), 'utf8'), 'draft')
  assert.equal(git('show', 'HEAD:calendar/README.md').split('merged at ').length - 1, 3)
  assert.match(git('show', 'HEAD:README.md'), /1 merged/)
  assert.equal((await run(async () => assert.fail('unexpected preview'))).status, 'unchanged')
  assert.equal(git('rev-list', '--count', 'HEAD'), '2')
})

test('keep authorized lookups available when a README alias blocks writes', async (t) => {
  const { root, git, write, run, state } = await fixture(t)
  await write('readme.md', 'authored')
  git('add', 'readme.md')
  git('commit', '-qm', 'add introduction', '--', 'readme.md')
  const head = git('rev-parse', 'HEAD')
  const index = git('ls-files', '--stage')
  const status = git('status', '--porcelain')
  state.write = false
  const result = await run(async () => assert.fail('read only'))
  assert.equal(state.calls, 1)
  assert.ok(result.problems.some((item) => item.reason === 'write-blocked'))
  state.write = true
  await assert.rejects(
    run(async () => true),
    /conflict/,
  )
  assert.equal(state.calls, 2)
  assert.equal(git('rev-parse', 'HEAD'), head)
  assert.equal(git('ls-files', '--stage'), index)
  assert.equal(git('status', '--porcelain'), status)
  assert.equal(await readFile(join(root, 'readme.md'), 'utf8'), 'authored')
})

test('review a revised overview once and save without a commit', async (t) => {
  const { root, git, write, run, state } = await fixture(t)
  state.commit = false
  const path = 'calendar/findings/001-cost/record.md'
  const previews: SnapshotPreview[] = []
  let head = ''
  let index: Buffer | undefined
  const result = await run(async (preview) => {
    previews.push(preview)
    if (previews.length === 1) {
      const record = await readFile(join(root, path), 'utf8')
      await write(path, record.replace('# Cost', '# Revised'))
      git('add', path)
      git('commit', '-qm', 'rename record', '--', path)
    } else {
      await write('unrelated', 'other change')
      git('add', 'unrelated')
      git('commit', '-qm', 'unrelated', '--', 'unrelated')
    }
    head = git('rev-parse', 'HEAD')
    index = await readFile(join(root, '.git/index'))
    return true
  })
  assert.equal(result.status, 'saved')
  assert.equal(state.calls, 1)
  assert.equal(previews.length, 2)
  const snapshot = (preview: SnapshotPreview) =>
    preview.changes.find((item) => item.path === 'calendar/github-status.json')
  assert.deepEqual(snapshot(previews[0]), snapshot(previews[1]))
  const overview = await readFile(join(root, 'calendar/README.md'), 'utf8')
  assert.match(overview, /Revised/)
  assert.equal(
    overview,
    previews[1].changes.find((item) => item.path === 'calendar/README.md')?.after,
  )
  assert.equal(git('rev-parse', 'HEAD'), head)
  assert.deepEqual(await readFile(join(root, '.git/index')), index)
})

for (const bom of [false, true]) {
  test(`preserve unstaged BOM edits and accept clean snapshots (committed BOM: ${bom})`, async (t) => {
    const { root, git, write, run, state } = await fixture(t)
    const path = 'calendar/github-status.json'
    const text = '{"schemaVersion":1,"targets":{}}'
    const original = bom ? '\uFEFF' + text : text
    const edited = bom ? text : '\uFEFF' + text
    await write(path, original)
    git('add', path)
    git('commit', '-qm', 'save snapshot', '--', path)
    const head = git('rev-parse', 'HEAD')
    const index = git('ls-files', '--stage')
    await write(path, edited)
    for (state.commit of [false, true]) {
      await assert.rejects(
        run(async () => true),
        /conflict/,
      )
      assert.equal(git('rev-parse', 'HEAD'), head)
      assert.equal(git('ls-files', '--stage'), index)
      assert.equal(await readFile(join(root, path), 'utf8'), edited)
      await assert.rejects(readFile(join(root, 'README.md')), { code: 'ENOENT' })
    }
    await write(path, original)
    assert.equal((await run(async () => true)).status, 'saved')
    assert.match(git('show', 'HEAD:' + path), /merged/)
  })
}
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

test('a rejected preview leaves no unreachable snapshot objects', async (t) => {
  const { git, run, state, host } = await fixture(t)
  const objects = () => git('cat-file', '--batch-all-objects', '--batch-check=%(objectname)')
  const original = objects()
  const status = git('status', '--porcelain')
  for (state.commit of [true, false]) {
    await assert.rejects(
      run(async () => {
        host.beforeWrite = async () => {
          throw new Error('exposure')
        }
        return true
      }),
      /exposure/,
    )
    assert.equal(objects(), original)
    assert.equal(git('status', '--porcelain'), status)
  }
})

test('report local snapshot and relationship paths separately from historical paths', async (t) => {
  const { git, root, write } = await fixture(t)
  await write('calendar/github-status.json', '{}')
  await write('RELATIONSHIPS.md', 'links')
  await write('README.md', 'overview')
  git('rm', '-q', 'calendar/findings/001-cost/record.md')
  git('commit', '-qm', 'retire record')
  const report = await exposureReport(root)
  assert.equal(report.files, 5)
  assert.equal(report.history, 3)
  assert.ok(report.paths.includes('calendar/findings/001-cost/record.md'))
  assert.ok(report.paths.includes('calendar/github-status.json'))
  assert.ok(!report.paths.includes('note'))
})

test('a blocked round reuses evidence only within the same account', async (t) => {
  const { host, client, state } = await fixture(t)
  host.beforeWrite = async () => {
    throw new Error('blocked')
  }
  let saved: Parameters<NonNullable<Parameters<typeof runSync>[0]['cache']>['write']>[0]
  const run = () =>
    runSync({
      host,
      client,
      confirm: async () => true,
      cache: {
        read: () => saved,
        write: (value) => {
          saved = value
        },
      },
    })
  await run()
  await run()
  assert.equal(state.calls, 1)
  state.scope = 'second'
  await run()
  assert.equal(state.calls, 2)
})

test('revocation before lock acquisition leaves no unreachable Git objects', async (t) => {
  const { host, client, state, git } = await fixture(t)
  const before = git('count-objects', '-v')
  host.beforeWrite = async () => {
    state.scope = 'revoked'
  }
  const result = await runSync({ host, client, confirm: async () => true })
  assert.equal(result.status, 'failed')
  assert.equal(git('count-objects', '-v'), before)
})

test('replan an unrelated commit at lock acquisition without repeating confirmation', async (t) => {
  const { host, client, git } = await fixture(t)
  let previews = 0
  let advanced = false
  host.beforeWrite = async () => {
    if (advanced) return
    advanced = true
    git('commit', '--allow-empty', '-qm', 'advance')
  }
  const result = await runSync({
    host,
    client,
    confirm: async () => {
      previews++
      return true
    },
  })
  assert.equal(result.status, 'saved')
  assert.equal(previews, 1)
})

test('a manual preview never waits behind a writer and a busy save leaves HEAD intact', async (t) => {
  const { host, client, git, root } = await fixture(t)
  const release = await acquireSyncLock(root, 'write')
  assert.ok(release)
  const head = git('rev-parse', 'HEAD')
  let previews = 0
  const options = {
    host: { ...host, waitMs: 0 },
    client,
    confirm: async () => {
      previews++
      return true
    },
  }
  try {
    const result = await runSync(options)
    assert.equal(result.status, 'busy')
    assert.deepEqual(result.problems, [{ reason: 'sync-busy' }])
    assert.equal(result.retry?.retryAt, undefined)
    assert.equal(previews, 1)
    assert.equal(git('rev-parse', 'HEAD'), head)
  } finally {
    await release()
  }
  assert.equal((await runSync(options)).status, 'saved')
})

test('a concurrent snapshot change stops the write but keeps timeout guidance', async (t) => {
  const { host, git, write } = await fixture(t)
  t.mock.timers.enable({ apis: ['Date'], now: 1000 })
  const result = await runSync({
    host,
    client: {
      async fetch([input]) {
        const file = 'calendar/github-status.json'
        await write(file, JSON.stringify({ schemaVersion: 1, targets: {} }))
        git('add', file)
        git('commit', '-qm', 'advance snapshot', '--', file)
        return [{ input, ref: null, ok: false, error: { code: 'timeout', message: 'Timeout' } }]
      },
    },
    confirm: async () => assert.fail('Do not save a stale snapshot.'),
  })
  assert.equal(result.status, 'stale')
  assert.deepEqual(result.problems, [{ reason: 'snapshot-changed' }])
  assert.deepEqual(result.commits, [])
  assert.deepEqual(result.retry, { attempt: 0, retryAt: 6000, scheduled: false })
})

test('a busy writer preserves network backoff and the provider deadline', async (t) => {
  const { host, client, root, git } = await fixture(t, true)
  const head = git('rev-parse', 'HEAD')
  t.mock.timers.enable({ apis: ['Date'], now: 1000 })
  const release = await acquireSyncLock(root, 'write')
  assert.ok(release)
  try {
    for (const deadline of [3000, 9000]) {
      const result = await runSync({
        host: { ...host, waitMs: 0 },
        client: {
          async fetch(targets) {
            assert.equal(targets.length, 3)
            return [
              await client.fetch(targets[0]),
              {
                input: targets[1],
                ref: null,
                ok: false,
                error: { code: 'timeout', message: 'Timeout' },
              },
              {
                input: targets[2],
                ref: null,
                ok: false,
                error: { code: 'rate_limited', message: 'Limited', retryAt: new Date(deadline) },
              },
            ]
          },
        },
        confirm: async () => true,
      })
      assert.equal(result.status, 'busy')
      const expected = Math.max(6000, deadline)
      assert.deepEqual(result.retry, { attempt: 0, retryAt: expected, scheduled: false })
      const plan = planNextSync(result.problems, {
        manual: false,
        interval: 120000,
        attempts: 0,
        retryAt: result.retryAt,
      })
      assert.equal(plan.next, expected)
      assert.equal(plan.attempts, 1)
      assert.equal(git('rev-parse', 'HEAD'), head)
    }
  } finally {
    await release()
  }
})

for (const archive of [true, false])
  test('finish a status write cancelled during apply, archive requested ' + archive, async (t) => {
    const { host, client, git } = await fixture(t)
    const controller = new AbortController()
    const apply = host.apply
    host.apply = async (...args) => {
      await apply(...args)
      controller.abort()
    }
    const result = await runSync({
      host,
      client,
      signal: controller.signal,
      confirm: async () => true,
      archive: archive ? async () => assert.fail('do not start another write') : undefined,
    })
    assert.equal(result.status, archive ? 'cancelled' : 'saved')
    if (result.status === 'cancelled') assert.equal(result.scope, 'sync')
    assert.deepEqual(result.commits, [{ type: 'status', sha: git('rev-parse', 'HEAD') }])
    assert.equal(git('rev-list', '--count', 'HEAD'), '2')
  })

test('respect host cancellation alone and alongside a round signal', async (t) => {
  const { host, client, git } = await fixture(t)
  const head = git('rev-parse', 'HEAD')
  for (const signal of [undefined, new AbortController().signal]) {
    const caller = new AbortController()
    host.caller = caller.signal
    host.beforeWrite = async () => caller.abort()
    const result = await runSync({ host, client, signal, confirm: async () => true })
    assert.equal(result.status, 'cancelled')
    assert.deepEqual(result.commits, [])
    assert.equal(git('rev-parse', 'HEAD'), head)
  }
})

test('run a round with a class host and preserve its receiver', async (t) => {
  const { host, client, git } = await fixture(t)
  class Adapter {
    #host = host
    root = host.root
    sourceId = host.sourceId
    access() {
      return this.#host.access()
    }
    check = host.check
    apply = host.apply
    complete = host.complete
  }
  const result = await runSync({ host: new Adapter(), client, confirm: async () => true })
  assert.equal(result.status, 'saved')
  assert.deepEqual(result.commits, [{ type: 'status', sha: git('rev-parse', 'HEAD') }])
})

test('a journal keeps the original host and its write guard', async (t) => {
  const { host, client, git, state } = await fixture(t)
  const storage = new SQLiteSyncStorage<JournalEntry>(':memory:', (row) => row as JournalEntry)
  t.after(() => storage.close())
  const head = git('rev-parse', 'HEAD')
  class Guarded {
    #allowed = false
    allow() {
      this.#allowed = true
    }
    root = host.root
    sourceId = host.sourceId
    access = host.access
    check = host.check
    apply = host.apply
    complete = host.complete
    async beforeWrite() {
      if (!this.#allowed) throw new Error('revoked')
    }
  }
  const guard = new Guarded()
  const options = {
    host: journalWrites(guard, storage, 'local'),
    client,
    confirm: async () => true,
  }
  const result = await runSync(options)
  assert.equal(result.status, 'failed')
  assert.match(String(result.error), /revoked/)
  assert.equal(git('rev-parse', 'HEAD'), head)
  assert.deepEqual(storage.all(), [])

  guard.allow()
  state.commit = false
  assert.equal((await runSync(options)).status, 'saved')
  assert.equal(git('rev-parse', 'HEAD'), head)
  assert.deepEqual(storage.all(), [])
})

test('late completion leaves a newer pending plan intact', async (t) => {
  const { host, client } = await fixture(t)
  const dir = await mkdtemp(join(tmpdir(), 'kiroku-journal-'))
  const open = () =>
    new SQLiteSyncStorage<JournalEntry>(join(dir, 'sync.sqlite'), (row) => row as JournalEntry)
  const first = open()
  const second = open()
  t.after(async () => {
    first.close()
    second.close()
    await rm(dir, { recursive: true, force: true })
  })
  let replacement: JournalEntry | undefined
  host.complete = async () => {
    const [saved] = second.all()
    assert.equal(await reconcileWrite(host, saved, async () => {}), 'completed')
    second.remove('local')
    replacement = { ...saved, writeId: crypto.randomUUID() }
    second.insert(replacement)
  }
  const result = await runSync({
    host: journalWrites(host, first, 'local'),
    client,
    confirm: async () => true,
  })
  assert.equal(result.status, 'saved')
  assert.ok(replacement)
  assert.deepEqual(second.all(), [replacement])
})

test('a one-off run records only the write and retains it on interruption', async (t) => {
  const { host, client } = await fixture(t)
  const rows = new Map<string, JournalEntry>()
  const storage: import('@kiroku/records/sync').SyncStorage<JournalEntry> = {
    all: () => [...rows.values()],
    read(id) {
      const row = rows.get(id)
      if (row) return { row, clear: () => rows.get(id) === row && rows.delete(id) }
    },
    put(row) {
      rows.set(row.connection, row)
    },
    remove(id) {
      rows.delete(id)
    },
    insert(row) {
      if (rows.has(row.connection)) throw new Error('Unresolved sync session')
      rows.set(row.connection, row)
      return () => rows.get(row.connection) === row && rows.delete(row.connection)
    },
  }
  const run = (allow: boolean) =>
    runSync({ host: journalWrites(host, storage, 'local'), client, confirm: async () => allow })
  assert.equal((await run(false)).status, 'cancelled')
  assert.equal(rows.size, 0)
  const apply = host.apply
  host.apply = async () => {
    throw new Error('interrupted')
  }
  assert.equal((await run(true)).status, 'failed')
  const pending = rows.get('local')!
  const legacy = { ...storage, read: undefined }
  const blocked = await runSync({
    host: journalWrites(host, legacy, 'local'),
    client,
    confirm: async () => true,
  })
  assert.equal(blocked.status, 'blocked')
  assert.equal(rows.get('local'), pending)
  assert.deepEqual(Object.keys(pending).sort(), [
    'branch',
    'changes',
    'commit',
    'connection',
    'head',
    'writeId',
  ])
  host.apply = apply
  const complete = host.complete
  host.complete = async () => {
    throw new Error('exit after Git commit')
  }
  const interrupted = await run(true)
  assert.equal(interrupted.status, 'failed')
  assert.equal(interrupted.commits.length, 1)
  assert.equal(rows.size, 1)
  host.complete = complete
  const resumed = await run(true)
  assert.equal(resumed.status, 'unchanged')
  assert.equal(rows.size, 0)
})

test('a verified write without a commit clears its SQLite journal', async (t) => {
  const { host, client, state } = await fixture(t)
  state.commit = false
  const storage = new SQLiteSyncStorage<JournalEntry>(':memory:', (row) => row as JournalEntry)
  t.after(() => storage.close())
  const result = await runSync({
    host: journalWrites(host, storage, 'local'),
    client,
    confirm: async () => true,
  })
  assert.equal(result.status, 'saved')
  assert.deepEqual(result.commits, [])
  assert.deepEqual(storage.all(), [])
})

test('a shared journal keeps the next interrupted write when the first round finishes', async (t) => {
  const { host, client, state, git } = await fixture(t)
  const storage = new SQLiteSyncStorage<JournalEntry>(':memory:', (row) => row as JournalEntry)
  t.after(() => storage.close())
  const options = { host: journalWrites(host, storage, 'local'), client, confirm: async () => true }
  let interrupted: JournalEntry | undefined
  host.complete = async () => {
    const [first] = storage.all()
    state.merge = 'b'.repeat(40)
    const apply = host.apply
    host.apply = async (...args) => {
      await apply(...args)
      throw new Error('Interrupted before commit')
    }
    const next = await runSync(options)
    assert.equal(next.status, 'failed')
    assert.match(String(next.error), /Interrupted before commit/)
    interrupted = storage.all()[0]
    assert.notEqual(interrupted.writeId, first.writeId)
    assert.equal(interrupted.head, first.commit)
  }
  assert.equal((await runSync(options)).status, 'saved')
  assert.ok(interrupted)
  assert.equal(git('rev-parse', 'HEAD'), interrupted.head)
  assert.deepEqual(storage.all(), [interrupted])
})

test('recovery cannot clear a replacement written during verification', async (t) => {
  const { host, client, state } = await fixture(t)
  const storage = new SQLiteSyncStorage<JournalEntry>(':memory:', (row) => row as JournalEntry)
  t.after(() => storage.close())
  const options = { host: journalWrites(host, storage, 'local'), client, confirm: async () => true }
  host.complete = async () => {
    throw new Error('Interrupted after commit')
  }
  assert.equal((await runSync(options)).status, 'failed')
  const replacement = { ...storage.all()[0], writeId: crypto.randomUUID() }
  const check = host.check
  host.check = async (...args) => {
    await check(...args)
    storage.put(replacement)
  }
  assert.equal((await runSync(options)).status, 'blocked')
  assert.deepEqual(storage.all(), [replacement])
  assert.equal(state.calls, 1)
})
