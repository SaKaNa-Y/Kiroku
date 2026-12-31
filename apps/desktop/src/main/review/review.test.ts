import { randomUUID } from 'node:crypto'
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished, vi } from 'vitest'
import {
  reviewInput,
  type LineDraft,
  type ReviewAction,
  type ReviewData,
  type ReviewLocal,
  type ReviewRequest,
} from '../../shared/review'
import { GitHubFailure, type GitHubSession } from '../github-session'
import { clearReviewDrafts, denyReview, hasReviewDraft, runReview } from './index'

const open = { kind: 'open', repo: 'acme/trains', number: 81, id: 'PR_81' } as const
const head = 'b'.repeat(40),
  base = 'a'.repeat(40),
  prior = 'c'.repeat(40)
const file = {
  filename: 'src/route.ts',
  sha: 'd'.repeat(40),
  status: 'modified',
  additions: 2,
  deletions: 1,
  patch: '@@ -40,2 +40,3 @@ transfer\n const offset = 0\n-return 5\n+const walk = 7\n+return walk',
}
const pendingComment = {
  id: 'P1',
  subjectType: 'LINE' as const,
  path: file.filename,
  body: 'Prior note',
  line: 40,
  startLine: null as number | null,
  outdated: false,
}
function draft(line = 42): LineDraft {
  return {
    id: randomUUID(),
    revision: { head, base },
    line,
    start: 41,
    path: file.filename,
    body: 'My own draft ' + line,
    side: 'RIGHT',
  }
}
function reviewFixture() {
  const thread = {
    id: 'T1',
    path: file.filename,
    line: 41,
    startLine: null as number | null,
    originalLine: 41,
    originalStartLine: null,
    diffSide: 'RIGHT',
    startDiffSide: null as string | null,
    isResolved: false,
    isOutdated: false,
    viewerCanReply: true,
    viewerCanResolve: true,
    viewerCanUnresolve: false,
    comments: {
      totalCount: 1,
      nodes: [
        {
          id: 'C1',
          author: { login: 'noah' },
          state: 'SUBMITTED',
          body: 'Why seven?',
          diffHunk: file.patch,
          originalCommit: { oid: head } as { oid: string } | null,
        },
      ],
    },
  }
  const pending = {
    id: 'R1',
    state: 'PENDING',
    body: '',
    viewerDidAuthor: true,
    commit: { oid: head },
    comments: { totalCount: 1, nodes: [{ ...pendingComment }] },
  }
  const pr = {
    id: String(open.id),
    number: open.number,
    state: 'OPEN',
    locked: false,
    viewerDidAuthor: false,
    baseRefName: 'main',
    baseRefOid: base,
    headRefOid: head,
    changedFiles: 1,
    commits: {
      nodes: [
        { commit: { oid: prior, messageHeadline: 'Earlier' } },
        { commit: { oid: head, messageHeadline: 'Fix' } },
      ],
    },
    lastReview: {
      nodes: [
        {
          viewerDidAuthor: true,
          submittedAt: '2026-11-09T10:00:00Z',
          commit: { oid: prior } as { oid: string } | null,
        },
      ],
    },
    changes: { nodes: [] as { createdAt: string }[] },
    pending: { totalCount: 0, nodes: [] as (typeof pending)[] },
    reviewThreads: {
      totalCount: 1,
      nodes: [thread],
      pageInfo: { hasNextPage: false, endCursor: null },
    },
  }
  const viewer = { databaseId: 72, login: 'mika' }
  const repo = {
    nameWithOwner: open.repo,
    viewerPermission: 'READ',
    isArchived: false,
    pullRequest: pr,
  }
  return { pr, thread, viewer, repo, pending }
}

function pendingThread(
  pr: ReturnType<typeof reviewFixture>['pr'],
  note: typeof pendingComment,
  side = 'RIGHT',
) {
  const first = pr.reviewThreads.nodes[0]
  const thread = {
    ...first,
    id: 'thread-' + note.id,
    path: note.path,
    line: note.line,
    startLine: note.startLine,
    diffSide: side,
    startDiffSide: note.startLine ? side : null,
    comments: {
      totalCount: 1,
      nodes: [{ ...first.comments.nodes[0], id: note.id, state: 'PENDING', body: note.body }],
    },
  }
  pr.reviewThreads.nodes.push(thread)
  pr.reviewThreads.totalCount++
  return thread
}

it('cancels outstanding confirmations even when a newer snapshot can still be read', async () => {
  const { session, load, run, preview, write } = await fixture()
  session.readOrder = 4
  const view = await load()
  const confirm = await preview(view, { kind: 'resolve', thread: 'T1', resolved: true })
  denyReview(session.lifetime, open, 2)
  expect(await confirm()).toMatchObject({ kind: 'error', reason: 'stale' })
  expect(write).not.toHaveBeenCalled()
  expect(await run({ kind: 'compare', snapshot: view.snapshot, from: prior })).toMatchObject({
    kind: 'compared',
  })
})

