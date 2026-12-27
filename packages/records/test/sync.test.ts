import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdtemp, mkdir, rm, readFile, readdir, writeFile, unlink } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { createGitHubSync } from '@kiroku/github-sync'
import { type CollectionSource, parseRecord, resolveInventory } from '@kiroku/records'
import {
  readSnapshotFiles,
  stageSnapshots,
  type SnapshotTransaction,
  repositoryMoveReport,
  syncSnapshots,
  readSnapshot,
  type SnapshotStore,
  type SnapshotState,
  type SnapshotPreview,
  type SnapshotEntry,
} from '@kiroku/records/sync'
import { serializeSnapshot } from '#src/snapshot'

const repo = 'https://github.com/example/calendar'
const pr = repo + '/pull/1'
const issue = repo + '/issues/2'
const date = '2026-01-01T00:00:00.000Z'
const sha = 'a'.repeat(40)
const merged: SnapshotEntry = {
  state: 'merged',
  mergedAt: date,
  observedAt: date,
  mergeCommit: sha,
}

function record(url = pr, archived = false) {
  const fact = parseRecord({
    recordRef: crypto.randomUUID(),
    number: '001',
    directory: 'findings',
    text: [
      '# Calendar',
      '## Current summary',
      '- **ID** `' + crypto.randomUUID() + '`',
      '- **Assessment** `confirmed` Calendar.',
      url && '- **Delivery** `reference` `external` [change](' + url + ')',
    ].join('\n'),
  })
  assert.deepEqual(fact.diagnostics, [])
  if (archived) fact.directory = 'archive'
  return fact
}

function fixture(...groups: ReturnType<typeof record>[][]) {
  const projects = groups.map((records, i) => ({ projectId: String(i), records }))
  const files = new Map<string, string | null>(projects.map((p) => [p.projectId, null]))
  const state: SnapshotState = {
    inventory: resolveInventory('source', projects),
    projects: projects.map(({ projectId, records }) => ({
      projectId,
      path: 'projects/' + projectId,
      label: projectId,
      recordCount: records.length,
    })),
    report: { root: 'sample', diagnostics: [], ignored: [] },
    revision: '1',
    scope: 'account',
    read: true,
    firstSave: true,
    destination: 'public',
    writable: new Set(files.keys()),
    privateSources: new Set(),
    files,
    verified: () => undefined,
  }
  const responses = new Map<string, unknown>()
  const requests: string[] = []
  const previews: SnapshotPreview[] = []
  const saves: string[][] = []
  const store: SnapshotStore = {
    async load() {
      return { ...state }
    },
    async save(revision, changes) {
      if (revision !== state.revision) return false
      for (const c of changes) assert.equal(files.get(c.projectId), c.before)
      if (changes.length) {
        saves.push(changes.map((c) => c.path))
        for (const c of changes) files.set(c.projectId, c.after)
        state.firstSave = false
        state.revision += '.'
      }
      return true
    },
  }
  const client = createGitHubSync({
    provider: {
      async request(_method, _path, options) {
        assert.ok(options)
        const { variables } = options.body as { variables: Record<string, number> }
        const data: Record<string, unknown> = {}
        for (let i = 0; variables['number' + i]; i++) {
          const url = variables['number' + i] === 1 ? pr : issue
          requests.push(url)
          data['t' + i] = responses.get(url) ?? null
        }
        return { status: 200, headers: new Headers(), data: { data } }
      },
    },
  })
  function respond(url: string, status: string, visibility = 'PUBLIC', oid: string | null = sha) {
    const pull = url === pr
    responses.set(url, {
      visibility,
      target: {
        __typename: pull ? 'PullRequest' : 'Issue',
        url,
        number: pull ? 1 : 2,
        state: status === 'DRAFT' ? 'OPEN' : status,
        title: 'Do not save',
        updatedAt: date,
        isDraft: status === 'DRAFT',
        closedAt: ['CLOSED', 'MERGED'].includes(status) ? date : null,
        mergedAt: status === 'MERGED' ? date : null,
        mergeCommit: oid ? { oid } : null,
      },
    })
  }
  function entry(id = '0', url = pr) {
    const file = readSnapshot(files.get(id)!)
    assert.equal(file.kind, 'valid')
    return file.targets.get(url)
  }
  const run = (confirm = async (_preview: SnapshotPreview) => true) =>
    syncSnapshots({
      client,
      store,
      async confirm(p) {
        previews.push(p)
        return confirm(p)
      },
    })
  return { run, client, store, state, files, previews, saves, requests, respond, entry }
}

