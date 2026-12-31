import { mkdtemp, readFile, rmdir, unlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { expect, it, onTestFinished, vi } from 'vitest'
import {
  copyLimit,
  offlineInput,
  isOfflineLocal,
  type OfflineRequest,
  type OfflineTarget,
} from '../../shared/offline'
import { verifyTokenAccount } from '@kiroku/github-sync'
import { Accounts } from '../accounts'
import { protect } from '../token-storage'
import { GitHubFailure, type GitHubSession } from '../github-session'
import { denyOffline, offlineSignOut, removeLostOfflineAccess, runOffline } from './index'

vi.mock('node:fs/promises', { spy: true })

const version = '5b45620b-4b15-4660-8827-380a4c3ff822'
const at = '2026-03-14T12:00:00Z'
const next = '2026-03-14T12:01:00Z'
const head = 'a'.repeat(40)
const pr: OfflineTarget = { repo: 'example/train', number: 58, pull: true, id: 'PR_58' }
const issue: OfflineTarget = { repo: 'example/train', number: 72, pull: false, id: 'I_72' }
const separate: OfflineTarget = { repo: 'example/boat', number: 91, pull: false, id: 'I_91' }
const save = { kind: 'save', target: pr, diff: true } as const
const firstPage = { title: 'Private fictional schedule', at, state: 'OPEN', head, cursor: false }
const follow = { kind: 'follow', target: pr, activity: activity(firstPage) } as const
const list = { kind: 'list' } as const
const message = (id: string, body: string) => ({
  id,
  body,
  createdAt: at,
  author: { login: 'mira' },
})
function page<T>(node: T, nextPage: string | null, count = 2) {
  return {
    nodes: [node],
    totalCount: count,
    pageInfo: { hasNextPage: !!nextPage, endCursor: nextPage },
  }
}

function barrier() {
  let resolve!: () => void
  const promise = new Promise<void>((done) => {
    resolve = done
  })
  return { promise, resolve }
}

async function fixture() {
  const directory = await mkdtemp(join(tmpdir(), 'kiroku-offline-'))
  const path = join(directory, 'offline-12.json')
  onTestFinished(async () => {
    for (const file of [path, path + '.lock', join(directory, 'github-accounts.json')]) {
      await unlink(file).catch((error: NodeJS.ErrnoException) => {
        if (error.code !== 'ENOENT') throw error
      })
    }
    await rmdir(directory)
  })
  const server = {
    ...firstPage,
    viewer: 12,
    repoId: 'R_5',
    id: pr.id,
    files: 1,
    duplicate: false,
    changedCount: false,
    body: 'Selected conversation',
    patch: '@@ -1 +1 @@\n-old\n+new',
  }
  const memory = new Map<string, string>()
  const storage = {
    isAsyncEncryptionAvailable: vi.fn(async () => true),
    encryptStringAsync: vi.fn(async (value: string) => {
      const key = randomUUID()
      memory.set(key, value)
      return Buffer.from(key)
    }),
    decryptStringAsync: vi.fn(async (data: Buffer) => ({
      result: memory.get(data.toString())!,
      shouldReEncrypt: false,
    })),
  }
  function response(query: string, vars: Record<string, unknown>) {
    const target =
      vars.number === pr.number ? pr : vars.number === separate.number ? separate : issue
    const { pull, repo, number } = target
    const part = query.match(/query KirokuOffline(\w+)/)?.[1]
    const first = part === 'Conversation'
    const row = (id: string) => ({
      ...message(id, 'Review ' + id),
      submittedAt: at,
      state: 'COMMENTED',
    })
    const line = (id: string) => ({
      id: 'thread' + id,
      path: 'clock.ts',
      line: 7,
      originalLine: null,
      isResolved: false,
      isOutdated: false,
      comments:
        id === '1'
          ? page({ ...message('pending', 'Private pending review'), state: 'PENDING' }, 'replies')
          : page({ ...message('line2', 'Submitted line comment'), state: 'SUBMITTED' }, null, 1),
    })
    const item = {
      id: pull ? server.id : target.id,
      number,
      title: server.title,
      state: server.state,
      updatedAt: server.at,
      url: 'https://github.com/' + repo + '/' + (pull ? 'pull/' : 'issues/') + number,
      author: { login: 'izzy' },
      commentCount: { totalCount: server.cursor ? 3 : 2 },
      ...(pull
        ? {
            headRefOid: server.head,
            baseRefOid: 'b'.repeat(40),
            changedFiles: server.files,
            reviewDecision: null,
            reviewCount: { totalCount: 2 },
            threadCount: { totalCount: 2 },
          }
        : {}),
      ...(first
        ? {
            body: server.body,
            comments: page(message('c1', 'First message'), 'comments', server.cursor ? 3 : 2),
            ...(pull
              ? { reviews: page(row('r1'), 'reviews'), reviewThreads: page(line('1'), 'threads') }
              : {}),
          }
        : {}),
      ...(part === 'Comments'
        ? {
            comments: page(
              message(server.duplicate ? 'c1' : 'c2', 'Second message'),
              server.cursor ? 'comments' : null,
              server.cursor || server.changedCount ? 3 : 2,
            ),
          }
        : {}),
      ...(part === 'Reviews' ? { reviews: page(row('r2'), null) } : {}),
      ...(part === 'Threads' ? { reviewThreads: page(line('2'), null) } : {}),
    }
    return {
      data: {
        viewer: { databaseId: server.viewer, login: 'tester' },
        repository: {
          id: target === separate ? 'R_10' : server.repoId,
          nameWithOwner: repo,
          [pull ? 'pullRequest' : 'issue']: item,
        },
        ...(part === 'Replies'
          ? {
              node: {
                id: vars.thread,
                pullRequest: { id: pr.id },
                comments: page(
                  { ...message('line1', 'Published reply'), state: 'SUBMITTED' },
                  null,
                ),
              },
            }
          : {}),
      },
    }
  }
  const query = vi.fn<GitHubSession['graphql']>(async (q, vars) => response(q, vars))
  const get = vi.fn<GitHubSession['read']>(async () => [
    {
      filename: 'clock.ts',
      status: 'modified',
      sha: 'c'.repeat(40),
      additions: 1,
      deletions: 1,
      patch: server.patch,
    },
  ])
  const write = vi.fn(),
    stream = vi.fn()
  const session = {
    directory,
    storage,
    account: {
      version,
      id: 12,
      method: 'classic',
      state: 'connected',
      host: 'github.com',
      login: 'tester',
      notifications: 'unavailable',
    },
    current: () => true,
    lifetime: new AbortController().signal,
    signal: new AbortController().signal,
    read: get,
    graphql: query,
    write,
    verifyLog: vi.fn(),
    stream,
    foreground: vi.fn(() => true),
    offlineCredential: randomUUID(),
    offlineVerified: vi.fn(() => true),
    offlineOnly: false as boolean,
    denied: vi.fn(),
    identityMismatch: vi.fn(),
  } satisfies Parameters<typeof runOffline>[0]
  const run = (request: OfflineRequest) => runOffline(session, request)
  const restart = () => {
    session.offlineCredential = randomUUID()
    session.lifetime = new AbortController().signal
  }
  const signOut = (remove?: { copies: boolean; follows: boolean }) =>
    offlineSignOut(directory, storage, session.account, remove)
  const initial = async () => {
    const result = await run(save)
    expect(result.outcome).toBe('ok')
    return result.list!.cards[0]
  }
  return {
    directory,
    path,
    server,
    memory,
    storage,
    session,
    run,
    query,
    get,
    write,
    stream,
    response,
    restart,
    signOut,
    initial,
  }
}

it('limits IPC to bound targets, opaque local keys and explicit copy removals', () => {
  for (const request of [
    { ...save, url: 'https://example.invalid/' },
    { ...save, target: { ...pr, repo: 'example/..' } },
    { ...save, target: { ...pr, repo: 'example/train?ref=1' } },
    { ...save, headers: { Authorization: 'private' } },
    { kind: 'open', key: '../../files' },
    { kind: 'delete', key: version, revision: version },
    { kind: 'delete', key: version, revision: version, confirmed: false },
    { kind: 'check', query: 'arbitrary' },
  ])
    expect(offlineInput.safeParse({ version, request }).success).toBe(false)
  expect(offlineInput.safeParse({ version, request: save }).success).toBe(true)
  expect(isOfflineLocal({ kind: 'open', key: version })).toBe(true)
  expect(isOfflineLocal({ kind: 'check' })).toBe(false)
})

it('captures all published pages, verifies the head again, and reopens only the encrypted selection offline', async () => {
  const { initial, session, run, get, write, stream, query, restart, path, memory } =
    await fixture()
  const card = await initial()
  expect(query.mock.calls.map(([q]) => q.match(/KirokuOffline(\w+)/)?.[1])).toEqual([
    'Conversation',
    'Comments',
    'Reviews',
    'Threads',
    'Replies',
    'Status',
  ])
  expect(query.mock.calls[4][1]).toEqual({
    owner: 'example',
    name: 'train',
    number: 58,
    after: 'replies',
    thread: 'thread1',
  })
  expect(get.mock.calls).toEqual([['/repos/example/train/pulls/58/files?per_page=100&page=1']])
  const raw = await readFile(path, 'utf8')
  expect(raw).not.toMatch(/mira|example|clock|Private|message/)
  expect([...memory.values()].join()).not.toContain('Private pending review')
  restart()
  session.offlineOnly = true
  const state = await run({ kind: 'open', key: card.key })
  expect(state.outcome).toBe('ok')
  expect(state.list?.cards[0].copy).toMatchObject({
    locked: false,
    header: { head, title: 'Private fictional schedule' },
    diff: true,
    missingPatches: 0,
  })
  const copy = state.opened!.conversation
  expect(copy.comments.map((row) => row.id)).toEqual(['c1', 'c2'])
  expect(copy.reviews.map((row) => row.id)).toEqual(['r1', 'r2'])
  expect(copy.threads.flatMap((thread) => thread.comments.map((row) => row.id))).toEqual([
    'line1',
    'line2',
  ])
  expect(copy.files?.[0].hunks[0].lines).toEqual(['-old', '+new'])
  expect(query).toHaveBeenCalledTimes(6)
  expect(get).toHaveBeenCalledTimes(1)
  expect(write).not.toHaveBeenCalled()
  expect(stream).not.toHaveBeenCalled()
})

it('saves an issue without fetching PR details, reviews, logs or attachments', async () => {
  const { run, query, get, server, stream } = await fixture()
  server.body = '![private](https://files.invalid/a.jpg)'
  const result = await run({ ...save, target: issue, diff: false })
  expect(result.outcome).toBe('ok')
  const { key } = result.list!.cards[0]
  expect((await run({ kind: 'open', key })).opened?.conversation).toMatchObject({
    body: server.body,
    reviews: [],
    threads: [],
  })
  expect(
    query.mock.calls.every(([q]) => !/(pullRequest\(|reviewThreads\(|reviews\()/.test(q)),
  ).toBe(true)
  expect(get).not.toHaveBeenCalled()
  expect(stream).not.toHaveBeenCalled()
  expect((await run({ ...save, target: issue })).outcome).toBe('incomplete')
})

it('keeps the useful previous copy across network, budget, malformed page, revision and storage failures', async () => {
  const { run, server, query, get, storage, initial, response } = await fixture()
  const { key, copy } = await initial()
  const refresh = { kind: 'refresh', key } as const
  query.mockRejectedValueOnce(new GitHubFailure(0, true))
  expect((await run(refresh)).outcome).toBe('unavailable')
  query.mockRejectedValueOnce(new GitHubFailure(429))
  expect((await run(refresh)).outcome).toBe('limited')
  query.mockImplementationOnce(async () => ({
    data: { repository: null },
    errors: [
      {
        type: 'FORBIDDEN',
        path: ['repository'],
        message: 'You have exceeded a secondary rate limit.',
      },
    ],
  }))
  expect((await run(refresh)).outcome).toBe('limited')
  expect((await run({ kind: 'open', key })).outcome).toBe('ok')
  query
    .mockImplementationOnce(async (q, v) => response(q, v))
    .mockImplementationOnce(async (q, v) => {
      const raw = response(q, v)
      return { ...raw, errors: [{ type: 'INTERNAL', message: 'private server details' }] }
    })
  expect((await run(refresh)).outcome).toBe('incomplete')
  get.mockImplementationOnce(async () => {
    server.head = 'f'.repeat(40)
    return [{ filename: 'clock.ts', status: 'modified', sha: head, additions: 0, deletions: 0 }]
  })
  expect((await run(refresh)).outcome).toBe('changed')
  server.body = 'x'.repeat(copyLimit)
  expect((await run(refresh)).outcome).toBe('capacity')
  server.body = 'New content'
  storage.encryptStringAsync.mockRejectedValueOnce(new Error('storage'))
  expect((await run(refresh)).outcome).toBe('storage')
  const previous = await run({ kind: 'open', key })
  expect(previous.opened).toMatchObject({
    revision: copy!.revision,
    conversation: { body: 'Selected conversation' },
  })
  expect((await run(refresh)).outcome).toBe('ok')
  expect((await run({ kind: 'open', key })).opened?.conversation.body).toBe('New content')
  expect(
    (await run({ kind: 'delete', key, revision: copy!.revision, confirmed: true })).outcome,
  ).toBe('changed')
})

it('labels missing patches, refuses a partial file list, and never silently drops an existing complete patch', async () => {
  const { run, initial, server, get } = await fixture()
  server.patch = ''
  const card = await initial()
  expect(card.copy).toMatchObject({ diff: true, missingPatches: 1 })
  const refresh = { kind: 'refresh', key: card.key } as const
  server.patch = '@@ -1 +1 @@\n-old\n+new'
  expect((await run(refresh)).list?.cards[0].copy).toMatchObject({ missingPatches: 0 })
  get.mockResolvedValueOnce([])
  expect((await run(refresh)).outcome).toBe('incomplete')
  server.patch = ''
  expect((await run(refresh)).outcome).toBe('incomplete')
  expect((await run({ ...save, diff: false })).outcome).toBe('incomplete')
  expect((await run(list)).list?.cards[0].copy).toMatchObject({ missingPatches: 0 })
})

it('does not display a saved title for an unverified credential or another user, and requires fresh revalidation after rotation', async () => {
  const { run, initial, session, server, restart } = await fixture()
  const { key } = await initial()
  session.offlineVerified.mockReturnValue(false)
  const pending = await run(list)
  expect(JSON.stringify(pending)).not.toMatch(/example|train|Private/)
  expect((await run({ kind: 'open', key })).outcome).toBe('locked')
  session.offlineVerified.mockReturnValue(true)
  session.account.id = 22
  expect((await run(list)).list?.cards).toEqual([])
  session.account.id = 12
  session.account.version = randomUUID()
  restart()
  expect(JSON.stringify(await run(list))).not.toMatch(/example|train|Private/)
  server.body = 'Fresh authorized material'
  expect((await run({ kind: 'revalidate', key })).outcome).toBe('ok')
  expect((await run({ kind: 'open', key })).opened?.conversation.body).toBe(
    'Fresh authorized material',
  )
})

it('keeps scoped 404 locks through restart and elapsed time, with no title, route, or automatic deletion', async () => {
  const { initial, run, restart, query, session, signOut } = await fixture()
  const card = await initial()
  await run({ ...save, target: issue, diff: false })
  const refresh = { kind: 'refresh', key: card.key } as const
  query.mockRejectedValueOnce(new GitHubFailure(404))
  expect(await run(refresh)).toEqual({ outcome: 'denied' })
  expect(session.denied).toHaveBeenCalledWith({ repo: pr.repo, number: pr.number })
  restart()
  session.offlineOnly = true
  const time = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 365 * 86_400_000)
  onTestFinished(() => {
    time.mockRestore()
  })
  const locked = (await run(list)).list!
  expect(locked.cards[0].copy).toMatchObject({ locked: true })
  expect(JSON.stringify(locked.cards[0])).not.toMatch(
    /example|train|Private|PR_58|updatedAt|syncedAt/,
  )
  expect(locked.cards[1].copy?.locked).toBe(false)
  expect((await run({ kind: 'open', key: card.key })).outcome).toBe('locked')
  expect((await signOut()).copies).toBe(2)
  expect(
    (await run({ kind: 'delete', key: card.key, revision: card.copy!.revision, confirmed: true }))
      .list?.copies,
  ).toBe(1)
})

it('locks all copies on viewer mismatch and closes only the requested scope for nested access errors', async () => {
  const { initial, run, query, server, restart, session } = await fixture()
  const { key } = await initial()
  await run({ ...save, target: issue, diff: false })
  query.mockResolvedValueOnce({
    errors: [{ type: 'FORBIDDEN', path: ['repository', 'pullRequest', 'reviewThreads'] }],
  })
  expect((await run({ kind: 'refresh', key })).outcome).toBe('denied')
  expect((await run(list)).list?.cards.map((row) => row.copy?.locked)).toEqual([true, false])
  expect(session.identityMismatch).not.toHaveBeenCalled()
  server.viewer = 77
  expect((await run({ kind: 'revalidate', key })).outcome).toBe('denied')
  expect(session.identityMismatch).toHaveBeenCalledTimes(1)
  restart()
  expect((await run(list)).list?.cards.map((row) => row.copy?.locked)).toEqual([true, true])
  server.viewer = 12
  server.repoId = 'R_other'
  expect((await run({ kind: 'revalidate', key })).outcome).toBe('denied')
  server.repoId = 'R_5'
  expect(
    (await run({ kind: 'revalidate', key })).list?.cards.map((row) => row.copy?.locked),
  ).toEqual([false, true])
})

it('sets a durable fail-closed marker if the keychain cannot save a denial', async () => {
  const { initial, run, storage, directory, session, restart, path } = await fixture()
  const { key } = await initial()
  storage.isAsyncEncryptionAvailable.mockResolvedValue(false)
  await expect(
    denyOffline(directory, storage, session.account, { repo: pr.repo }),
  ).rejects.toThrow()
  expect(await readFile(path + '.lock', 'utf8')).toBe('locked')
  storage.isAsyncEncryptionAvailable.mockResolvedValue(true)
  restart()
  expect((await run({ kind: 'open', key })).outcome).toBe('locked')
  expect(JSON.stringify(await run(list))).not.toContain('Private fictional schedule')
})

it('never installs a late network result after permission loss or an explicit deletion', async () => {
  const { initial, run, storage, directory, session, query, response } = await fixture()
  const { key, copy } = await initial()
  const refresh = { kind: 'refresh', key } as const
  query.mockImplementationOnce(async (q, v) => {
    await denyOffline(directory, storage, session.account, { repo: pr.repo })
    return response(q, v)
  })
  expect((await run(refresh)).outcome).toBe('stale')
  expect((await run(list)).list?.cards[0].copy?.locked).toBe(true)
  query.mockImplementationOnce(async (q, v) => {
    expect(
      (await run({ kind: 'delete', key, revision: copy!.revision, confirmed: true })).outcome,
    ).toBe('ok')
    return response(q, v)
  })
  expect((await run({ kind: 'revalidate', key })).outcome).toBe('changed')
  expect((await run(list)).list?.copies).toBe(0)
})

it('checks independent follows only in the foreground, compares the last read revision and leaves the saved copy untouched', async () => {
  const { run, session, initial, query, server, write } = await fixture()
  const time = vi.spyOn(Date, 'now').mockReturnValue(Date.parse(at))
  onTestFinished(() => {
    time.mockRestore()
  })
  const { key } = await initial()
  expect((await run(follow)).list).toMatchObject({ copies: 1, follows: 1, attention: 0 })
  query.mockClear()
  const automatic = { kind: 'check', automatic: true } as const
  await run(automatic)
  expect(query).not.toHaveBeenCalled()
  time.mockReturnValue(Date.now() + 120000)
  session.foreground.mockReturnValue(false)
  await run(automatic)
  expect(query).not.toHaveBeenCalled()
  session.foreground.mockReturnValue(true)
  server.head = 'f'.repeat(40)
  server.at = next
  server.state = 'MERGED'
  const result = await run(automatic)
  expect(result.list?.attention).toBe(1)
  expect(result.list?.cards[0].follow).toMatchObject({
    changes: ['state', 'head'],
    lastRead: Date.parse(at),
  })
  expect(result.list?.cards[0].copy).toMatchObject({ header: { head, state: 'OPEN' } })
  await run(automatic)
  expect(query).toHaveBeenCalledTimes(1)
  expect((await run({ kind: 'open', key })).list?.attention).toBe(1)
  const seen = {
    kind: 'seen',
    activity: { ...activity(server), head },
  } as const
  expect((await run(seen)).list?.attention).toBe(1)
  expect((await run({ ...seen, activity: activity(server) })).list?.attention).toBe(0)
  expect((await run({ kind: 'unfollow', key })).list).toMatchObject({ copies: 1, follows: 0 })
  await run(automatic)
  expect(query).toHaveBeenCalledTimes(1)
  expect(write).not.toHaveBeenCalled()
})

it('hides ordinary follow previews offline and checks only the selected issue without fetching a conversation', async () => {
  const { run, session, query, get, write, restart } = await fixture()
  expect(
    (await run({ ...follow, target: issue, activity: activity(firstPage, issue) })).list,
  ).toMatchObject({ copies: 0, follows: 1 })
  expect(query.mock.calls[0][0]).not.toMatch(/body|pullRequest|reviewThreads/)
  restart()
  session.offlineOnly = true
  const offline = await run(list)
  expect(offline.list?.cards).toHaveLength(1)
  expect(JSON.stringify(offline)).not.toMatch(/example|train|Private/)
  expect((await run({ kind: 'check' })).outcome).toBe('unavailable')
  expect(query).toHaveBeenCalledTimes(1)
  session.offlineOnly = false
  expect((await run({ kind: 'check', automatic: true })).list?.cards[0].follow?.locked).toBe(false)
  expect(query).toHaveBeenCalledTimes(2)
  expect(get).not.toHaveBeenCalled()
  expect(write).not.toHaveBeenCalled()
})

it('keeps removal choices independent at sign-out and never restores a deleted selection on reconnect', async () => {
  const { run, initial, signOut, restart, session } = await fixture()
  const { key } = await initial()
  await run(follow)
  expect(await signOut()).toMatchObject({ copies: 1, follows: 1 })
  expect((await run(list)).list?.cards[0].copy?.locked).toBe(false)
  await signOut({ copies: false, follows: false })
  restart()
  expect(JSON.stringify(await run(list))).not.toMatch(/example|train|Private/)
  await run({ kind: 'revalidate', key })
  await signOut({ copies: true, follows: false })
  session.account.version = randomUUID()
  expect(await signOut()).toMatchObject({ copies: 0, follows: 1 })
  expect((await run({ kind: 'revalidate', key })).list).toMatchObject({ copies: 0, follows: 1 })
  await initial()
  await signOut({ copies: false, follows: true })
  expect(await signOut()).toMatchObject({ copies: 1, follows: 0 })
  await signOut({ copies: true, follows: true })
  expect(await signOut()).toEqual({ copies: 0, follows: 0, bytes: 0 })
})

it.each(['cli', 'temporary token'])(
  'keeps saved copies across a window change on the same %s until rotation or restart',
  async (method) => {
    const { directory, storage, query, get } = await fixture()
    const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      if (!String(input).endsWith('/user')) throw new Error('Unexpected request')
      return Response.json({ id: 12, login: 'tester' }, { headers: { 'x-oauth-scopes': 'repo' } })
    })
    onTestFinished(() => {
      fetch.mockRestore()
    })
    let rotate: (() => void) | undefined
    const accounts = new Accounts(
      directory,
      async () => ({
        ...(await verifyTokenAccount('ghp_fictional')),
        bindSession(session) {
          rotate = () => session.rotated()
        },
      }),
      storage,
    )
    const preview = await accounts.run(
      method === 'cli'
        ? { action: 'verify-cli', login: 'tester' }
        : { action: 'verify-token', token: 'ghp_fictional', remember: false },
    )
    if (preview.kind !== 'preview') throw new Error(preview.kind)
    const version = preview.next.version
    await accounts.run({ action: 'confirm', preview: version })
    const frame = new AbortController()
    const online = await accounts.session(version, frame.signal, () => true)
    if (!online) throw new Error('Missing active connection')
    const card = (await runOffline({ ...online, graphql: query, read: get }, save)).list!.cards[0]
    frame.abort()
    fetch.mockClear()
    const reopened = await accounts.localSession(version, new AbortController().signal, () => true)
    if (!reopened) throw new Error('Unexpected disconnect')
    const open = { kind: 'open', key: card.key } as const
    expect((await runOffline(reopened, open)).outcome).toBe('ok')
    expect(fetch).not.toHaveBeenCalled()
    if (method === 'cli') {
      rotate!()
      await accounts.drain()
      const next = await accounts.localSession(version, new AbortController().signal, () => true)
      expect((await runOffline(next!, open)).outcome).toBe('locked')
    } else {
      const restart = new Accounts(directory, undefined, storage)
      expect(
        await restart.localSession(version, new AbortController().signal, () => true),
      ).toBeUndefined()
    }
  },
)

it('requires fresh verification after a CLI token rotates even if GitHub account.version is unchanged', async () => {
  const { run, session, initial, restart } = await fixture()
  const account: GitHubSession['account'] = session.account
  account.method = 'cli'
  const { key } = await initial()
  expect((await run({ kind: 'open', key })).outcome).toBe('ok')
  restart()
  expect((await run({ kind: 'open', key })).outcome).toBe('locked')
  expect((await run({ kind: 'revalidate', key })).outcome).toBe('ok')
  expect((await run({ kind: 'open', key })).outcome).toBe('ok')
})

it('rejects duplicate, looping or drifting page boundaries without replacing the saved revision', async () => {
  const { initial, server, run } = await fixture()
  const { key, copy } = await initial()
  for (const flag of ['duplicate', 'cursor', 'changedCount'] as const) {
    server[flag] = true
    const result = await run({ kind: 'refresh', key })
    expect(result.outcome).toBe(flag === 'cursor' ? 'incomplete' : 'changed')
    expect((await run({ kind: 'open', key })).opened?.revision).toBe(copy?.revision)
    server[flag] = false
  }
})

it('drops ordinary titles on network failure, keeps explicit material and independently verifies the followed issue', async () => {
  const { initial, query, run } = await fixture()
  const { key } = await initial()
  await run(follow)
  const following = await run({
    ...follow,
    target: separate,
    activity: activity(firstPage, separate),
  })
  const otherKey = following.list!.cards[1].key
  query.mockRejectedValueOnce(new Error('offline'))
  expect((await run({ kind: 'check', key })).outcome).toBe('unavailable')
  const local = await run({ kind: 'open', key })
  expect(local.opened?.conversation.body).toBe('Selected conversation')
  expect(local.list?.cards.map((card) => card.follow?.locked)).toEqual([true, true])
  expect(JSON.stringify(local.list?.cards[1])).not.toContain(separate.repo)
  expect(
    (await run({ kind: 'check', key: otherKey })).list?.cards.map((card) => card.follow?.locked),
  ).toEqual([true, false])
})

it('does not invent a read time from an incomplete conversation or a status check', async () => {
  const { run, server } = await fixture()
  const first = await run({ kind: 'follow', target: pr })
  expect(first.list?.cards[0].follow).toMatchObject({ locked: false, lastRead: undefined })
  server.cursor = true
  const later = await run({ kind: 'check' })
  expect(later.list?.cards[0].follow).toMatchObject({ locked: false, lastRead: undefined })
  const read = await run({ kind: 'seen', activity: activity(server) })
  expect(read.list?.cards[0].follow).toMatchObject({ lastRead: expect.any(Number), changes: [] })
})

it.each(['state', 'head'])(
  'waits for an exact match before confirming a same-second %s change',
  async (field) => {
    const { run, server, restart } = await fixture()
    await run(follow)
    if (field === 'state') server.state = 'CLOSED'
    else server.head = 'c'.repeat(40)
    const current = activity(server)
    await run({ kind: 'seen', activity: current })
    restart()
    expect((await run({ kind: 'check' })).list?.attention).toBe(0)
    if (field === 'state') server.state = 'OPEN'
    else server.head = 'd'.repeat(40)
    expect((await run({ kind: 'check' })).list?.attention).toBe(1)
    expect((await run({ kind: 'seen', activity: current })).list?.attention).toBe(1)
    expect((await run({ kind: 'check' })).list?.attention).toBe(1)
  },
)

it.each([false, true])(
  'uses the displayed page when following again after a CLI restart (later change: %s)',
  async (changed) => {
    const { session, run, restart, server } = await fixture()
    const account: GitHubSession['account'] = session.account
    account.method = 'cli'
    await run(follow)
    restart()
    server.cursor = true
    const displayed = activity(server)
    const seen = await run({ kind: 'seen', activity: displayed })
    expect(seen.list?.cards[0].follow).toEqual({ locked: true })
    if (changed) server.state = 'CLOSED'
    const result = await run({ ...follow, activity: displayed })
    expect(result.list?.attention).toBe(changed ? 1 : 0)
    expect(result.list?.cards[0].follow).toMatchObject({
      locked: false,
      changes: changed ? ['state'] : [],
    })
  },
)

it('does not count a CLI access recheck as reading a new comment after restart', async () => {
  const { session, run, restart, server } = await fixture()
  const account: GitHubSession['account'] = session.account
  account.method = 'cli'
  const first = (await run(follow)).list!.cards[0]
  const prior = first.follow && !first.follow.locked ? first.follow.lastRead : undefined
  expect(prior).toBeDefined()
  restart()
  server.cursor = true
  expect((await run(list)).list?.cards[0].follow).toEqual({ locked: true })
  const checked = await run({ kind: 'revalidate', key: first.key, followOnly: true })
  expect(checked.list?.cards[0].follow).toMatchObject({
    locked: false,
    lastRead: prior,
    changes: ['comments'],
  })
  expect((await run({ kind: 'seen', activity: activity(server) })).list?.attention).toBe(0)
})

it('revalidates only the selected follow without opening or replacing a locked attached copy', async () => {
  const { initial, session, run, query, get } = await fixture()
  const { key, copy } = await initial()
  await run(follow)
  session.account.version = randomUUID()
  query.mockClear()
  get.mockClear()
  const result = await run({ kind: 'revalidate', key, followOnly: true })
  expect(result.list?.cards[0]).toMatchObject({
    follow: { locked: false, lastRead: undefined },
    copy: { locked: true, revision: copy!.revision },
  })
  expect(query).toHaveBeenCalledTimes(1)
  expect(query.mock.calls[0][0]).not.toContain('body')
  expect(get).not.toHaveBeenCalled()
  expect((await run({ kind: 'open', key })).outcome).toBe('locked')
})

it('removes managed material only on current independent proof for that account and repository', async () => {
  const { initial, directory, session, storage, run, signOut } = await fixture()
  const { key } = await initial()
  await run(follow)
  await run({ ...save, target: issue, diff: false })
  await run({ ...save, target: separate, diff: false })
  const proof = {
    kind: 'confirmed-effective-loss' as const,
    host: 'github.com' as const,
    accountId: 12,
    repo: pr.repo,
    repositoryId: 'R_5',
    current: () => true,
  }
  const remove = (input: typeof proof) =>
    removeLostOfflineAccess(directory, storage, session.account, input)
  await expect(remove({ ...proof, accountId: 34 })).rejects.toThrow()
  await expect(remove({ ...proof, current: () => false })).rejects.toThrow()
  await remove({ ...proof, repositoryId: 'R_other' })
  expect(await signOut()).toMatchObject({ copies: 3, follows: 1 })
  await remove(proof)
  const result = await run(list)
  expect(result.list).toMatchObject({ copies: 1, follows: 1 })
  expect(result.list?.cards[0]).toEqual({ key, follow: { locked: true } })
  expect(result.list?.cards[1].copy).toMatchObject({
    locked: false,
    header: { repo: separate.repo },
  })
  expect(JSON.stringify(result)).not.toContain(pr.repo)
})

it('will not release content when credential verification fails during decryption', async () => {
  const { initial, session, storage, run, memory } = await fixture()
  const { key } = await initial()
  storage.decryptStringAsync.mockImplementation(async (data) => {
    const result = memory.get(data.toString())!
    if (result.includes('Selected conversation')) session.offlineVerified.mockReturnValue(false)
    return { result, shouldReEncrypt: false }
  })
  expect(await run({ kind: 'open', key })).toEqual({ outcome: 'locked' })
  expect(JSON.stringify(await run(list))).not.toMatch(/Private|train|example/)
})

it('discards a status read when the app leaves the foreground or its session ends', async () => {
  const { query, response, run, restart, session, server } = await fixture()
  const { key } = (await run(follow)).list!.cards[0]
  restart()
  server.head = 'b'.repeat(40)
  query.mockImplementationOnce(async (q, v) => {
    session.foreground.mockReturnValue(false)
    return response(q, v)
  })
  expect((await run({ kind: 'check', automatic: true })).outcome).toBe('stale')
  session.foreground.mockReturnValue(true)
  const lifetime = new AbortController()
  session.lifetime = lifetime.signal
  query.mockImplementationOnce(async (q, v) => {
    lifetime.abort()
    return response(q, v)
  })
  expect((await run({ kind: 'check', key })).outcome).toBe('stale')
  restart()
  expect((await run({ kind: 'check', key })).list?.attention).toBe(1)
})

it('skips a queued check if its manual follow was removed during the previous lookup', async () => {
  const { query, run, response, restart } = await fixture()
  await run(follow)
  const { key } = (await run({ ...follow, target: issue, activity: activity(firstPage, issue) }))
    .list!.cards[1]
  restart()
  query.mockClear().mockImplementationOnce(async (q, v) => {
    await run({ kind: 'unfollow', key })
    return response(q, v)
  })
  expect((await run({ kind: 'check', automatic: true })).list?.follows).toBe(1)
  expect(query).toHaveBeenCalledTimes(1)
  expect(query.mock.calls[0][1].number).toBe(pr.number)
})

it('applies a repository denial even after focus loss without locking other repositories', async () => {
  const { query, run, initial, session, restart } = await fixture()
  await initial()
  await run(follow)
  await run({ ...save, target: issue, diff: false })
  await run({ ...save, target: separate, diff: false })
  restart()
  query.mockImplementationOnce(async () => {
    session.foreground.mockReturnValue(false)
    return {
      errors: [
        { type: 'NOT_FOUND', path: ['repository', 'pullRequest'] },
        { type: 'RATE_LIMITED' },
        { type: 'FORBIDDEN', path: ['repository'] },
      ],
    }
  })
  expect((await run({ kind: 'check', automatic: true })).outcome).toBe('denied')
  expect(session.denied).toHaveBeenCalledWith({ repo: pr.repo })
  expect((await run(list)).list?.cards.map((card) => card.copy?.locked)).toEqual([
    true,
    true,
    false,
  ])
})

it('rejects a lost credential while loading patches across the account', async () => {
  const { initial, run, session, get } = await fixture()
  const { key } = await initial()
  await run({ ...save, target: separate, diff: false })
  get.mockRejectedValueOnce(new GitHubFailure(401))
  expect((await run({ kind: 'refresh', key })).outcome).toBe('denied')
  expect(session.identityMismatch).toHaveBeenCalledTimes(1)
  expect((await run(list)).list?.cards.map((card) => card.copy?.locked)).toEqual([true, true])
})

it.each(['status', 'patch'])(
  'keeps both concurrent access denials when the second failure is a %s read',
  async (origin) => {
    const { session, run, initial, get, query, restart } = await fixture()
    const { key } = await initial()
    await run({ ...save, target: separate, diff: false })
    await run({ ...follow, target: separate, activity: activity(firstPage, separate) })
    restart()
    const ready = barrier()
    const finish = barrier()
    const delay = async () => {
      ready.resolve()
      await finish.promise
      throw new GitHubFailure(404)
    }
    if (origin === 'status') query.mockImplementationOnce(delay)
    else get.mockImplementationOnce(delay)
    const refresh = run({ kind: 'refresh', key })
    await ready.promise
    query.mockRejectedValueOnce(new GitHubFailure(404))
    expect((await run({ kind: 'check', automatic: true })).outcome).toBe('denied')
    finish.resolve()
    expect((await refresh).outcome).toBe('denied')
    expect(session.denied).toHaveBeenCalledTimes(2)
    restart()
    expect((await run(list)).list?.cards.map((row) => row.copy?.locked)).toEqual([true, true])
  },
)

it('compares patch coverage by file across additions, renames and removals', async () => {
  const { run, initial, server, get } = await fixture()
  const { key } = await initial()
  const refresh = { kind: 'refresh', key } as const
  const patch = {
    filename: 'clock.ts',
    status: 'modified',
    sha: 'c'.repeat(40),
    additions: 1,
    deletions: 1,
    patch: server.patch,
  }
  server.files = 2
  get.mockResolvedValueOnce([patch, { ...patch, filename: 'new.png', status: 'added', patch: '' }])
  const expanded = await run(refresh)
  expect(expanded.list?.cards[0].copy).toMatchObject({ missingPatches: 1 })
  server.files = 1
  server.patch = ''
  expect((await run(refresh)).outcome).toBe('incomplete')
  get.mockResolvedValueOnce([
    { ...patch, filename: 'watch.ts', previous_filename: 'clock.ts', status: 'renamed', patch: '' },
  ])
  expect((await run(refresh)).outcome).toBe('incomplete')
  expect((await run({ kind: 'open', key })).opened?.conversation.files?.[0].hunks).toHaveLength(1)
})

async function remembered() {
  const context = await fixture()
  const { directory, storage, session } = context
  const file = join(directory, 'github-accounts.json')
  const ciphertext = await protect(storage, 'ghp_fictional')
  const write = async (current: string) =>
    writeFile(
      file,
      JSON.stringify([
        { info: { ...session.account, version: current }, scopes: 'repo', ciphertext },
      ]),
    )
  await write(session.account.version)
  const restartAccount = () => new Accounts(directory, undefined, storage)
  return { ...context, restartAccount, rotate: write }
}

it('opens only the same persisted credential on a cold launch without accessing the network', async () => {
  const { initial, restartAccount, rotate, storage } = await remembered()
  const { key } = await initial()
  const open = async (current: string) => {
    const active = await restartAccount().localSession(
      current,
      new AbortController().signal,
      () => true,
    )
    expect(active?.offlineOnly).toBe(true)
    return runOffline(active!, { kind: 'open', key })
  }
  expect((await open(version)).opened?.conversation.body).toBe('Selected conversation')
  storage.isAsyncEncryptionAvailable.mockResolvedValueOnce(false)
  expect((await open(version)).opened).toBeUndefined()
  const another = randomUUID()
  await rotate(another)
  expect((await open(another)).outcome).toBe('locked')
})

it('waits for an external access denial before the account store finishes shutdown', async () => {
  const { initial, restartAccount, storage, run, memory } = await remembered()
  const { key } = await initial()
  const accounts = restartAccount()
  await accounts.run({ action: 'list' })
  const ready = barrier()
  const finish = barrier()
  storage.decryptStringAsync.mockImplementationOnce(async (data) => {
    ready.resolve()
    await finish.promise
    return { result: memory.get(data.toString())!, shouldReEncrypt: false }
  })
  accounts.lockOffline(version, { repo: pr.repo })
  await ready.promise
  const settled = vi.fn()
  const shutdown = accounts.drain().then(settled)
  await new Promise<void>((resolve) => setImmediate(resolve))
  const premature = settled.mock.calls.length
  finish.resolve()
  await shutdown
  expect(premature).toBe(0)
  expect((await run({ kind: 'open', key })).outcome).toBe('locked')
})

it('reports an unwritable lock on quit and retries when storage recovers', async () => {
  const { initial, restartAccount, run } = await remembered()
  const { key } = await initial()
  const accounts = restartAccount()
  await accounts.run({ action: 'list' })
  const error = new Error('Read-only volume')
  vi.mocked(writeFile).mockRejectedValueOnce(error).mockRejectedValueOnce(error)
  accounts.lockOffline(version, { repo: pr.repo })
  expect(await accounts.drain()).toMatchObject({ offlineLockNotSaved: true })
  expect(await accounts.drain()).toEqual({ deactivationNotSaved: false })
  expect((await run({ kind: 'open', key })).outcome).toBe('locked')
})

it.each(['repository', 'missing', 'target', 'limit', 'mixed'])(
  'preserves the scope of a %s response when Records syncs one saved item',
  async (kind) => {
    const { initial, run, restartAccount, restart } = await remembered()
    await initial()
    for (const target of [issue, separate]) await run({ ...save, target, diff: false })
    const accounts = restartAccount()
    const denied = vi.fn()
    const stop = accounts.onLibraryDenied(denied)
    const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      if (String(input).endsWith('/user'))
        return Response.json({ id: 12, login: 'tester' }, { headers: { 'x-oauth-scopes': 'repo' } })
      return Response.json({
        data: { viewer: { databaseId: 12 }, t0: kind === 'target' ? { target: null } : null },
        errors:
          kind === 'missing'
            ? []
            : [
                ...(kind === 'mixed' ? [{ type: 'RATE_LIMITED' }] : []),
                {
                  type: kind === 'limit' ? 'RATE_LIMITED' : 'FORBIDDEN',
                  path: kind === 'target' ? ['t0', 'target'] : ['t0'],
                  message: 'Not available',
                },
              ],
      })
    })
    onTestFinished(async () => {
      await accounts.drain()
      fetch.mockRestore()
      stop()
    })
    expect(
      await accounts.readBatch(version, ['https://github.com/example/train/pull/58']),
    ).toMatchObject([{ ok: false }])
    await accounts.drain()
    restart()
    const cards = (await run(list)).list!.cards
    const outcomes = await Promise.all(
      cards.map(({ key }) => run({ kind: 'open', key }).then((r) => r.outcome)),
    )
    expect(outcomes).toEqual([
      kind === 'limit' ? 'ok' : 'locked',
      ['repository', 'missing', 'mixed'].includes(kind) ? 'locked' : 'ok',
      'ok',
    ])
    if (kind === 'limit') expect(denied).not.toHaveBeenCalled()
    else
      expect(denied).toHaveBeenCalledWith(version, [
        kind === 'target' ? { repo: pr.repo, number: 58 } : { repo: pr.repo },
      ])
  },
)