it('retains only a newer authorized comparison after a delayed link denial', async () => {
  const { session, load, run } = await fixture()
  session.readOrder = 4
  const { snapshot } = await load()
  denyReview(session.lifetime, open, 2)
  expect(await run({ kind: 'compare', snapshot, from: prior })).toMatchObject({ kind: 'compared' })
  denyReview(session.lifetime, open, 5)
  expect(await run({ kind: 'compare', snapshot, from: prior })).toMatchObject({
    kind: 'error',
    reason: 'stale',
  })
})
async function fixture() {
  const directory = await mkdtemp(join(tmpdir(), 'kiroku-review-'))
  onTestFinished(() => rm(directory, { recursive: true, force: true }))
  const encrypted = new Map<string, string>()
  const model = reviewFixture()
  const lifetime = new AbortController()
  const write = vi.fn<GitHubSession['write']>(async () => {
    throw new Error('Unexpected write')
  })
  const read = vi.fn(async (path: string) => {
    if (path === '/repos/acme/trains/pulls/81/files?per_page=100&page=1') return [file]
    const from = path.match(/\/compare\/([a-f0-9]+)\.\.\./)?.[1]
    if (!from) throw new Error('Unexpected path')
    return {
      base_commit: { sha: from },
      merge_base_commit: { sha: from },
      status: 'ahead',
      files: [file],
    }
  })
  const graphql = vi.fn(async () =>
    structuredClone({ data: { viewer: model.viewer, repository: model.repo } }),
  )
  const session: GitHubSession = {
    lifetime: lifetime.signal,
    directory,
    current: () => !lifetime.signal.aborted,
    signal: new AbortController().signal,
    account: {
      id: 72,
      host: 'github.com',
      login: 'mika',
      state: 'connected',
      method: 'cli',
      version: randomUUID(),
      notifications: 'eligible',
    },
    storage: {
      isAsyncEncryptionAvailable: async () => true,
      encryptStringAsync: async (value) => {
        const key = randomUUID()
        encrypted.set(key, value)
        return Buffer.from(key)
      },
      decryptStringAsync: async (value) => ({
        result: encrypted.get(value.toString())!,
        shouldReEncrypt: false,
      }),
    },
    read,
    write,
    graphql,
    verifyLog: vi.fn(),
    stream: async () => {
      throw new Error('Unexpected stream')
    },
  }
  const run = (request: ReviewRequest) =>
    runReview(session, reviewInput.parse({ version: session.account.version, request }).request)
  async function load() {
    const result = await run(open)
    if (result.kind !== 'opened') throw Error(JSON.stringify(result))
    return result.data
  }
  async function save(view: ReviewData, local: Partial<ReviewLocal>) {
    const result = await run({
      kind: 'save',
      generation: view.generation,
      snapshot: view.snapshot,
      local: { ...view.local, ...local },
    })
    if (result.kind !== 'saved') throw Error(JSON.stringify(result))
    return { ...view, local: { ...view.local, ...local }, generation: result.generation }
  }
  async function preview(view: ReviewData, action: ReviewAction) {
    const result = await run({
      kind: 'preview',
      generation: view.generation,
      snapshot: view.snapshot,
      action,
    })
    if (result.kind !== 'preview') throw Error(JSON.stringify(result))
    return () =>
      run({ kind: 'confirm', ticket: result.ticket, confirmed: true, snapshot: view.snapshot })
  }
  return { ...model, write, read, graphql, session, lifetime, run, load, save, preview }
}

it('rejects arbitrary paths, extra mutation data and a confirmation without a ticket', () => {
  const valid = (request: unknown) =>
    reviewInput.safeParse({ version: randomUUID(), request }).success
  expect(valid(open)).toBe(true)
  for (const repo of ['acme/..', 'acme/x?other=1', 'acme/a/b', '../other'])
    expect(valid({ ...open, repo })).toBe(false)
  expect(valid({ ...open, url: 'https://other.example' })).toBe(false)
  expect(valid({ kind: 'confirm', snapshot: randomUUID(), confirmed: true })).toBe(false)
  expect(
    valid({
      kind: 'confirm',
      snapshot: randomUUID(),
      confirmed: true,
      ticket: randomUUID(),
      query: 'mutation',
    }),
  ).toBe(false)
})

it('uses the submitted review commit and falls back to PR files after a rewrite or incomplete page', async () => {
  const { load, read, pr, write, run } = await fixture()
  const first = await load()
  expect(first.interval).toMatchObject({ kind: 'changes', from: prior })
  expect(first.files[0].hunks[0].newStart).toBe(40)
  expect(read.mock.calls.map(([path]) => path)).toContain(
    '/repos/acme/trains/compare/' + prior + '...' + head + '?per_page=1',
  )
  pr.changes.nodes.push({ createdAt: '2026-11-10T01:00:00Z' })
  const rewritten = await load()
  expect(rewritten.interval).toEqual({ kind: 'fallback', reason: 'history' })
  expect(await run({ kind: 'compare', snapshot: rewritten.snapshot, from: prior })).toEqual({
    kind: 'compared',
    interval: rewritten.interval,
  })
  pr.changes.nodes = []
  pr.changedFiles = 2
  expect(await load()).toMatchObject({
    files: [{ path: file.filename }],
    partial: true,
    interval: { kind: 'fallback', reason: 'incomplete' },
  })
  expect(write).not.toHaveBeenCalled()
})

it('explains a rewrite even if GitHub no longer returns the reviewed commit', async () => {
  const { load, read, pr } = await fixture()
  pr.changes.nodes.push({ createdAt: '2026-11-10T01:00:00Z' })
  pr.lastReview.nodes[0].commit = null
  expect(await load()).toMatchObject({
    files: [{ path: file.filename }],
    interval: { kind: 'fallback', reason: 'history' },
  })
  pr.lastReview.nodes = []
  expect((await load()).interval).toBeUndefined()
  expect(read.mock.calls.some(([path]) => path.includes('/compare/'))).toBe(false)
})