test('preview a deduplicated batch after reading, cancel without writes, and retain stable bytes', async () => {
  const f = fixture(
    [record(), record(pr + '#issuecomment-123'), record(issue)],
    [record()],
    [record(pr, true)],
  )
  f.respond(pr, 'DRAFT')
  assert.equal((await f.run(async () => false)).status, 'cancelled')
  assert.deepEqual(f.requests, [pr, issue])
  assert.equal(f.previews[0].changes.length, 2)
  assert.equal(f.saves.length, 0)
  assert.equal((await f.run()).status, 'saved')
  assert.equal(f.entry()?.isDraft, true)
  assert.deepEqual(f.saves, [['projects/0/github-status.json', 'projects/1/github-status.json']])
  assert.equal(f.files.get('2'), null)
  assert.equal(f.entry('0', issue), undefined)
  assert.doesNotMatch(f.files.get('0')!, /Do not save|account|updatedAt/)
  const original = f.files.get('0')
  assert.equal((await f.run()).status, 'unchanged')
  assert.equal(f.files.get('0'), original)
  f.respond(pr, 'OPEN')
  f.respond(issue, 'CLOSED')
  await f.run()
  assert.equal(f.entry()?.isDraft, false)
  assert.equal(f.entry('0', issue)?.closedAt, date)
  f.respond(pr, 'CLOSED')
  f.respond(issue, 'OPEN')
  await f.run()
  assert.equal(f.entry()?.closedAt, date)
  assert.equal(f.entry()?.isDraft, undefined)
  assert.equal(f.entry('0', issue)?.closedAt, undefined)
  f.respond(pr, 'MERGED')
  await f.run()
  assert.equal(f.entry()?.mergeCommit, sha)
  assert.equal(f.entry()?.closedAt, undefined)
  assert.equal(f.previews.length, 2)
})

test('no grant means no lookup and only eligible visibility can cross the persistence boundary', async () => {
  const f = fixture([record(), record(issue)])
  f.state.read = false
  assert.equal((await f.run()).status, 'blocked')
  assert.deepEqual(f.requests, [])
  f.state.read = true
  f.respond(pr, 'OPEN', 'PRIVATE')
  f.respond(issue, 'OPEN', 'UNKNOWN')
  for (const destination of ['public', 'unknown', 'private'] as const) {
    f.state.destination = destination
    f.state.privateSources = new Set(destination === 'private' ? [] : [repo])
    await f.run()
    assert.equal(f.files.get('0'), null)
  }
  assert.equal(f.previews.length, 0)
  f.state.privateSources = new Set([repo])
  await f.run()
  assert.equal(f.previews.length, 1)
  assert.equal(f.entry()?.state, 'open')
  assert.equal(f.entry('0', issue), undefined)
})

test('recheck permissions and changed targets after confirmation and reject a stale save', async () => {
  const f = fixture([record()])
  f.respond(pr, 'OPEN', 'INTERNAL')
  f.state.destination = 'no-remote'
  f.state.privateSources = new Set([repo])
  await f.run(async () => {
    f.state.destination = 'public'
    f.state.revision += '.'
    return true
  })
  assert.equal(f.files.get('0'), null)
  f.respond(pr, 'OPEN')
  f.respond(issue, 'OPEN')
  const result = await f.run(async () => {
    f.state.revision += '.'
    if (f.previews.length === 2) f.state.inventory.projects[0].records.push(record(issue))
    return f.previews.length === 2
  })
  assert.equal(result.status, 'cancelled')
  assert.equal(f.previews.length, 3)
  assert.equal(f.files.get('0'), null)
  f.store.save = async () => false
  assert.equal(
    (
      await f.run(async () => {
        f.state.revision += '.'
        return true
      })
    ).status,
    'stale',
  )
  assert.equal(f.previews.length, 4)
  assert.equal(
    (
      await f.run(async () => {
        f.state.revision += '.'
        f.state.scope = 'other'
        return true
      })
    ).status,
    'blocked',
  )
})