it('keeps a verified saved copy readable when only the reading time cannot be saved', async () => {
  const { initial, run, storage, server, path } = await fixture()
  const { key } = await initial()
  await run(follow)
  const bytes = await readFile(path)
  const error = new Error('Read-only volume')
  storage.encryptStringAsync.mockRejectedValueOnce(error)
  expect(await run({ kind: 'open', key })).toMatchObject({
    outcome: 'ok',
    opened: { conversation: { body: server.body } },
  })
  expect(await readFile(path)).toEqual(bytes)
  storage.encryptStringAsync.mockRejectedValueOnce(error)
  expect((await run({ kind: 'unfollow', key })).outcome).toBe('storage')
  expect((await run(list)).list?.follows).toBe(1)
})

it.each(['resume', 'sync', 'direct'])(
  'locks only the affected saved item when %s loses access outside the library',
  async (origin) => {
    const { initial, run, restartAccount } = await remembered()
    const { key } = await initial()
    await run({ ...save, target: issue, diff: false })
    const accounts = restartAccount()
    const denied = vi.fn()
    const stop = accounts.onLibraryDenied(denied)
    const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      if (String(input).endsWith('/user'))
        return Response.json({ id: 12, login: 'tester' }, { headers: { 'x-oauth-scopes': 'repo' } })
      if (origin === 'sync')
        return Response.json({
          data: { viewer: { databaseId: 12 }, t0: { target: null } },
          errors: [{ type: 'FORBIDDEN', path: ['t0', 'target'], message: 'No access' }],
        })
      return Response.json({
        data: { viewer: { databaseId: 12 }, node: null, repository: { issueOrPullRequest: null } },
      })
    })
    onTestFinished(async () => {
      await accounts.drain()
      fetch.mockRestore()
      stop()
    })
    if (origin === 'sync') {
      expect(
        await accounts.readBatch(version, ['https://github.com/example/train/pull/58']),
      ).toMatchObject([{ ok: false, error: { code: 'forbidden' } }])
      expect(denied).toHaveBeenCalledWith(version, [{ repo: pr.repo, number: 58 }])
    } else {
      const result = await accounts.readWork(
        version,
        origin === 'resume'
          ? { kind: 'resume', id: pr.id }
          : { kind: 'read', target: 'example/train#58' },
      )
      expect(result).toMatchObject({ kind: 'error', reason: 'inaccessible' })
      if (origin === 'resume') expect(denied).toHaveBeenCalledWith(version, [{ id: pr.id }])
      else expect(denied).toHaveBeenCalledWith(version, [{ repo: pr.repo, number: 58 }])
    }
    await accounts.drain()
    expect((await run({ kind: 'open', key })).outcome).toBe('locked')
    expect((await run(list)).list?.cards.map(({ copy }) => copy?.locked)).toEqual([true, false])
  },
)