it('keeps unselected local drafts across frame changes and pins the exact range when creating a pending review', async () => {
  const { write, load, save, preview, session } = await fixture()
  const line = draft(),
    left = draft(41)
  const view = await save(await load(), {
    lines: [line, left],
    summary: { body: 'Do not include', revision: { head, base } },
  })
  const confirm = await preview(view, { kind: 'pending', selected: [line.id] })
  expect(write).not.toHaveBeenCalled()
  const files = await readdir(session.directory)
  expect(await readFile(join(session.directory, files[0]), 'utf8')).not.toContain('My own draft')
  write.mockResolvedValueOnce({
    data: {
      result: {
        pullRequestReview: {
          id: 'R2',
          state: 'PENDING',
          viewerDidAuthor: true,
          commit: { oid: head },
          pullRequest: { id: open.id },
          comments: { totalCount: 1 },
        },
      },
    },
  })
  expect(await confirm()).toMatchObject({ kind: 'sent' })
  const [method, path, request] = write.mock.calls[0]
  expect([method, path]).toEqual(['POST', '/graphql'])
  expect(request).toMatchObject({ query: expect.stringContaining('addPullRequestReview(') })
  expect((request as { variables: unknown }).variables).toEqual({
    input: {
      pullRequestId: open.id,
      commitOID: head,
      threads: [
        {
          path: line.path,
          body: line.body,
          startLine: 41,
          startSide: 'RIGHT',
          line: 42,
          side: 'RIGHT',
        },
      ],
    },
  })
  expect(await confirm()).toMatchObject({ kind: 'error', reason: 'stale' })
  session.lifetime = new AbortController().signal
  expect((await load()).local).toEqual({ ...view.local, lines: [left] })
  expect(write).toHaveBeenCalledTimes(1)
})

it('keeps failed edits in the authorized frame until an encrypted save succeeds', async () => {
  const { load, run, session, save, write, graphql, pr } = await fixture()
  const first = await load()
  const line = draft()
  const local = { ...first.local, lines: [line] }
  const encrypt = session.storage!.encryptStringAsync
  session.storage!.encryptStringAsync = async () => {
    throw new Error('Locked')
  }
  expect(
    await run({ kind: 'save', snapshot: first.snapshot, generation: first.generation, local }),
  ).toEqual({ kind: 'error', reason: 'storage' })
  expect(await readdir(session.directory)).toEqual([])
  expect(await hasReviewDraft(session, open.repo.toUpperCase(), open.number)).toBe(true)
  expect(await hasReviewDraft(session, open.repo, open.number + 1)).toBe(false)
  const lifetime = session.lifetime
  session.lifetime = new AbortController().signal
  expect(await hasReviewDraft(session, open.repo, open.number)).toBe(false)
  expect((await load()).local.lines).toEqual([])
  session.lifetime = lifetime
  graphql.mockRejectedValueOnce(new GitHubFailure(403))
  expect(await run(open)).toMatchObject({ kind: 'error', reason: 'denied' })
  pr.headRefOid = prior
  const restored = await load()
  expect(restored).toMatchObject({ unsaved: true, local, head: prior })
  expect(
    await run({
      kind: 'preview',
      snapshot: restored.snapshot,
      generation: restored.generation,
      action: { kind: 'submit', verdict: 'APPROVE', selected: [] },
    }),
  ).toEqual({ kind: 'error', reason: 'storage' })
  session.storage!.encryptStringAsync = encrypt
  await save(restored, local)
  session.lifetime = new AbortController().signal
  expect(await load()).toMatchObject({ unsaved: false, local, head: prior })
  expect(write).not.toHaveBeenCalled()
})

it('keeps a conflicting edit separate from the newer draft and its preview', async () => {
  const { load, save, run, session, preview, write } = await fixture()
  const view = await save(await load(), { comment: { body: 'First', revision: { base, head } } })
  const lifetime = session.lifetime
  session.lifetime = new AbortController().signal
  const newer = await save(await load(), {
    comment: { body: 'Other window', revision: { base, head } },
  })
  session.lifetime = lifetime
  const local = {
    ...view.local,
    comment: { body: 'Unsaved in this window', revision: { base, head } },
  }
  expect(
    await run({ kind: 'save', snapshot: view.snapshot, generation: view.generation, local }),
  ).toEqual({ kind: 'error', reason: 'stale' })
  const reopened = await load()
  expect(reopened.local).toEqual(newer.local)
  expect(reopened.conflictingEdit).toEqual(local)
  await preview(reopened, { kind: 'comment' })
  expect(write).not.toHaveBeenCalled()
  expect((await load()).local).toEqual(newer.local)
})

it('refuses invalid line numbers and protects local work from a stale window', async () => {
  const { load, save, run, write } = await fixture()
  const { generation, snapshot, local } = await load()
  expect(
    await run({ kind: 'save', generation, snapshot, local: { ...local, lines: [draft(43)] } }),
  ).toMatchObject({ kind: 'error', reason: 'invalid' })
  const latest = await save(await load(), { lines: [draft()] })
  expect(await run({ kind: 'save', generation, snapshot: latest.snapshot, local })).toMatchObject({
    kind: 'error',
    reason: 'stale',
  })
  expect((await load()).local.lines).toEqual(latest.local.lines)
  expect(write).not.toHaveBeenCalled()
})