test('protect archive links, incomplete scans and damaged or newer files during cleanup', async () => {
  const f = fixture([record(pr, true)], [record('')], [record()], [record()])
  const text = serializeSnapshot(new Map([[pr, merged]]))
  f.files.set('0', text)
  f.files.set('1', text)
  f.files.set('2', '{')
  f.files.set('3', '{"schemaVersion":2}')
  f.state.report.diagnostics.push({ projectId: '1', code: 'MISSING_RECORD', file: 'missing' })
  const result = await f.run()
  assert.deepEqual(
    result.problems.map((p) => p.reason),
    ['cleanup-paused', 'damaged', 'unsupported'],
  )
  assert.equal(f.files.get('1'), text)
  f.state.report.diagnostics = []
  await f.run()
  assert.equal(f.files.get('0'), text)
  assert.equal(f.files.get('1'), null)
  assert.equal(f.files.get('2'), '{')
  assert.equal(f.files.get('3'), '{"schemaVersion":2}')
  assert.deepEqual(f.requests, [])
})

test('reuse only verified merges and retain the original observation time', async () => {
  const f = fixture([record(pr, true)], [record()])
  f.files.set('0', serializeSnapshot(new Map([[pr, merged]])))
  await f.run()
  assert.deepEqual(f.requests, [pr])
  assert.equal(f.files.get('1'), null)
  f.state.verified = () => 'public'
  await f.run()
  assert.deepEqual(f.requests, [pr])
  assert.deepEqual(f.entry('1'), merged)
  assert.deepEqual(f.saves, [['projects/1/github-status.json']])
})

test('disputed revisions need confirmation before correcting even archive-only references', async () => {
  const f = fixture([record(pr, true)], [record()], [record()])
  f.state.verified = () => 'public'
  for (const id of ['0', '1'])
    f.files.set(id, serializeSnapshot(new Map([[pr, { ...merged, mergeCommit: id.repeat(40) }]])))
  const before = new Map(f.files)
  const failed = await syncSnapshots({
    store: f.store,
    client: {
      fetch: async () => [
        { input: pr, ref: null, ok: false, error: { code: 'timeout', message: 'Timeout' } },
      ],
    },
    confirm: async () => assert.fail('Do not save disputed facts.'),
  })
  assert.deepEqual(
    failed.problems.map((p) => p.reason),
    ['merge-conflict', 'timeout'],
  )
  assert.deepEqual(f.files, before)
  f.respond(pr, 'MERGED', 'PUBLIC', null)
  assert.equal((await f.run()).problems[0].reason, 'merge-conflict')
  assert.deepEqual(f.files, before)
  f.respond(pr, 'MERGED')
  await f.run()
  assert.deepEqual(f.requests, [pr, pr])
  assert.equal(f.saves.length, 1)
  for (const id of f.files.keys()) assert.equal(f.entry(id)?.mergeCommit, sha)
})

test('explicit repair requires a backup, reports incomplete history and always previews', async () => {
  const f = fixture([record(), record(issue, true)])
  f.state.firstSave = false
  f.files.set('0', '{')
  f.respond(pr, 'OPEN')
  const backup: string[] = []
  const run = (approve: boolean) =>
    syncSnapshots({
      client: f.client,
      store: f.store,
      rebuild: {
        projectId: '0',
        async backup(_revision, id) {
          backup.push(f.files.get(id)!)
        },
      },
      async confirm(preview) {
        assert.deepEqual(
          preview.problems.map((p) => p.reason),
          ['history-may-be-lost', 'archive-only'],
        )
        return approve
      },
    })
  assert.equal((await run(false)).status, 'cancelled')
  assert.deepEqual(backup, ['{'])
  assert.equal(f.files.get('0'), '{')
  assert.equal((await run(true)).status, 'saved')
  assert.equal(f.entry()?.state, 'open')
  f.files.set('0', '{"schemaVersion":2}')
  assert.equal((await run(true)).status, 'blocked')
  assert.deepEqual(f.requests, [pr, pr])
})