function activity(server: typeof firstPage, target = pr) {
  return {
    id: target.id,
    title: server.title,
    updatedAt: new Date(server.at).toISOString(),
    state: server.state as 'OPEN' | 'MERGED' | 'CLOSED',
    comments: server.cursor ? 3 : 2,
    ...(target.pull
      ? { head: server.head, base: 'b'.repeat(40), review: null, reviews: 2, threads: 2 }
      : {}),
  }
}

it('compares the first follow with the page on screen even when a new comment arrived in the same second', async () => {
  const { run, server } = await fixture()
  const before = activity(server)
  server.cursor = true
  const result = await run({ ...follow, activity: before })
  expect(result.list?.attention).toBe(1)
  expect(result.list?.cards[0].follow).toMatchObject({ changes: ['comments'] })
  expect((await run({ kind: 'seen', activity: before })).list?.attention).toBe(1)
  expect((await run({ kind: 'seen', activity: activity(server) })).list?.attention).toBe(0)
})

it('does not clear a same-second change for a stale page or missing review data', async () => {
  const { run, server } = await fixture()
  const { key } = (await run(follow)).list!.cards[0]
  const previous = activity(server)
  server.cursor = true
  expect((await run({ kind: 'check', key })).list?.attention).toBe(1)
  for (const stale of [
    previous,
    { ...activity(server), reviews: 1 },
    { ...activity(server), threads: 1 },
  ]) {
    expect((await run({ kind: 'seen', activity: stale })).list?.attention).toBe(1)
  }
  expect((await run({ kind: 'seen', activity: activity(server) })).list?.attention).toBe(0)
})