it.each(['identity', 'head', 'base', 'target', 'lifetime', 'permission', 'thread'] as const)(
  'stops a reply after a change to %s',
  async (field) => {
    const { load, save, preview, viewer, pr, lifetime, thread, write } = await fixture()
    const view = await save(await load(), {
      replies: [{ thread: 'T1', body: 'Seven minutes.', revision: { head, base } }],
    })
    const confirm = await preview(view, { kind: 'reply', thread: 'T1' })
    if (field === 'identity') viewer.databaseId++
    if (field === 'head') pr.headRefOid = prior
    if (field === 'base') pr.baseRefOid = prior
    if (field === 'target') pr.id = 'PR_OTHER'
    if (field === 'lifetime') lifetime.abort()
    if (field === 'permission') thread.viewerCanReply = false
    if (field === 'thread') thread.comments.nodes[0].body = 'Edited'
    expect(await confirm()).toMatchObject({ kind: 'error' })
    expect(write).not.toHaveBeenCalled()
  },
)

it('matches pending notes to their old and new sides by id before filtering unpublished threads', async () => {
  const { pr, pending, load, preview, write } = await fixture()
  pr.pending = { totalCount: 1, nodes: [pending] }
  const old = { ...pendingComment, id: 'left', line: 41 }
  const current = { ...old, id: 'right' }
  pending.comments = { totalCount: 2, nodes: [old, current] }
  pendingThread(pr, current)
  const first = pendingThread(pr, old, 'LEFT')
  const view = await load()
  expect(view.pending?.comments.map((c) => c.diffSide)).toEqual(['LEFT', 'RIGHT'])
  expect(view.threads.map((t) => t.id)).toEqual(['T1'])
  const confirm = await preview(view, { kind: 'submit', verdict: 'COMMENT', selected: [] })
  first.diffSide = 'RIGHT'
  expect(await confirm()).toMatchObject({ kind: 'error', reason: 'stale' })
  expect(write).not.toHaveBeenCalled()
})

it('does not publish a line comment when its pending thread is unavailable', async () => {
  const { pr, pending, load, run, write } = await fixture()
  pr.pending = { totalCount: 1, nodes: [pending] }
  const view = await load()
  expect(view.partial).toBe(true)
  expect(
    await run({
      kind: 'preview',
      snapshot: view.snapshot,
      generation: view.generation,
      action: { kind: 'submit', verdict: 'COMMENT', selected: [] },
    }),
  ).toMatchObject({ kind: 'error', reason: 'incomplete' })
  expect(write).not.toHaveBeenCalled()
})

it('rechecks the complete pending review and never silently combines it with the local selection', async () => {
  const { pr, pending, preview, load, save, write, run } = await fixture()
  pr.pending = { totalCount: 1, nodes: [pending] }
  pendingThread(pr, pending.comments.nodes[0])
  const line = draft()
  const view = await save(await load(), { lines: [line] })
  const action = { kind: 'submit', verdict: 'APPROVE', selected: [] } as const
  expect(
    await run({
      kind: 'preview',
      generation: view.generation,
      snapshot: view.snapshot,
      action: { ...action, selected: [line.id] },
    }),
  ).toMatchObject({ kind: 'error' })
  const confirm = await preview(view, { ...action, selected: [] })
  pending.comments.nodes[0].body = 'Edited on the web'
  expect(await confirm()).toMatchObject({ kind: 'error', reason: 'stale' })
  expect(write).not.toHaveBeenCalled()
  const retry = await preview(await load(), { ...action, selected: [] })
  write.mockResolvedValueOnce({
    data: {
      result: {
        pullRequestReview: {
          id: pending.id,
          state: 'APPROVED',
          viewerDidAuthor: true,
          pullRequest: { id: open.id },
          commit: { oid: head },
          comments: { totalCount: 1 },
        },
      },
    },
  })
  expect(await retry()).toMatchObject({ kind: 'sent' })
  expect(write.mock.calls[0][2]).toMatchObject({
    query: expect.stringContaining('submitPullRequestReview('),
  })
  expect((write.mock.calls[0][2] as { variables: unknown }).variables).toEqual({
    input: { pullRequestReviewId: pending.id, event: 'APPROVE' },
  })
  expect((await load()).local.lines).toEqual([line])
})

it('persists each successful append before a later one fails and never submits implicitly', async () => {
  const { pr, pending, load, save, preview, write } = await fixture()
  pr.pending = { totalCount: 1, nodes: [pending] }
  pendingThread(pr, pending.comments.nodes[0])
  const first = draft(),
    second = draft(41)
  const view = await save(await load(), { lines: [first, second] })
  const confirm = await preview(view, { kind: 'pending', selected: [first.id, second.id] })
  const added = {
    id: 'P2',
    subjectType: 'LINE' as const,
    body: first.body,
    path: first.path,
    line: first.line,
    startLine: first.start,
    outdated: false,
  }
  write
    .mockImplementationOnce(async () => {
      pending.comments.totalCount++
      pending.comments.nodes.push(added)
      pendingThread(pr, added)
      return {
        data: {
          result: {
            thread: {
              diffSide: 'RIGHT',
              startDiffSide: 'RIGHT',
              comments: {
                nodes: [
                  {
                    ...added,
                    viewerDidAuthor: true,
                    state: 'PENDING',
                    pullRequestReview: { id: pending.id },
                  },
                ],
              },
            },
          },
        },
      }
    })
    .mockRejectedValueOnce(new GitHubFailure(403, true))
  expect(await confirm()).toEqual({ kind: 'error', reason: 'partial', completed: 1 })
  expect((await load()).local.lines).toEqual([second])
  expect(write).toHaveBeenCalledTimes(2)
  for (const call of write.mock.calls)
    expect(call[2]).toMatchObject({ query: expect.stringContaining('addPullRequestReviewThread(') })
})