test('stage a real project file, reopen offline, reject stale input and delete the last entry', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'kiroku-snapshots-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const f = fixture([record()])
  const folder = join(directory, 'projects/0')
  await mkdir(folder, { recursive: true })
  const path = join(folder, 'github-status.json')
  const transaction: SnapshotTransaction = {
    async read(file) {
      try {
        return await readFile(join(directory, file), 'utf8')
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
        throw error
      }
    },
    async write(file, value) {
      await writeFile(join(directory, file), value)
    },
    async remove(file) {
      await unlink(join(directory, file))
    },
  }
  const root: CollectionSource = {
    label: 'sample',
    async directoryChain() {
      return ['projects', '0']
    },
    async listDirectory(relative) {
      return (await readdir(join(directory, relative), { withFileTypes: true })).map((item) => ({
        name: item.name,
        kind: item.isFile() ? 'file' : 'other',
        identity: relative + '/' + item.name,
      }))
    },
    async readSourceFile(file) {
      const text = await readFile(join(directory, file), 'utf8')
      return { text, identity: file, size: text.length, digest: text }
    },
  }
  f.store.load = async () => ({
    ...f.state,
    files: await readSnapshotFiles(root, f.state.projects),
  })
  f.store.save = async (_revision, changes) => {
    await stageSnapshots(transaction, changes)
    return true
  }
  f.respond(pr, 'MERGED')
  const first = await f.run()
  assert.equal(first.status, 'saved')
  const original = await readFile(path, 'utf8')
  const parsed = readSnapshot(original)
  assert.equal(parsed.kind, 'valid')
  assert.equal(parsed.targets.get(pr)?.mergeCommit, sha)
  await writeFile(path, 'pending edit')
  await assert.rejects(stageSnapshots(transaction, first.changes), /changed/)
  assert.equal(await readFile(path, 'utf8'), 'pending edit')
  await writeFile(path, original)
  f.state.inventory.projects[0].records = []
  await f.run()
  assert.deepEqual(await readdir(folder), [])
})

test('never replay an earlier response over a concurrent snapshot change', async () => {
  const f = fixture([record()])
  f.respond(pr, 'OPEN')
  const concurrent = serializeSnapshot(new Map([[pr, merged]]))
  const result = await f.run(async () => {
    f.files.set('0', concurrent)
    f.state.revision = '2'
    return true
  })
  assert.equal(result.status, 'stale')
  assert.equal(f.files.get('0'), concurrent)
  assert.deepEqual(f.saves, [])
})

test('a newly readable snapshot also invalidates an earlier response', async () => {
  const f = fixture([record()], [record()])
  f.state.firstSave = false
  f.files.delete('1')
  f.respond(pr, 'OPEN')
  const concurrent = serializeSnapshot(new Map([[pr, merged]]))
  const load = f.store.load
  let reads = 0
  f.store.load = async () => {
    if (++reads === 2) {
      f.files.set('1', concurrent)
      f.state.revision = '2'
    }
    return load()
  }
  assert.equal((await f.run()).status, 'stale')
  assert.equal(f.files.get('1'), concurrent)
  assert.deepEqual(f.saves, [])
})

test('a declaration reorder alone does not invalidate an identical preview', async () => {
  const f = fixture([record()], [record()])
  f.respond(pr, 'OPEN')
  await f.run(async () => {
    f.state.inventory.projects.reverse()
    f.state.revision = '2'
    return true
  })
  assert.equal(f.previews.length, 1)
  assert.deepEqual(f.requests, [pr])
  assert.equal(f.saves.length, 1)
})