it.each([false, true])(
  'keeps the displayed version across a restart before polling (another change: %s)',
  async (changed) => {
    const { run, server, restart } = await fixture()
    await run(follow)
    restart()
    server.cursor = true
    const seen = await run({ kind: 'seen', activity: activity(server) })
    expect(seen.list?.cards[0].follow).toEqual({ locked: true })
    restart()
    if (changed) server.state = 'CLOSED'
    const result = await run({ kind: 'check' })
    expect(result.list?.cards[0].follow).toMatchObject({ changes: changed ? ['state'] : [] })
  },
)

it('compares each observation in a batch with the version actually seen, in either order', async () => {
  const { run, query, response, server } = await fixture()
  await run(follow)
  await run({ ...follow, target: issue, activity: activity(firstPage, issue) })
  const oldPage = activity(server, issue)
  query.mockImplementationOnce(async (q, v) => {
    const first = response(q, v)
    await run({ kind: 'seen', activity: oldPage })
    server.cursor = true
    return first
  })
  expect((await run({ kind: 'check' })).list?.attention).toBe(1)
  expect((await run({ kind: 'seen', activity: oldPage })).list?.attention).toBe(1)
  server.at = next
  for (const target of [pr, issue]) await run({ kind: 'seen', activity: activity(server, target) })
  expect((await run({ kind: 'check' })).list?.attention).toBe(0)
})