it('keeps an interrupted reply and requires a fresh check before allowing another write', async () => {
  const { load, save, preview, write, run } = await fixture()
  const reply = { thread: 'T1', body: 'Seven minutes.', revision: { head, base } }
  const action = { kind: 'reply', thread: 'T1' } as const
  const confirm = await preview(await save(await load(), { replies: [reply] }), action)
  write.mockRejectedValueOnce(new GitHubFailure(0, true))
  expect(await confirm()).toEqual({ kind: 'error', reason: 'uncertain' })
  const { uncertain, local, snapshot, generation } = await load()
  expect(uncertain).toEqual(action)
  expect(local.replies).toEqual([reply])
  expect(await run({ kind: 'preview', generation, snapshot, action })).toEqual({
    kind: 'error',
    reason: 'uncertain',
  })
  expect(await run({ kind: 'checked', generation, snapshot, confirmed: true })).toMatchObject({
    kind: 'saved',
  })
  expect(write).toHaveBeenCalledTimes(1)
})

it('separates a sent reply from a denied resolution and allows retrying only the resolution', async () => {
  const { load, save, preview, write } = await fixture()
  const reply = { thread: 'T1', body: 'Seven minutes.', revision: { head, base } }
  const confirm = await preview(await save(await load(), { replies: [reply] }), {
    kind: 'reply',
    thread: 'T1',
  })
  write.mockResolvedValueOnce({
    data: {
      result: {
        comment: {
          id: 'C2',
          body: reply.body,
          viewerDidAuthor: true,
          state: 'SUBMITTED',
          pullRequest: { id: open.id },
        },
      },
    },
  })
  expect(await confirm()).toMatchObject({ kind: 'sent' })
  const resolve = { kind: 'resolve', thread: 'T1', resolved: true } as const
  write.mockRejectedValueOnce(new GitHubFailure(403, true))
  expect(await (await preview(await load(), resolve))()).toEqual({
    kind: 'error',
    reason: 'denied',
  })
  const next = await load()
  expect(next.local.replies).toEqual([])
  write.mockResolvedValueOnce({ data: { result: { thread: { id: 'T1', isResolved: true } } } })
  expect(await (await preview(next, resolve))()).toMatchObject({ kind: 'sent' })
  expect(write.mock.calls.map((call) => (call[2] as { variables: unknown }).variables)).toEqual([
    { input: { pullRequestReviewThreadId: 'T1', body: reply.body } },
    { input: { threadId: 'T1' } },
    { input: { threadId: 'T1' } },
  ])
})

it('lets a maintainer comment on a locked PR without enabling reviews or restricted replies', async () => {
  const { load, save, preview, run, write, pr, repo, thread } = await fixture()
  pr.locked = true
  repo.viewerPermission = 'WRITE'
  thread.viewerCanReply = false
  const comment = { body: 'Please follow up here.', revision: { head, base } }
  const line = draft()
  const view = await save(await load(), {
    comment,
    replies: [{ ...comment, thread: thread.id }],
    lines: [line],
  })
  const { snapshot, generation } = view
  for (const action of [
    { kind: 'reply', thread: thread.id },
    { kind: 'pending', selected: [line.id] },
    { kind: 'submit', verdict: 'APPROVE', selected: [] },
  ] satisfies ReviewAction[]) {
    expect(await run({ kind: 'preview', snapshot, generation, action })).toEqual({
      kind: 'error',
      reason: 'denied',
    })
  }
  write.mockResolvedValueOnce({
    data: {
      result: {
        subject: { id: open.id },
        commentEdge: { node: { id: 'C2', body: comment.body, viewerDidAuthor: true } },
      },
    },
  })
  expect(await (await preview(view, { kind: 'comment' }))()).toMatchObject({ kind: 'sent' })
  expect(write).toHaveBeenCalledExactlyOnceWith(
    'POST',
    '/graphql',
    expect.objectContaining({
      query: expect.stringContaining('addComment('),
    }),
    expect.any(Function),
  )
})

it('rechecks locked conversation access before sending a reply', async () => {
  const { load, save, preview, write, pr, repo, thread } = await fixture()
  pr.locked = true
  repo.viewerPermission = 'MAINTAIN'
  const reply = { thread: thread.id, body: 'Seven minutes.', revision: { head, base } }
  const confirm = await preview(await save(await load(), { replies: [reply] }), {
    kind: 'reply',
    thread: thread.id,
  })
  repo.viewerPermission = 'READ'
  expect(await confirm()).toEqual({ kind: 'error', reason: 'denied' })
  expect(await load()).toMatchObject({ canComment: false, local: { replies: [reply] } })
  repo.viewerPermission = 'ADMIN'
  repo.isArchived = true
  expect(await load()).toMatchObject({ canComment: false, write: false })
  expect(write).not.toHaveBeenCalled()
})