test('correct disputed merge dates without discarding an undisputed commit', async () => {
  const f = fixture([record(pr, true)], [record()], [record()])
  f.state.verified = () => 'public'
  f.files.set(
    '0',
    serializeSnapshot(new Map([[pr, { ...merged, mergedAt: '2025-12-30T12:00:00Z' }]])),
  )
  f.files.set('1', serializeSnapshot(new Map([[pr, merged]])))
  f.respond(pr, 'MERGED', 'PUBLIC', null)
  await f.run()
  assert.equal(f.entry()?.mergedAt, date)
  assert.equal(f.entry()?.mergeCommit, sha)
  assert.deepEqual(f.entry('1'), merged)
  assert.deepEqual(f.entry('2'), merged)
  await f.run()
  assert.equal(f.saves.length, 1)
  assert.deepEqual(f.requests, [pr])
})

test('an explicit lookup can fill a missing merge commit without resuming ordinary checks', async () => {
  const f = fixture([record()])
  f.state.verified = () => 'public'
  f.files.set(
    '0',
    serializeSnapshot(new Map([[pr, { state: 'merged', mergedAt: date, observedAt: date }]])),
  )
  f.respond(pr, 'MERGED')
  await f.run()
  assert.deepEqual(f.requests, [])
  await syncSnapshots({
    client: f.client,
    store: f.store,
    confirm: async () => true,
    completeMerge: new Set([pr]),
  })
  assert.equal(f.entry()?.mergeCommit, sha)
  await f.run()
  assert.deepEqual(f.requests, [pr])
})

test('an explicit repository move groups delivery and wait links without querying archived records', () => {
  const active = record()
  const archived = record(issue, true)
  const prose = record('')
  prose.links = active.links
  const f = fixture([active, archived, prose])
  const destination = 'https://github.com/other/calendar'
  assert.deepEqual(repositoryMoveReport(f.state.inventory, repo, destination), {
    source: repo,
    destination,
    active: [active.recordRef],
    archived: [archived.recordRef],
  })
  assert.throws(() =>
    repositoryMoveReport(f.state.inventory, repo, 'https://example.org/other/calendar'),
  )
  assert.deepEqual(f.requests, [])
})

test('empty repair needs a backup and explicit approval, and never deletes on a failed check', async () => {
  const f = fixture([record()])
  f.files.set('0', '{')
  const rebuild = { projectId: '0', async backup() {} }
  const confirm = async () => true
  await assert.rejects(
    syncSnapshots({
      ...f,
      rebuild: {
        ...rebuild,
        async backup() {
          throw new Error('backup failed')
        },
      },
      confirm,
    }),
    /backup failed/,
  )
  assert.deepEqual(f.requests, [])
  await syncSnapshots({ ...f, rebuild, confirm })
  assert.equal(f.files.get('0'), '{')
  f.state.inventory.projects[0].records = []
  await syncSnapshots({ ...f, rebuild, confirm: async () => false })
  assert.equal(f.files.get('0'), '{')
  await syncSnapshots({ ...f, rebuild, confirm })
  assert.equal(f.files.get('0'), null)
})

test('move the last reference and reuse its verified merge before cleanup', async () => {
  const f = fixture([], [record()])
  f.files.set('0', serializeSnapshot(new Map([[pr, merged]])))
  f.state.verified = (id) => (id === '0' ? 'public' : undefined)
  assert.equal((await f.run()).status, 'saved')
  assert.deepEqual(f.requests, [])
  assert.equal(f.files.get('0'), null)
  assert.deepEqual(f.entry('1'), merged)
  assert.deepEqual(f.saves, [['projects/0/github-status.json', 'projects/1/github-status.json']])
})