it('protects private drafts for Inbox, separates accounts and removes only the selected account after sign-out', async () => {
  const { session, viewer, load, save, write } = await fixture()
  const check = () => hasReviewDraft(session, open.repo.toUpperCase(), open.number)
  expect(await check()).toBe(false)
  const first = await load()
  const view = await save(first, {
    viewed: [{ path: file.filename, version: first.files[0].version }],
  })
  expect(await check()).toBe(false)
  await save(view, { comment: { body: 'First account', revision: { head, base } } })
  expect(await check()).toBe(true)
  expect(await hasReviewDraft(session, open.repo, open.number + 1)).toBe(false)
  const original = session.account
  const storage = session.storage
  session.storage = undefined
  expect(await check()).toBeUndefined()
  expect((await load()).storage).toBe(false)
  session.storage = storage
  viewer.databaseId++
  session.account = { ...original, id: viewer.databaseId, version: randomUUID() }
  session.lifetime = new AbortController().signal
  expect(await check()).toBe(false)
  expect((await load()).local.comment).toBeUndefined()
  await save(await load(), { lines: [draft()] })
  await clearReviewDrafts(session.directory, original)
  expect(await check()).toBe(true)
  expect(await hasReviewDraft({ ...session, account: original }, open.repo, open.number)).toBe(
    false,
  )
  expect(await readdir(session.directory)).toHaveLength(1)
  expect(write).not.toHaveBeenCalled()
})

it('protects an interrupted approval even when the local draft list is empty', async () => {
  const { session, load, preview, write } = await fixture()
  const confirm = await preview(await load(), { kind: 'submit', verdict: 'APPROVE', selected: [] })
  write.mockRejectedValueOnce(new GitHubFailure(0, true))
  expect(await confirm()).toEqual({ kind: 'error', reason: 'uncertain' })
  expect(await hasReviewDraft(session, open.repo, open.number)).toBe(true)
  expect(write).toHaveBeenCalledTimes(1)
})

it('keeps direct submission separate from a PR comment, replies and unselected drafts', async () => {
  const { load, save, preview, write } = await fixture()
  const first = draft(),
    other = draft(41)
  const summary = { body: 'Please use a constant.', revision: { head, base } }
  const comment = { body: 'Separate PR note', revision: { head, base } }
  const replies = [{ thread: 'T1', body: 'Separate reply', revision: { head, base } }]
  const view = await save(await load(), { summary, lines: [first, other], comment, replies })
  const confirm = await preview(view, {
    kind: 'submit',
    verdict: 'REQUEST_CHANGES',
    selected: [first.id],
  })
  write.mockResolvedValueOnce({
    data: {
      result: {
        pullRequestReview: {
          id: 'R3',
          state: 'CHANGES_REQUESTED',
          viewerDidAuthor: true,
          pullRequest: { id: open.id },
          commit: { oid: head },
          comments: { totalCount: 1 },
        },
      },
    },
  })
  expect(await confirm()).toEqual({ kind: 'sent', completed: 1 })
  expect((write.mock.calls[0][2] as { variables: unknown }).variables).toEqual({
    input: {
      pullRequestId: open.id,
      commitOID: head,
      body: summary.body,
      event: 'REQUEST_CHANGES',
      threads: [
        {
          path: first.path,
          side: first.side,
          startSide: first.side,
          startLine: first.start,
          line: first.line,
          body: first.body,
        },
      ],
    },
  })
  const next = await load()
  expect(next.local).toEqual({ lines: [other], comment, replies, viewed: [] })
  write.mockResolvedValueOnce({
    data: {
      result: {
        subject: { id: open.id },
        commentEdge: {
          node: {
            id: 'C3',
            body: comment.body,
            viewerDidAuthor: true,
          },
        },
      },
    },
  })
  expect(await (await preview(next, { kind: 'comment' }))()).toMatchObject({ kind: 'sent' })
  expect(write.mock.calls[1][2]).toMatchObject({
    query: expect.stringContaining('addComment('),
    variables: { input: { subjectId: open.id, body: comment.body } },
  })
  expect((await load()).local).toEqual({ lines: [other], replies, viewed: [] })
})

it('requires a new anchor after a force push and prevents self-approval', async () => {
  const { pr, load, save, run, preview, write } = await fixture()
  const line = draft()
  await save(await load(), { lines: [line] })
  pr.headRefOid = 'e'.repeat(40)
  pr.viewerDidAuthor = true
  const next = await load()
  const { snapshot, generation } = next
  expect(next.local.lines).toEqual([line])
  expect(
    await run({
      kind: 'preview',
      snapshot,
      generation,
      action: { kind: 'pending', selected: [line.id] },
    }),
  ).toEqual({ kind: 'error', reason: 'invalid' })
  expect(
    await run({
      kind: 'preview',
      snapshot,
      generation,
      action: { kind: 'submit', verdict: 'APPROVE', selected: [] },
    }),
  ).toEqual({ kind: 'error', reason: 'denied' })
  const moved = await save(next, {
    lines: [{ ...line, start: 41, line: 41, revision: { head: pr.headRefOid, base } }],
  })
  await preview(moved, { kind: 'pending', selected: [line.id] })
  expect(write).not.toHaveBeenCalled()
})

it('treats a mismatched reply receipt as uncertain without clearing or replaying the draft', async () => {
  const { load, save, preview, write } = await fixture()
  const reply = { thread: 'T1', body: 'Local text', revision: { head, base } }
  const view = await save(await load(), { replies: [reply] })
  const confirm = await preview(view, { kind: 'reply', thread: reply.thread })
  write.mockResolvedValueOnce({
    data: {
      result: {
        comment: {
          id: 'C3',
          body: 'Wrong text',
          state: 'SUBMITTED',
          viewerDidAuthor: true,
          pullRequest: { id: open.id },
        },
      },
    },
  })
  expect(await confirm()).toEqual({ kind: 'error', reason: 'uncertain' })
  expect((await load()).local.replies).toEqual([reply])
  expect(write).toHaveBeenCalledTimes(1)
})

it('does not let missing review storage or incomplete remote content authorize writes', async () => {
  const { load, session, run, write, thread } = await fixture()
  const storage = session.storage
  session.storage = undefined
  const locked = await load()
  const action = { kind: 'resolve', thread: 'T1', resolved: true } as const
  const attempt = (view: ReviewData) =>
    run({ kind: 'preview', snapshot: view.snapshot, generation: view.generation, action })
  expect(await attempt(locked)).toMatchObject({ kind: 'error', reason: 'storage' })
  session.storage = storage
  thread.comments.totalCount = 101
  expect(await attempt(await load())).toMatchObject({ kind: 'error', reason: 'incomplete' })
  expect(write).not.toHaveBeenCalled()
})

it('blocks a write when a discussion crosses the page limit after preview, without reporting a partial publication', async () => {
  const { load, save, preview, thread, write } = await fixture()
  thread.comments.nodes = Array.from({ length: 100 }, (_, i) => ({
    ...thread.comments.nodes[0],
    id: 'C' + i,
  }))
  thread.comments.totalCount = 100
  const comment = { body: 'Local only', revision: { head, base } }
  const confirm = await preview(await save(await load(), { comment }), { kind: 'comment' })
  thread.comments.totalCount = 101
  expect(await confirm()).toEqual({ kind: 'error', reason: 'incomplete' })
  expect(write).not.toHaveBeenCalled()
  expect((await load()).local.comment).toEqual(comment)
})

it('keeps an inaccessible reply local and allows removing just that draft', async () => {
  const { load, save, run, pr, write } = await fixture()
  const reply = { thread: 'T1', body: 'Recover this text', revision: { head, base } }
  const comment = { body: 'Separate PR note', revision: { head, base } }
  await save(await load(), { comment, replies: [reply] })
  pr.reviewThreads = { ...pr.reviewThreads, totalCount: 0, nodes: [] }
  const { snapshot, generation, local } = await load()
  expect(local.replies).toEqual([reply])
  expect(
    await run({
      kind: 'preview',
      snapshot,
      generation,
      action: { kind: 'reply', thread: reply.thread },
    }),
  ).toEqual({ kind: 'error', reason: 'stale' })
  expect(
    await run({ kind: 'save', snapshot, generation, local: { ...local, replies: [] } }),
  ).toMatchObject({ kind: 'saved' })
  expect((await load()).local).toEqual({ ...local, replies: [] })
  expect(write).not.toHaveBeenCalled()
})

it('pins the first published comment’s original commit on outdated discussions and rejects an unverifiable target', async () => {
  const { load, save, preview, thread, write, run } = await fixture()
  thread.isOutdated = true
  thread.comments.nodes[0].originalCommit = { oid: prior }
  const view = await load()
  expect(view.threads[0].originalCommit).toBe(prior)
  const reply = { thread: thread.id, body: 'Old calculation', revision: { head, base } }
  const action = { kind: 'reply', thread: thread.id } as const
  const confirm = await preview(await save(view, { replies: [reply] }), action)
  thread.comments.nodes[0].originalCommit = null
  expect(await confirm()).toEqual({ kind: 'error', reason: 'stale' })
  const { generation, snapshot, local } = await load()
  expect(local.replies).toEqual([reply])
  expect(await run({ kind: 'preview', generation, snapshot, action })).toEqual({
    kind: 'error',
    reason: 'stale',
  })
  expect(write).not.toHaveBeenCalled()
})

it.each(['response', 'request', 'repository', 'pull'] as const)(
  'revokes a preview snapshot on an explicit %s metadata denial',
  async (kind) => {
    const { load, save, run, graphql, session, write } = await fixture()
    session.denied = vi.fn()
    const { snapshot, generation } = await save(await load(), {
      comment: { body: 'Private', revision: { head, base } },
    })
    if (kind === 'response') graphql.mockRejectedValueOnce(new GitHubFailure(404))
    else if (kind === 'request')
      session.graphql = async () => ({ errors: [{ type: 'FORBIDDEN', message: 'Unavailable' }] })
    else
      session.graphql = async () => ({
        errors: [{ type: 'NOT_FOUND', message: 'Unavailable' }],
        data: { repository: kind === 'repository' ? null : { pullRequest: null } },
      })
    expect(await run({ kind: 'compare', snapshot, from: prior })).toMatchObject({
      kind: 'error',
      reason: 'denied',
    })
    expect(session.denied).toHaveBeenCalledExactlyOnceWith(
      kind === 'pull' ? { repo: open.repo, number: open.number } : { repo: open.repo },
    )
    expect(
      await run({ kind: 'preview', snapshot, generation, action: { kind: 'comment' } }),
    ).toEqual({ kind: 'error', reason: 'stale' })
    expect(write).not.toHaveBeenCalled()
  },
)

it('scopes a file-list denial to the PR after the repository was confirmed', async () => {
  const { run, read, session } = await fixture()
  session.denied = vi.fn()
  read.mockRejectedValueOnce(new GitHubFailure(404))
  expect(await run(open)).toMatchObject({ kind: 'error', reason: 'denied', revoked: true })
  expect(session.denied).toHaveBeenCalledExactlyOnceWith({ repo: open.repo, number: open.number })
})