test('a date-only recheck preserves a correct archive and verifies no historical SHA', async () => {
  const f = fixture([record()], [record(pr, true)], [record()])
  f.state.verified = () => 'public'
  const wrong = { ...merged, mergedAt: '2025-12-30T12:00:00Z' }
  const archive = serializeSnapshot(
    new Map([[pr, { state: 'merged', mergedAt: date, observedAt: date } as const]]),
  )
  f.files.set('0', serializeSnapshot(new Map([[pr, wrong]])))
  f.files.set('1', archive)
  f.respond(pr, 'MERGED', 'PUBLIC', null)
  const save = f.store.save
  let checked: SnapshotEntry | undefined
  f.store.save = async (revision, changes, verified) => {
    checked = verified.get(pr)?.entry
    return save(revision, changes, verified)
  }
  await f.run()
  assert.deepEqual(f.requests, [pr])
  assert.equal(f.files.get('1'), archive)
  assert.equal(f.entry()?.mergedAt, date)
  assert.equal(f.entry()?.mergeCommit, sha)
  assert.equal(checked?.mergedAt, date)
  assert.equal(checked?.mergeCommit, undefined)
  assert.deepEqual(f.entry('2'), checked)
})

test('keep conflicting evidence across retries when the last reference moves', async () => {
  const f = fixture([], [record(pr, true)], [record()])
  f.state.verified = () => 'public'
  f.files.set('0', serializeSnapshot(new Map([[pr, merged]])))
  const other = { ...merged, mergeCommit: 'b'.repeat(40) }
  f.files.set('1', serializeSnapshot(new Map([[pr, other]])))
  const before = new Map(f.files)
  for (const attempt of [1, 2]) {
    if (attempt === 2) f.respond(pr, 'MERGED', 'PUBLIC', null)
    assert.equal((await f.run()).problems[0].reason, 'merge-conflict')
    assert.deepEqual(f.files, before)
  }
  f.respond(pr, 'MERGED')
  assert.equal((await f.run()).status, 'saved')
  assert.deepEqual(f.requests, [pr, pr, pr])
  assert.equal(f.files.get('0'), null)
  assert.equal(f.entry('1')?.mergeCommit, sha)
  assert.equal(f.entry('2')?.mergeCommit, sha)
})

function waitingRecord() {
  return parseRecord({
    recordRef: crypto.randomUUID(),
    number: '002',
    directory: 'findings',
    text: [
      '# Upcoming change',
      '## Current summary',
      '- **ID** `' + crypto.randomUUID() + '`',
      '- **Assessment** `confirmed` Calendar.',
      '- **Next action** `after-merge` Check [the fix](' + pr + ').',
    ].join('\n'),
  })
}

test('background checks follow required merges and leave reference issues for manual sync', async () => {
  const f = fixture([record(issue), waitingRecord()])
  f.respond(pr, 'OPEN')
  f.respond(issue, 'OPEN')
  await syncSnapshots({ ...f, background: true, confirm: async () => true })
  assert.deepEqual(f.requests, [pr])
  assert.equal(f.entry('0', issue), undefined)
  f.requests.length = 0
  await f.run()
  assert.deepEqual(f.requests.sort(), [issue, pr].sort())
})

test('an archived wait cannot turn an active reference into a background request', async () => {
  const archived = waitingRecord()
  archived.directory = 'archive'
  const f = fixture([record(), archived, record(issue, true)])
  const before = serializeSnapshot(new Map([[issue, { state: 'open', observedAt: date }]]))
  f.files.set('0', before)
  f.respond(pr, 'OPEN')
  await syncSnapshots({ ...f, background: true, confirm: async () => true })
  assert.deepEqual(f.requests, [])
  assert.equal(f.files.get('0'), before)
  await f.run()
  assert.deepEqual(f.requests, [pr])
  assert.equal(f.entry('0', issue)?.state, 'open')
})

test('an unresolved delivery pauses cleanup even without an archive', async () => {
  const f = fixture([record('https://git.example.org/example/calendar/pull/1')])
  const before = serializeSnapshot(new Map([[pr, merged]]))
  f.files.set('0', before)
  assert.deepEqual((await f.run()).problems, [{ projectId: '0', reason: 'cleanup-paused' }])
  assert.equal(f.files.get('0'), before)
  assert.deepEqual(f.requests, [])
})