it('keeps the current PR available when only the selected comparison is missing', async () => {
  const { load, run, read, session, write } = await fixture()
  session.denied = vi.fn()
  const { snapshot, generation } = await load()
  read.mockRejectedValueOnce(new GitHubFailure(404))
  expect(await run({ kind: 'compare', snapshot, from: prior })).toEqual({
    kind: 'compared',
    interval: { kind: 'fallback', reason: 'unavailable' },
  })
  expect(
    await run({
      kind: 'preview',
      snapshot,
      generation,
      action: { kind: 'submit', selected: [], verdict: 'APPROVE' },
    }),
  ).toMatchObject({ kind: 'preview' })
  expect(session.denied).not.toHaveBeenCalled()
  expect(write).not.toHaveBeenCalled()
})

it('hides an inaccessible review after a failed check while preserving the unresolved receipt', async () => {
  const { load, preview, run, graphql, session, write } = await fixture()
  session.denied = vi.fn()
  const action = { kind: 'submit', verdict: 'APPROVE', selected: [] } as const
  write.mockRejectedValueOnce(new GitHubFailure(0, true))
  expect(await (await preview(await load(), { ...action, selected: [] }))()).toEqual({
    kind: 'error',
    reason: 'uncertain',
  })
  const { snapshot, generation } = await load()
  graphql.mockRejectedValueOnce(new GitHubFailure(403))
  const checked = { kind: 'checked', snapshot, generation, confirmed: true } as const
  expect(await run(checked)).toMatchObject({ kind: 'error', reason: 'denied' })
  expect(await run(checked)).toEqual({ kind: 'error', reason: 'stale' })
  expect((await load()).uncertain).toEqual(action)
  expect(session.denied).toHaveBeenCalledExactlyOnceWith({ repo: open.repo })
  expect(write).toHaveBeenCalledTimes(1)
})

it('distinguishes a request rejected before execution from a mutation error that includes data', async () => {
  const { load, save, preview, session, write } = await fixture()
  session.denied = vi.fn()
  const comment = { body: 'Private text', revision: { head, base } }
  const view = await save(await load(), { comment })
  const errors = [{ type: 'INSUFFICIENT_SCOPES', message: 'Missing permissions' }]
  write.mockResolvedValueOnce({ errors })
  const action = { kind: 'comment' } as const
  expect(await (await preview(view, action))()).toEqual({ kind: 'error', reason: 'denied' })
  const retry = await load()
  expect(retry.uncertain).toBeUndefined()
  expect(retry.local.comment).toEqual(comment)
  expect(write).toHaveBeenCalledTimes(1)
  write.mockResolvedValueOnce({ errors, data: { result: null } })
  expect(await (await preview(retry, action))()).toEqual({ kind: 'error', reason: 'uncertain' })
  expect((await load()).uncertain).toEqual(action)
  expect(session.denied).not.toHaveBeenCalled()
  expect(write).toHaveBeenCalledTimes(2)
})

it.each([
  {
    errors: [
      { type: 'NOT_FOUND', path: ['repository', 'pullRequest'] },
      { extensions: { code: 'RATE_LIMITED' } },
    ],
    denied: true,
  },
  {
    errors: [{ extensions: { code: 'FORBIDDEN' }, path: ['repository', 'pullRequest'] }],
    denied: true,
  },
  {
    errors: [{ type: 'FORBIDDEN', path: ['repository', 'pullRequest', 'reviews'] }],
    denied: false,
  },
  { errors: [{ extensions: { code: 'RATE_LIMITED' } }], denied: false },
])(
  'distinguishes PR denial from a nested error or cooldown ($errors)',
  async ({ errors, denied }) => {
    const { load, run, session } = await fixture()
    session.denied = vi.fn()
    const { snapshot, generation } = await load()
    session.graphql = async () => ({ data: { repository: { pullRequest: null } }, errors })
    expect(await run({ kind: 'compare', snapshot, from: prior })).toMatchObject({
      kind: 'error',
      reason: denied ? 'denied' : 'unavailable',
    })
    expect(session.denied).toHaveBeenCalledTimes(denied ? 1 : 0)
    expect(
      await run({
        kind: 'preview',
        snapshot,
        generation,
        action: { kind: 'submit', verdict: 'APPROVE', selected: [] },
      }),
    ).toMatchObject({ kind: denied ? 'error' : 'preview' })
  },
)

it.each([81, 82, undefined])(
  'observes a denial for %s during receipt encryption before dispatch',
  async (number) => {
    const { load, save, session, write, preview } = await fixture()
    const body = 'Check the transfer time'
    const view = await save(await load(), { comment: { body, revision: { head, base } } })
    const confirm = await preview(view, { kind: 'comment' })
    const encrypt = session.storage!.encryptStringAsync
    session.storage!.encryptStringAsync = async (value) => {
      denyReview(session.lifetime, { repo: open.repo, number })
      return encrypt(value)
    }
    write.mockResolvedValueOnce({
      data: {
        result: {
          subject: { id: open.id },
          commentEdge: { node: { body, id: 'C1', viewerDidAuthor: true } },
        },
      },
    })
    expect(await confirm()).toMatchObject({ kind: number === 82 ? 'sent' : 'error' })
    expect(write).toHaveBeenCalledTimes(number === 82 ? 1 : 0)
    const current = await load()
    expect(current.uncertain).toBeUndefined()
    expect(current.local.comment?.body).toBe(number === 82 ? undefined : body)
  },
)

it('discards a review that finishes loading after another reader lost the PR', async () => {
  const { graphql, session, run } = await fixture()
  const read = session.graphql
  session.graphql = async (...args) => {
    const result = await read(...args)
    if (graphql.mock.calls.length === 2) denyReview(session.lifetime, open)
    return result
  }
  expect(await run(open)).toMatchObject({ kind: 'error' })
})
