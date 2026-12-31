import { randomUUID } from 'node:crypto'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { checksInput, type ChecksRequest } from '../../shared/checks'
import { GitHubFailure, type GitHubSession } from '../github-session'
import { runChecks, verifiedRun, denyChecks } from './index'
import { validPath } from './metadata'
import { runInbox } from '../inbox'

const repo = 'demo/transit'
const sha = 'a'.repeat(40)
const previous = 'b'.repeat(40)
const job = {
  id: 902,
  run_id: 428,
  run_attempt: 2,
  head_sha: sha,
  run_url: 'https://api.github.com/repos/demo/transit/actions/runs/428',
  name: 'Tests (macOS)',
  labels: ['macos-latest'],
  status: 'completed',
  conclusion: 'failure',
  steps: [
    { number: 1, name: 'Prepare', status: 'completed', conclusion: 'success' },
    { number: 3, name: 'Verify', status: 'completed', conclusion: 'failure' },
    { number: 8, name: 'Deploy', status: 'queued', conclusion: null },
  ],
}
const target = { reader: randomUUID(), repo, number: 86 }
const { reader } = target
const view = randomUUID()
const run = { reader, run: 428, attempt: 2 }
const open = { kind: 'open', ...run, view, job: 902, step: 3 } as const
const resources: (() => Promise<void>)[] = []
afterEach(async () => {
  await Promise.all(resources.splice(0).map((release) => release()))
})

it('keeps a newer check reader after a late link denial and closes it on a new denial', async () => {
  const { session, list, call } = await fixture()
  session.readOrder = 4
  expect(await list()).toMatchObject({ kind: 'overview' })
  await denyChecks(session.lifetime, target, 2)
  expect(await call({ kind: 'history', reader })).toMatchObject({ kind: 'history' })
  await denyChecks(session.lifetime, target, 5)
  expect(await call({ kind: 'history', reader })).toMatchObject({
    kind: 'error',
    reason: 'account',
  })
})

async function fixture() {
  const directory = await mkdtemp(join(tmpdir(), 'kiroku-ci-test-'))
  const owner = new AbortController()
  resources.push(async () => {
    owner.abort()
    await rm(directory, { recursive: true, force: true })
  })
  const annotation = {
    path: 'src/猫 #?.ts',
    blobUrl: 'https://github.com/demo/transit/blob/' + sha + '/src/%E7%8C%AB%20%23%3F.ts',
    annotationLevel: 'FAILURE',
    message: 'Expected 5',
    location: { start: { line: 42 }, end: { line: 43 } },
  }
  const check = {
    __typename: 'CheckRun',
    id: 'check-id',
    repository: { nameWithOwner: repo },
    name: job.name,
    status: 'COMPLETED',
    conclusion: 'FAILURE',
    checkSuite: {
      app: { name: 'GitHub Actions' },
      commit: { oid: sha },
      workflowRun: {
        resourcePath: '/demo/transit/actions/runs/428',
        runNumber: 94,
        runAttempt: 2,
        workflow: { name: 'CI' },
      },
    },
    detailsUrl: 'https://github.com/demo/transit/actions/runs/428/job/902',
    annotations: { pageInfo: { hasNextPage: false }, nodes: [annotation] },
  }
  const external = {
    __typename: 'StatusContext',
    id: 'external',
    creator: { login: 'other' },
    state: 'PENDING',
    context: 'Preview',
    description: 'Building',
    commit: { oid: sha },
  }
  const contexts = {
    nodes: [check, external],
    pageInfo: { hasNextPage: false, endCursor: 'cursor' },
  }
  const commit = { oid: sha, statusCheckRollup: { state: 'FAILURE', contexts } }
  const pullRequest = { number: 86, headRefOid: sha, commits: { nodes: [{ commit }] } }
  function envelope(row: object) {
    return { data: { viewer: { databaseId: 15 }, repository: { nameWithOwner: repo, ...row } } }
  }
  const graphql = vi.fn(
    async (query: string, _variables: Record<string, unknown>): Promise<unknown> => {
      if (query.includes('CheckSource'))
        return envelope({
          object: {
            oid: sha,
            file: {
              path: annotation.path,
              mode: 0o100644,
              object: {
                __typename: 'Blob',
                isBinary: false,
                isTruncated: false,
                text: 'example\n'.repeat(50),
              },
            },
          },
        })
      if (query.includes('CheckHistory'))
        return envelope({
          pullRequest: {
            number: 86,
            baseRefOid: 'c'.repeat(40),
            headRefOid: sha,
            commits: {
              totalCount: 2,
              nodes: [{ commit: { oid: previous } }, { commit }],
              pageInfo: { hasPreviousPage: false },
            },
          },
        })
      if (query.includes('RevisionChecks'))
        return envelope({ object: { oid: previous, statusCheckRollup: null } })
      return envelope({ pullRequest })
    },
  )
  const read = vi.fn(async (path: string): Promise<unknown> => {
    if (path === '/repos/demo/transit/actions/runs/428/attempts/2')
      return {
        id: 428,
        repository: { full_name: repo },
        head_sha: sha,
        run_attempt: 2,
        run_number: 94,
        status: 'completed',
        conclusion: 'failure',
      }
    if (path === '/repos/demo/transit/actions/runs/428/attempts/2/jobs?per_page=100&page=1')
      return { total_count: 1, jobs: [job] }
    if (path === '/repos/demo/transit/actions/jobs/902') return job
    throw new GitHubFailure(404)
  })
  const stream = vi.fn(
    async (_path: string): Promise<ReadableStream<Uint8Array>> =>
      new ReadableStream({
        start(controller) {
          controller.enqueue(
            Buffer.from('reading\n##[error]input differs\nExpected 5\nReceived 7\n  at test.ts:42'),
          )
          controller.close()
        },
      }),
  )
  const browser = vi.fn(async (_url: string) => {})
  const write = vi.fn(async () => {
    throw new Error('No writes')
  })
  const session: GitHubSession = {
    account: {
      host: 'github.com',
      id: 15,
      login: 'demo',
      version: randomUUID(),
      state: 'connected',
      method: 'cli',
      notifications: 'unknown',
    },
    signal: new AbortController().signal,
    lifetime: owner.signal,
    current: () => !owner.signal.aborted,
    read,
    graphql,
    verifyLog: vi.fn(async () => {}),
    stream,
    write,
    directory,
  }
  const call = (request: ChecksRequest) =>
    runChecks(
      session,
      checksInput.parse({ version: session.account.version, request }).request,
      browser,
    )
  const list = () => call({ kind: 'overview', ...target })
  const jobs = () => call({ kind: 'attempt', ...run })
  return {
    call,
    list,
    jobs,
    session,
    graphql,
    read,
    browser,
    stream,
    write,
    check,
    envelope,
    owner,
    contexts,
    pullRequest,
    directory,
  }
}

it('lists check and provider evidence, opens only a confirmed completed step and leaves notifications and reruns alone', async () => {
  const { call, list, jobs, stream, write, session } = await fixture()
  expect(await list()).toMatchObject({
    sha,
    state: 'failed',
    partial: false,
    checks: [
      {
        job: 902,
        state: 'failed',
        run: { id: 428, number: 94, attempt: 2, sha },
        annotations: [{ path: 'src/猫 #?.ts', line: 42, source: true }],
      },
      { state: 'running', description: 'Building', provider: 'other', annotations: [] },
    ],
  })
  expect(await call(open)).toEqual({ kind: 'error', reason: 'unavailable' })
  expect(verifiedRun(session, reader, 428, 2)).toBeUndefined()
  expect(await jobs()).toMatchObject({ kind: 'attempt', partial: false, jobs: [{ id: 902 }] })
  expect(verifiedRun(session, reader, 428, 2)).toMatchObject({
    repo,
    number: 86,
    run: { id: 428, attempt: 2 },
  })
  expect(await call({ ...open, step: 8 })).toMatchObject({ kind: 'error' })
  expect(await call({ ...open, job: 998 })).toMatchObject({ kind: 'error' })
  expect(stream).not.toHaveBeenCalled()
  expect(await call(open)).toMatchObject({ kind: 'progress', bytes: 0 })
  expect(stream).toHaveBeenCalledWith(
    '/repos/demo/transit/actions/jobs/902/steps/3/logs',
    expect.any(AbortSignal),
  )
  expect(await call({ kind: 'advance', view, reader })).toMatchObject({
    phase: 'complete',
    lines: 5,
    errors: [{ start: 2, end: 5 }],
  })
  expect(await call({ kind: 'rows', view, reader, start: 4, count: 1 })).toMatchObject({
    rows: [{ number: 4, text: 'Received 7' }],
  })
  expect(await call({ kind: 'find', view, reader, start: 1, query: 'test.ts:42' })).toMatchObject({
    hits: [5],
    partial: false,
  })
  expect(write).not.toHaveBeenCalled()
})

it('rejects an arbitrary revision, a changed job and an incomplete job listing', async () => {
  const { list, call, jobs, read, stream, graphql, envelope } = await fixture()
  await list()
  expect(await call({ kind: 'revision', reader, sha: previous })).toMatchObject({ kind: 'error' })
  expect(await call({ kind: 'history', reader })).toMatchObject({ commits: [sha, previous] })
  expect(await call({ kind: 'revision', reader, sha: previous })).toMatchObject({
    sha: previous,
    state: 'none',
  })
  graphql.mockResolvedValueOnce(envelope({ object: { oid: sha, statusCheckRollup: null } }))
  expect(await call({ kind: 'revision', reader, sha: previous })).toEqual({
    kind: 'error',
    reason: 'unavailable',
  })
  read
    .mockResolvedValueOnce({
      id: 428,
      repository: { full_name: repo },
      head_sha: sha,
      run_attempt: 2,
      run_number: 94,
    })
    .mockResolvedValueOnce({ total_count: 2, jobs: [job] })
  expect(await jobs()).toMatchObject({ partial: true })
  read.mockResolvedValueOnce({ ...job, run_attempt: 1 })
  expect(await call(open)).toMatchObject({ kind: 'error' })
  expect(stream).not.toHaveBeenCalled()
})

function commitPage(total: number, offset = 0) {
  const commits = Array.from({ length: total }, (_, i) =>
    i === 0 ? sha : i.toString(16).padStart(40, '0'),
  )
  const nodes = commits
    .slice(offset, offset + 50)
    .reverse()
    .map((oid) => ({ commit: { oid } }))
  return {
    number: target.number,
    headRefOid: sha,
    baseRefOid: 'd'.repeat(40),
    commits: {
      nodes,
      totalCount: total,
      pageInfo: { hasPreviousPage: offset + 50 < total, startCursor: 'cursor-' + (offset + 50) },
    },
  }
}

const history = { kind: 'history', reader } as const
const more = { ...history, earlier: true }

it.each([50, 51, 100, 101, 251])('pages through %i commits only on request', async (total) => {
  const { list, call, graphql, envelope, read, stream, write } = await fixture()
  await list()
  graphql.mockClear()
  for (let offset = 0; offset < total; offset += 50) {
    graphql.mockResolvedValueOnce(envelope({ pullRequest: commitPage(total, offset) }))
    const result = await call(offset ? more : history)
    expect(graphql).toHaveBeenCalledTimes(offset / 50 + 1)
    expect(graphql).toHaveBeenLastCalledWith(
      expect.stringContaining('commits(last: 50, before: $before)'),
      expect.objectContaining({ before: offset ? 'cursor-' + offset : null }),
    )
    expect(result).toMatchObject({
      kind: 'history',
      total,
      earlier: offset + 50 < total,
      partial: false,
    })
    if (result.kind !== 'history') throw new Error('Expected history')
    expect(result.commits).toHaveLength(Math.min(total, offset + 50))
    expect(result.commits[0]).toBe(sha)
    expect(result.commits.at(-1)).toBe((result.commits.length - 1).toString(16).padStart(40, '0'))
    expect(result).not.toHaveProperty('cursor')
  }
  expect(await call(more)).toMatchObject({ kind: 'error' })
  expect(read).not.toHaveBeenCalled()
  expect(stream).not.toHaveBeenCalled()
  expect(write).not.toHaveBeenCalled()
})

it('keeps an interrupted page retryable and never certifies a duplicated, missing or looping page', async () => {
  const { list, call, graphql, envelope } = await fixture()
  await list()
  const page = commitPage(151)
  page.commits.nodes[0] = page.commits.nodes[1]
  page.commits.nodes[2].commit.oid = ''
  graphql.mockResolvedValueOnce(envelope({ pullRequest: page }))
  expect(await call(history)).toMatchObject({
    commits: expect.objectContaining({ length: 48 }),
    partial: true,
    earlier: true,
  })
  graphql.mockRejectedValueOnce(new GitHubFailure(502))
  expect(await call(more)).toMatchObject({ kind: 'error', reason: 'unavailable' })
  const second = commitPage(151, 50)
  second.commits.pageInfo.startCursor = page.commits.pageInfo.startCursor
  graphql.mockResolvedValueOnce(envelope({ pullRequest: second }))
  expect(await call(more)).toMatchObject({
    commits: expect.objectContaining({ length: 98 }),
    partial: true,
    earlier: false,
  })
  expect(graphql.mock.calls.slice(-2).map(([, args]) => args.before)).toEqual([
    'cursor-50',
    'cursor-50',
  ])
  expect(await call(more)).toMatchObject({ kind: 'error' })
  const duplicate = commitPage(50)
  duplicate.commits.nodes[0] = duplicate.commits.nodes[1]
  graphql.mockResolvedValueOnce(envelope({ pullRequest: duplicate }))
  expect(await call(history)).toMatchObject({
    commits: expect.objectContaining({ length: 49 }),
    partial: true,
    earlier: false,
  })
})

it.each(['baseRefOid', 'headRefOid'] as const)(
  'preserves the selected log across a change to %s without joining pages',
  async (field) => {
    const { list, jobs, call, graphql, envelope, stream } = await fixture()
    await list()
    await jobs()
    await call(open)
    await call({ kind: 'advance', reader, view })
    const first = commitPage(51)
    const second = commitPage(51, 50)
    second[field] = 'e'.repeat(40)
    graphql
      .mockResolvedValueOnce(envelope({ pullRequest: first }))
      .mockResolvedValueOnce(envelope({ pullRequest: second }))
    const loaded = await call(history)
    expect(await call(more)).toEqual({ ...loaded, changed: true, partial: true, earlier: false })
    expect(
      await call({ kind: 'revision', reader, sha: second.commits.nodes[0].commit.oid }),
    ).toMatchObject({ kind: 'error' })
    expect(await call({ kind: 'rows', view, reader, start: 2, count: 1 })).toMatchObject({
      rows: [{ number: 2, text: '##[error]input differs' }],
    })
    expect(stream).toHaveBeenCalledTimes(1)
    graphql.mockResolvedValueOnce(envelope({ pullRequest: first }))
    expect(await call(history)).toEqual(loaded)
  },
)

it('drops a late commit page after account retirement', async () => {
  const { list, call, graphql, envelope, owner } = await fixture()
  await list()
  graphql.mockImplementationOnce(async () => {
    owner.abort()
    return envelope({ pullRequest: commitPage(51) })
  })
  expect(await call(history)).toEqual({ kind: 'error', reason: 'account' })
})

it('lists independent workflow runs on the selected SHA and keeps attempts outside the rollup accessible', async () => {
  const { list, call, read, stream, write } = await fixture()
  await list()
  const lookup = { kind: 'runs', reader, sha: previous } as const
  expect(await call(lookup)).toMatchObject({ kind: 'error' })
  await call(history)
  const other = {
    id: 39,
    name: 'CI',
    repository: { full_name: repo },
    run_attempt: 3,
    head_sha: previous,
    run_number: 7,
  }
  read.mockResolvedValueOnce({
    total_count: 5,
    workflow_runs: [
      other,
      { ...other, id: 40 },
      { ...other, name: 'Lint', id: 41 },
      { ...other, id: 42, head_sha: sha },
      { ...other, id: 43, repository: { full_name: 'other/transit' } },
    ],
  })
  expect(await call(lookup)).toMatchObject({
    runs: [{ id: 39 }, { id: 40 }, { id: 41 }],
    partial: true,
  })
  expect(read).toHaveBeenCalledWith(
    '/repos/demo/transit/actions/runs?head_sha=' + previous + '&per_page=100&page=1',
  )
  read
    .mockResolvedValueOnce({ ...other, run_attempt: 1, conclusion: 'failure' })
    .mockResolvedValueOnce({ total_count: 0, jobs: [] })
  expect(await call({ ...run, kind: 'attempt', run: 39, attempt: 1 })).toMatchObject({
    kind: 'attempt',
    state: 'failed',
    run: { id: 39, sha: previous },
  })
  expect(await call({ ...run, kind: 'attempt', run: 42 })).toMatchObject({ kind: 'error' })
  expect(stream).not.toHaveBeenCalled()
  expect(write).not.toHaveBeenCalled()
})

it('preserves the confirmed result when an expired step log is gone', async () => {
  const { list, jobs, session, stream, call } = await fixture()
  await list()
  await jobs()
  stream.mockRejectedValueOnce(new GitHubFailure(410))
  expect(await call(open)).toEqual({ kind: 'error', reason: 'expired' })
  expect(verifiedRun(session, reader, 428, 2)?.jobs).toMatchObject([{ id: 902, state: 'failed' }])
  expect(await call({ kind: 'rows', reader, view, start: 1, count: 1 })).toMatchObject({
    kind: 'error',
  })
})

async function noticeFixture(path: string) {
  const f = await fixture()
  const { session, read } = f
  const url = 'https://api.github.com/repos/' + repo
  const item = {
    id: '410',
    repository: { full_name: repo },
    updated_at: '2026-01-01T10:00:00Z',
    subject: { title: 'CI #94 · Attempt 3 passed', type: 'CheckSuite', url: url + path },
    reason: 'ci_activity',
    unread: true,
  }
  session.account.notifications = 'eligible'
  await runInbox(session, { kind: 'permission', setting: 'read', enabled: true })
  async function refresh() {
    read.mockResolvedValueOnce([item]).mockResolvedValueOnce([])
    const feed = await runInbox(session, { kind: 'refresh' })
    const activity = feed.snapshot!.threads[0].activity!
    return { kind: 'notification', reader, thread: item.id, activity } as const
  }
  const request = await refresh()
  read.mockClear()
  const metadata = {
    id: 428,
    name: 'CI',
    repository: { full_name: repo },
    url: url + '/actions/runs/428',
    run_number: 94,
    run_attempt: 3,
    head_sha: sha,
    check_suite_id: 82,
  }
  return { ...f, request, metadata, refresh, item }
}

it('resolves a standalone notification to its explicit attempt without granting a rerun', async () => {
  const { call, request, read, metadata, session, stream, write, graphql, jobs } =
    await noticeFixture('/actions/runs/428/attempts/2')
  expect(await call({ ...request, activity: randomUUID() })).toMatchObject({ kind: 'error' })
  expect(read).not.toHaveBeenCalled()
  read.mockResolvedValueOnce(metadata)
  expect(await call(request)).toMatchObject({
    kind: 'notification',
    attempt: 2,
    pull: undefined,
    runs: [{ id: 428, sha, attempt: 3 }],
  })
  expect(await jobs()).toMatchObject({
    kind: 'attempt',
    state: 'failed',
    run: { id: 428, attempt: 2 },
  })
  expect(verifiedRun(session, reader, 428, 2, true)).toBeUndefined()
  expect(await call(history)).toMatchObject({ kind: 'error' })
  expect(graphql).not.toHaveBeenCalled()
  expect(write).not.toHaveBeenCalled()
  expect(stream).not.toHaveBeenCalled()
})

it('retains only independently verified runs on PR denial, then retires them on repository denial', async () => {
  const { call, request, read, metadata, session, stream, write, graphql, jobs, list, envelope } =
    await noticeFixture('/actions/runs/428/attempts/2')
  read.mockResolvedValueOnce({
    ...metadata,
    pull_requests: [{ number: 86, url: 'https://api.github.com/repos/' + repo + '/pulls/86' }],
  })
  expect(await call(request)).toMatchObject({ pull: 86 })
  await list()
  await call(history)
  read.mockResolvedValueOnce({
    total_count: 1,
    workflow_runs: [{ ...metadata, id: 600, url: undefined }],
  })
  await call({ kind: 'runs', reader, sha })
  await jobs()
  await call(open)
  await call({ kind: 'advance', reader, view })
  session.denied = vi.fn()
  graphql.mockResolvedValueOnce(envelope({ pullRequest: null }))
  expect(await list()).toMatchObject({ kind: 'error', reason: 'access' })
  expect(session.denied).toHaveBeenCalledWith({ repo, number: 86 })
  const first = { kind: 'rows', reader, view, start: 1, count: 1 } as const
  expect(await call(first)).toMatchObject({ rows: [{ text: 'reading' }] })
  expect(await call(history)).toMatchObject({ kind: 'error' })
  expect(await call({ kind: 'revision', reader, sha: previous })).toMatchObject({ kind: 'error' })
  expect(await call({ kind: 'browser', ...run, run: 600 })).toMatchObject({ kind: 'error' })
  expect(await jobs()).toMatchObject({ kind: 'attempt', state: 'failed' })
  expect(stream).toHaveBeenCalledTimes(1)
  expect(write).not.toHaveBeenCalled()
  await denyChecks(session.lifetime, { repo })
  expect(await call(first)).toMatchObject({ kind: 'error', reason: 'account' })
})

it('rejects an unconfirmed attempt and a same-second notification replacement', async () => {
  const { call, request, read, metadata, refresh, item, jobs, write, stream } = await noticeFixture(
    '/actions/runs/428/attempts/2',
  )
  read.mockResolvedValueOnce(metadata)
  await call(request)
  read.mockResolvedValueOnce({ ...metadata, conclusion: 'success' })
  expect(await jobs()).toMatchObject({ kind: 'error', reason: 'access' })
  expect(await call(open)).toMatchObject({ kind: 'error' })
  item.subject.url = item.subject.url.replace('/attempts/2', '/attempts/3')
  const current = await refresh()
  expect(current.activity).not.toBe(request.activity)
  expect(await call(request)).toMatchObject({ kind: 'error' })
  expect(write).not.toHaveBeenCalled()
  expect(stream).not.toHaveBeenCalled()
})

it('offers ambiguous suite candidates separately and ignores a matching title, another suite and another repo', async () => {
  const { call, request, read, metadata, stream, write } = await noticeFixture('/check-suites/82')
  const other = { ...metadata, url: undefined, id: 493 }
  read.mockResolvedValueOnce({
    total_count: 4,
    workflow_runs: [
      metadata,
      other,
      { ...other, id: 494, check_suite_id: 27 },
      { ...other, id: 495, repository: { full_name: 'private/other' } },
    ],
  })
  const response = await call(request)
  expect(response).toMatchObject({
    kind: 'notification',
    partial: true,
    runs: [{ id: 428 }, { id: 493 }],
  })
  expect(response).not.toHaveProperty('attempt')
  expect(read).toHaveBeenCalledExactlyOnceWith(
    '/repos/demo/transit/actions/runs?check_suite_id=82&per_page=100&page=1',
  )
  expect(await call({ ...run, kind: 'attempt', run: 494 })).toMatchObject({ kind: 'error' })
  expect(stream).not.toHaveBeenCalled()
  expect(write).not.toHaveBeenCalled()
})

it('offers only a verified repository destination for a missing or restricted run', async () => {
  const { call, request, read, browser } = await noticeFixture('/actions/runs/428')
  read
    .mockRejectedValueOnce(new GitHubFailure(403))
    .mockResolvedValueOnce({ full_name: 'another/repo' })
  expect(await call(request)).toMatchObject({ kind: 'notification', runs: [], actionsPage: false })
  expect(await call({ kind: 'actionsPage', reader })).toMatchObject({ kind: 'error' })
  expect(browser).not.toHaveBeenCalled()
  read.mockRejectedValueOnce(new GitHubFailure(404)).mockResolvedValueOnce({ full_name: repo })
  expect(await call(request)).toMatchObject({ kind: 'notification', runs: [], actionsPage: true })
  expect(await call({ kind: 'actionsPage', reader })).toMatchObject({ kind: 'done' })
  expect(browser).toHaveBeenCalledExactlyOnceWith('https://github.com/demo/transit/actions')
})

it('retires an open notification log when Inbox read permission ends', async () => {
  const { session, call, read, request, metadata, jobs } = await noticeFixture(
    '/actions/runs/428/attempts/2',
  )
  read.mockResolvedValueOnce(metadata)
  await call(request)
  await jobs()
  await call(open)
  await call({ kind: 'advance', reader, view })
  const first = { kind: 'rows', reader, view, start: 1, count: 1 } as const
  expect(await call(first)).toMatchObject({ rows: [{ text: 'reading' }] })
  await runInbox(session, { kind: 'permission', setting: 'read', enabled: false })
  expect(await call(first)).toEqual({ kind: 'error', reason: 'account' })
  expect(await jobs()).toEqual({ kind: 'error', reason: 'account' })
})

it('drops notification metadata after a concurrent permission change', async () => {
  const { session, call, read, request, metadata, jobs } = await noticeFixture('/actions/runs/428')
  read.mockImplementationOnce(async () => {
    await runInbox(session, { kind: 'permission', setting: 'read', enabled: false })
    return metadata
  })
  expect(await call(request)).toMatchObject({ kind: 'error' })
  expect(await jobs()).toMatchObject({ kind: 'error' })
})

it('withdraws a pass when the PR head changes before the commit list catches up', async () => {
  const { list, pullRequest, contexts, check } = await fixture()
  pullRequest.commits.nodes[0].commit.statusCheckRollup.state = 'SUCCESS'
  check.conclusion = 'SUCCESS'
  contexts.nodes = [check]
  expect(await list()).toMatchObject({ sha, state: 'passed', partial: false })
  const moved = '7'.repeat(40)
  pullRequest.headRefOid = moved
  expect(await list()).toEqual({
    kind: 'overview',
    sha: moved,
    state: 'unknown',
    checks: [],
    partial: true,
  })
  pullRequest.headRefOid = 'invalid'
  expect(await list()).toEqual({ kind: 'error', reason: 'unavailable' })
})

it('rejects misbound workflow links and limits the renderer to trusted routes', async () => {
  const { list, call, jobs, check, session, browser } = await fixture()
  check.checkSuite.workflowRun.resourcePath = '/other/repo/actions/runs/428'
  expect(await list()).toMatchObject({
    checks: [{ run: undefined, job: undefined }, { provider: 'other' }],
  })
  expect(await jobs()).toMatchObject({ kind: 'error' })
  expect(await call({ kind: 'browser', ...run })).toMatchObject({ kind: 'error' })
  expect(browser).not.toHaveBeenCalled()
  for (const request of [
    { ...open, apiPath: '/user' },
    { ...open, job: -1 },
    { ...open, step: 0 },
    { kind: 'overview', ...target, repo: 'demo/..' },
    { kind: 'overview', ...target, repo: 'demo/name?x' },
    { kind: 'rows', view, reader, start: 1, count: 201 },
    { kind: 'rows', view, reader, start: 1, count: 10, focus: 0 },
    { kind: 'source', reader, check: 'x', sha, index: 0, url: 'file:///tmp' },
  ]) {
    expect(checksInput.safeParse({ version: session.account.version, request }).success).toBe(false)
  }
})

it('opens the original annotation only on a pinned text blob, with path segments encoded once', async () => {
  const { list, call, graphql, browser, check } = await fixture()
  check.annotations.nodes[0].blobUrl += '#L42-L43'
  await list()
  expect(graphql.mock.calls[0][0]).toContain('blobUrl')
  const source = {
    kind: 'source',
    reader,
    sha,
    check: check.id,
    index: 0,
    path: check.annotations.nodes[0].path,
    line: 42,
    browse: true,
  } as const
  expect(await call({ ...source, browse: false })).toMatchObject({
    kind: 'source',
    sha,
    line: 42,
    rows: expect.arrayContaining([{ number: 42, text: 'example', truncated: false }]),
  })
  expect(browser).not.toHaveBeenCalled()
  expect(await call({ ...source, path: 'not-the-annotation' })).toMatchObject({ kind: 'error' })
  await call(source)
  expect(browser).toHaveBeenCalledWith(
    'https://github.com/demo/transit/blob/' + sha + '/src/%E7%8C%AB%20%23%3F.ts#L42-L43',
  )
  graphql.mockResolvedValueOnce({
    data: { viewer: { databaseId: 15 }, repository: { nameWithOwner: repo, object: null } },
  })
  expect(await call(source)).toEqual({ kind: 'error', reason: 'source' })
  expect(await call({ ...source, sha: previous })).toEqual({ kind: 'error', reason: 'source' })
  expect(browser).toHaveBeenCalledTimes(1)
  for (const path of [
    '',
    '..',
    'src/../../../../settings',
    '/root',
    'a//b',
    'a/./b',
    'C:\\file',
    'a\nb',
    'a\u202eb',
    '\uD800',
  ])
    expect(validPath(path)).toBe(false)
  expect(await call({ kind: 'browser', ...run })).toMatchObject({ kind: 'done' })
  expect(browser).toHaveBeenLastCalledWith(
    'https://github.com/demo/transit/actions/runs/428/attempts/2',
  )
})

it('shares one authorized transfer through the last close, then starts cold and charges repeated bytes', async () => {
  const { list, call, jobs, stream } = await fixture()
  await list()
  await jobs()
  const other = randomUUID()
  await call(open)
  const result = await call({ kind: 'advance', view, reader })
  if (result.kind !== 'progress') throw new Error('No log')
  await call({ ...open, view: other })
  await call({ kind: 'close', reader, view })
  expect(await call({ kind: 'rows', reader, view: other, start: 1, count: 1 })).toMatchObject({
    rows: [{ text: 'reading' }],
  })
  await call({ kind: 'close', reader, view: other })
  expect(await call({ kind: 'rows', reader, view, start: 1, count: 1 })).toMatchObject({
    kind: 'error',
  })
  expect(await call(open)).toMatchObject({ bytes: 0, lines: 0, cumulative: result.bytes })
  expect(stream).toHaveBeenCalledTimes(2)
})

it('clears private output and pending actions on credential replacement', async () => {
  const { list, jobs, call, owner, session, stream } = await fixture()
  await list()
  await jobs()
  let cancelled = false
  stream.mockResolvedValueOnce(
    new ReadableStream({
      cancel() {
        cancelled = true
      },
    }),
  )
  await call(open)
  const waiting = call({ kind: 'advance', reader, view })
  owner.abort()
  expect(await waiting).toEqual({ kind: 'error', reason: 'account' })
  expect(cancelled).toBe(true)
  expect(verifiedRun(session, reader, 428, 2)).toBeUndefined()
  expect(await call({ kind: 'rows', reader, view, start: 1, count: 2 })).toMatchObject({
    reason: 'account',
  })
  const newFrame = { ...session, lifetime: new AbortController().signal, current: () => true }
  expect(
    await runChecks(newFrame, { kind: 'rows', reader, view, start: 1, count: 2 }),
  ).toMatchObject({ reason: 'account' })
})

it('keeps the result and annotations when a step is unavailable, without exposing the signed URL', async () => {
  const { list, jobs, call, stream, session } = await fixture()
  await list()
  await jobs()
  stream.mockRejectedValueOnce(new Error('https://untrusted.invalid/?signature=private'))
  expect(await call(open)).toEqual({ kind: 'error', reason: 'unavailable' })
  stream.mockRejectedValueOnce(new GitHubFailure(403))
  expect(await call(open)).toEqual({ kind: 'error', reason: 'access' })
  expect(verifiedRun(session, reader, 428, 2)).toBeDefined()
  expect(await list()).toMatchObject({ state: 'failed' })
  stream.mockRejectedValueOnce(new GitHubFailure(429))
  expect(await call(open)).toEqual({ kind: 'error', reason: 'limited' })
})

it('stores only the storage preference and applies it to fresh downloads', async () => {
  const { list, jobs, call, directory } = await fixture()
  expect(await call({ kind: 'preference' })).toMatchObject({ memoryOnly: false })
  await call({ kind: 'preference', memoryOnly: true })
  await list()
  await jobs()
  expect(await call(open)).toMatchObject({ storage: 'memory' })
  expect(JSON.parse(await readFile(join(directory, 'log-storage.json'), 'utf8'))).toEqual({
    version: 1,
    memoryOnly: true,
  })
})

it('revokes both leases on denied retry and clears unconfirmed run identities without erasing the check', async () => {
  const { list, jobs, call, session, stream, read } = await fixture()
  await list()
  await jobs()
  const other = randomUUID()
  await call(open)
  await call({ kind: 'advance', reader, view })
  await call({ ...open, view: other })
  stream.mockRejectedValueOnce(new GitHubFailure(404))
  expect(await call({ kind: 'retry', reader, view, fromStart: false })).toEqual({
    kind: 'error',
    reason: 'access',
  })
  for (const id of [view, other])
    expect(await call({ kind: 'rows', reader, view: id, start: 1, count: 1 })).toMatchObject({
      kind: 'error',
    })
  expect(await list()).toMatchObject({ state: 'failed' })
  expect(await call(open)).toMatchObject({ bytes: 0, lines: 0 })
  read.mockRejectedValueOnce(new GitHubFailure(403))
  expect(await jobs()).toMatchObject({ reason: 'access' })
  expect(verifiedRun(session, reader, 428, 2)).toBeUndefined()
  expect(await call({ kind: 'advance', reader, view })).toMatchObject({ kind: 'error' })
  expect(await call(open)).toMatchObject({ kind: 'error' })
})

it('retains confirmed first-page evidence on transport failure but rejects evidence from a mixed head or account', async () => {
  const { list, graphql, pullRequest, contexts, envelope } = await fixture()
  contexts.pageInfo.hasNextPage = true
  graphql
    .mockResolvedValueOnce(envelope({ pullRequest }))
    .mockRejectedValueOnce(new GitHubFailure(502))
  expect(await list()).toMatchObject({
    partial: true,
    checks: [{ name: job.name }, { name: 'Preview' }],
  })
  graphql
    .mockResolvedValueOnce(envelope({ pullRequest }))
    .mockResolvedValueOnce(envelope({ pullRequest: { ...pullRequest, headRefOid: previous } }))
  expect(await list()).toEqual({
    kind: 'overview',
    sha: previous,
    state: 'unknown',
    partial: true,
    checks: [],
  })
  graphql.mockResolvedValueOnce(envelope({ pullRequest })).mockResolvedValueOnce({
    data: { viewer: { databaseId: 18 }, repository: { nameWithOwner: repo, pullRequest } },
  })
  expect(await list()).toEqual({ kind: 'error', reason: 'account' })
})

it('rejects symlinks, shortened blobs, missing lines and paths that resolve to a different entry', async () => {
  const { list, call, graphql, envelope, check, browser } = await fixture()
  await list()
  const path = check.annotations.nodes[0].path
  const object = {
    __typename: 'Blob',
    isBinary: false,
    isTruncated: false,
    text: 'line\n'.repeat(43),
  }
  const file = { path, mode: 0o100644, object }
  const source = {
    kind: 'source',
    reader,
    sha,
    check: check.id,
    index: 0,
    path,
    line: 42,
    browse: true,
  } as const
  for (const change of [
    { mode: 0o120000 },
    { path: 'different' },
    { object: { ...object, text: 'line\n'.repeat(42) } },
    { object: { ...object, isTruncated: true } },
    { object: { ...object, isBinary: null } },
    { object: { ...object, __typename: 'Tree' } },
  ]) {
    graphql.mockResolvedValueOnce(envelope({ object: { oid: sha, file: { ...file, ...change } } }))
    expect(await call(source)).toEqual({ kind: 'error', reason: 'source' })
  }
  expect(browser).not.toHaveBeenCalled()
})

it('keeps an annotation as text when its own file coordinates cannot confirm the target', async () => {
  const { list, call, graphql, check, browser } = await fixture()
  const note = check.annotations.nodes[0]
  const { blobUrl, path } = note
  const source = {
    kind: 'source',
    reader,
    sha,
    check: check.id,
    index: 0,
    path,
    line: 42,
  } as const
  for (const url of [
    undefined,
    blobUrl.replace(sha, previous),
    blobUrl.replace(sha, 'HEAD'),
    blobUrl.replace(repo, 'demo/other'),
    blobUrl.replace('github.com', 'example.com'),
    blobUrl.replace('/src/', '/other/'),
    blobUrl + '#L7',
    blobUrl + '?token=private',
  ]) {
    Object.assign(note, { blobUrl: url })
    const data = await list()
    expect(data).toMatchObject({
      state: 'failed',
      checks: [
        { annotations: [{ path, line: 42, source: false, message: note.message }] },
        { state: 'running' },
      ],
    })
    expect(JSON.stringify(data)).not.toContain('private')
    expect(await call(source)).toEqual({ kind: 'error', reason: 'source' })
    expect(await call({ ...source, browse: true })).toEqual({ kind: 'error', reason: 'source' })
  }
  expect(graphql.mock.calls.some(([query]) => query.includes('CheckSource'))).toBe(false)
  expect(browser).not.toHaveBeenCalled()
})

it('closes a pending step without retiring its account or starting a late download', async () => {
  const { list, jobs, read, call, stream, session } = await fixture()
  await list()
  await jobs()
  let entered!: () => void
  let finish!: (job: unknown) => void
  const pendingRead = new Promise<void>((resolve) => {
    entered = resolve
  })
  const waiting = new Promise<unknown>((resolve) => {
    finish = resolve
  })
  read.mockImplementationOnce(async () => {
    entered()
    return waiting
  })
  const pending = call(open)
  await pendingRead
  const closed = call({ kind: 'close', reader, view })
  finish(job)
  expect(await closed).toMatchObject({ kind: 'done' })
  expect(await pending).toMatchObject({ kind: 'error' })
  expect(stream).not.toHaveBeenCalled()
  expect(verifiedRun(session, reader, 428, 2)).toBeDefined()
  expect(await call(open)).toMatchObject({ kind: 'progress' })
})

it('exposes the canonical HTTPS provider address as text only for external checks', async () => {
  const { list, graphql, envelope, pullRequest, contexts, check, browser, stream } = await fixture()
  const status = contexts.nodes[1]
  const run = {
    ...check,
    id: 'outside',
    detailsUrl: 'https://Builder.Example:8443/logs/42',
    checkSuite: { ...check.checkSuite, workflowRun: null },
  }
  function withProvider(targetUrl: string) {
    const commit = {
      oid: sha,
      statusCheckRollup: {
        state: 'FAILURE',
        contexts: { ...contexts, nodes: [check, run, { ...status, targetUrl }] },
      },
    }
    graphql.mockResolvedValueOnce(
      envelope({ pullRequest: { ...pullRequest, commits: { nodes: [{ commit }] } } }),
    )
    return list()
  }
  const result = await withProvider('https://Preview.example/build?job=1#test')
  expect(graphql.mock.calls[0][0]).toContain('targetUrl')
  if (result.kind !== 'overview') throw new Error('Missing checks')
  expect(result.checks[0].run?.id).toBe(428)
  expect(result.checks[0].external).toBeUndefined()
  expect(result.checks[1].external?.address).toEqual({
    host: 'builder.example:8443',
    url: 'https://builder.example:8443/logs/42',
  })
  expect(result.checks[1].run).toBeUndefined()
  expect(result.checks[2].external?.address).toEqual({
    host: 'preview.example',
    url: 'https://preview.example/build?job=1#test',
  })
  for (const unsafe of [
    'http://example.com',
    'javascript:alert(1)',
    'file:///tmp',
    'https:///fake.example',
    'https://github.com@outside.example',
    'https://user:password@outside.example/',
    'https://outside.example\\@other.example',
    'https://a..example',
    'https://outside.example/\u202e',
    'https://example.com?sig=private',
    'https://example.com?apiKey=private',
    'https://example.com?auth=Bearer%20example',
    'https://example.com?jwt=example',
    'https://example.com?access_token%5B%5D=example',
    'https://example.com?accessToken=private',
    'https://example.com#access_token=private',
  ]) {
    const data = await withProvider(unsafe)
    if (data.kind !== 'overview') throw new Error('Missing checks')
    expect(data.checks[2].external).toBeDefined()
    expect(data.checks[2].external?.address).toBeUndefined()
  }
  expect(browser).not.toHaveBeenCalled()
  expect(stream).not.toHaveBeenCalled()
})

it.each(['repository', 'pullRequest'] as const)(
  'revokes open readers on a %s denial, even from the source view',
  async (level) => {
    const { call, list, jobs, graphql, session, check } = await fixture()
    const report = vi.fn()
    session.denied = report
    const other = randomUUID()
    await list()
    await jobs()
    await call(open)
    await call({ kind: 'advance', reader, view })
    await call({ kind: 'overview', ...target, reader: other })
    const rows = { kind: 'rows', reader, view, start: 1, count: 1 } as const
    const source = {
      kind: 'source',
      reader,
      sha,
      check: check.id,
      index: 0,
      path: check.annotations.nodes[0].path,
      line: 42,
    } as const
    const viewer = { databaseId: 15 }
    graphql.mockResolvedValueOnce({
      data: { viewer, repository: { nameWithOwner: repo, object: null } },
      errors: [{ type: 'NOT_FOUND', path: ['repository', 'object'] }],
    })
    expect(await call(source)).toMatchObject({ reason: 'source' })
    expect(await call(rows)).toMatchObject({ rows: [{ text: 'reading' }] })
    expect(report).not.toHaveBeenCalled()
    const repository = level === 'repository' ? null : { nameWithOwner: repo, pullRequest: null }
    graphql.mockResolvedValueOnce({
      data: { viewer, repository },
      errors: [
        {
          type: 'FORBIDDEN',
          path: repository ? ['repository', 'pullRequest'] : ['repository'],
        },
        ...(repository ? [] : [{ extensions: { code: 'RATE_LIMITED' } }]),
      ],
    })
    const denied = repository ? await list() : await call(source)
    expect(denied).toMatchObject({ kind: 'error', reason: 'account' })
    expect(report).toHaveBeenCalledWith(repository ? { repo, number: target.number } : { repo })
    expect(await call(rows)).toMatchObject({ kind: 'error' })
    expect(await call({ kind: 'history', reader: other })).toMatchObject({ kind: 'error' })
    expect(verifiedRun(session, reader, 428, 2)).toBeUndefined()
  },
)

it('withdraws a passing summary if another page confirms a different PR head', async () => {
  const { list, graphql, envelope, check } = await fixture()
  const page = (oid: string) =>
    envelope({
      pullRequest: {
        number: target.number,
        headRefOid: oid,
        commits: {
          nodes: [
            {
              commit: {
                oid,
                statusCheckRollup: {
                  state: 'SUCCESS',
                  contexts: {
                    nodes: [{ ...check, id: oid, conclusion: 'SUCCESS' }],
                    pageInfo: { hasNextPage: oid === sha, endCursor: 'second' },
                  },
                },
              },
            },
          ],
        },
      },
    })
  const moved = '7'.repeat(40)
  graphql.mockResolvedValueOnce(page(sha)).mockResolvedValueOnce(page(moved))
  expect(await list()).toEqual({
    kind: 'overview',
    sha: moved,
    checks: [],
    state: 'unknown',
    partial: true,
  })
  expect(graphql).toHaveBeenCalledTimes(2)
})

it('cannot show a passing summary after a later page reports a failure for the same head', async () => {
  const { list, graphql, envelope, check } = await fixture()
  function page(failed: boolean) {
    const rollup = {
      state: failed ? 'FAILURE' : 'SUCCESS',
      contexts: {
        nodes: [
          { ...check, id: failed ? 'second' : 'first', conclusion: failed ? 'FAILURE' : 'SUCCESS' },
        ],
        pageInfo: { hasNextPage: !failed, endCursor: 'second' },
      },
    }
    return envelope({
      pullRequest: {
        number: target.number,
        headRefOid: sha,
        commits: { nodes: [{ commit: { oid: sha, statusCheckRollup: rollup } }] },
      },
    })
  }
  graphql.mockResolvedValueOnce(page(false)).mockResolvedValueOnce(page(true))
  expect(await list()).toMatchObject({
    state: 'failed',
    partial: true,
    checks: [{ state: 'passed' }, { state: 'failed' }],
  })
})

it('withdraws the entire job after a job denial but keeps its other steps after a log expires', async () => {
  const { call, list, jobs, read, stream, session } = await fixture()
  await list()
  await jobs()
  await call(open)
  await call({ kind: 'advance', reader, view })
  const other = { ...open, step: 1, view: randomUUID() }
  const rows = { kind: 'rows', reader, view, start: 1, count: 1 } as const
  stream.mockRejectedValueOnce(new GitHubFailure(404))
  expect(await call(other)).toMatchObject({ kind: 'error' })
  expect(await call(rows)).toMatchObject({ rows: [{ text: 'reading' }] })
  read.mockRejectedValueOnce(new GitHubFailure(403))
  expect(await call(other)).toMatchObject({ kind: 'error', reason: 'access', revokedJob: 902 })
  expect(await call(rows)).toMatchObject({ kind: 'error' })
  expect(verifiedRun(session, reader, 428, 2)).toBeUndefined()
  expect(await list()).toMatchObject({ state: 'failed' })
})

it('does not authorize a run from a payload with an unscoped failure', async () => {
  const { envelope, graphql, pullRequest, list, jobs, read } = await fixture()
  graphql.mockResolvedValueOnce({
    ...envelope({ pullRequest }),
    errors: [{ message: 'Operation failed' }],
  })
  expect(await list()).toEqual({ kind: 'error', reason: 'unavailable' })
  expect(await jobs()).toMatchObject({ kind: 'error' })
  expect(read).not.toHaveBeenCalled()
})

it('hides existing steps when a new response cannot scope a permission failure', async () => {
  const { session, graphql, list, jobs, pullRequest, call, envelope } = await fixture()
  await list()
  await jobs()
  await call(open)
  await call({ kind: 'advance', reader, view })
  graphql.mockResolvedValueOnce({
    ...envelope({ pullRequest }),
    errors: [{ extensions: { code: 'FORBIDDEN' } }],
  })
  expect(await list()).toMatchObject({ reason: 'account' })
  expect(await call({ kind: 'rows', reader, view, start: 1, count: 1 })).toMatchObject({
    kind: 'error',
  })
  expect(verifiedRun(session, reader, 428, 2)).toBeUndefined()
})

it.each([428, 429])(
  'a denied job in run 428 cannot retire other tabs during a refresh of run %s',
  async (id) => {
    const { list, jobs, read, call, check, contexts } = await fixture()
    const otherRun = {
      ...check,
      id: 'other',
      detailsUrl: 'https://github.com/demo/transit/actions/runs/429/job/903',
      checkSuite: {
        ...check.checkSuite,
        workflowRun: {
          ...check.checkSuite.workflowRun,
          resourcePath: '/demo/transit/actions/runs/429',
        },
      },
    }
    contexts.nodes.push(otherRun)
    await list()
    await jobs()
    const original = read.getMockImplementation()!
    let finish!: (value: unknown) => void
    let signal!: () => void
    const entered = new Promise<void>((resolve) => {
      signal = resolve
    })
    const late = new Promise<unknown>((resolve) => {
      finish = resolve
    })
    read.mockImplementation(async (path) => {
      if (path.endsWith('/jobs/902')) throw new GitHubFailure(403)
      if (path.includes('/jobs?')) {
        signal()
        return late
      }
      return { ...((await original(path.replace('/429/', '/428/'))) as object), id }
    })
    const refreshed = call({ ...run, kind: 'attempt', run: id })
    await entered
    const refused = await call({ ...open, step: 1 })
    expect(refused).toMatchObject({ revokedJob: 902 })
    finish({
      total_count: 1,
      jobs: [
        {
          ...job,
          id: id === 429 ? 903 : 902,
          run_id: id,
          run_url: job.run_url.replace('/428', '/' + id),
        },
      ],
    })
    expect(await refreshed).toMatchObject(
      id === 429 ? { kind: 'attempt', jobs: [{ id: 903 }] } : { kind: 'done' },
    )
  },
)

it('rejects a changed viewer before processing any unrelated GraphQL errors', async () => {
  const { list, jobs, call, graphql, session, pullRequest } = await fixture()
  await list()
  await jobs()
  await call(open)
  graphql.mockResolvedValueOnce({
    data: { viewer: { databaseId: 99 }, repository: { nameWithOwner: repo, pullRequest } },
    errors: [{ message: 'Operation failed' }],
  })
  expect(await list()).toMatchObject({ reason: 'account' })
  expect(verifiedRun(session, reader, 428, 2)).toBeUndefined()
  expect(await call({ kind: 'rows', reader, view, start: 1, count: 1 })).toMatchObject({
    kind: 'error',
  })
})

it.each([15, 99, undefined])(
  'keeps only compatible viewer evidence during throttling (%s)',
  async (id) => {
    const { list, jobs, call, graphql, session, pullRequest } = await fixture()
    await list()
    await jobs()
    await call(open)
    await call({ kind: 'advance', reader, view })
    graphql.mockResolvedValueOnce({
      data: { viewer: id && { databaseId: id }, repository: { nameWithOwner: repo, pullRequest } },
      errors: [{ extensions: { code: 'RATE_LIMITED' } }],
    })
    expect(await list()).toMatchObject({ reason: id === 99 ? 'account' : 'limited' })
    expect(!!verifiedRun(session, reader, 428, 2)).toBe(id !== 99)
    expect(await call({ kind: 'rows', reader, view, start: 1, count: 1 })).toMatchObject({
      kind: id === 99 ? 'error' : 'rows',
    })
  },
)

it.each([403, 404])(
  'withdraws workspace access on an HTTP %i for the entire query',
  async (status) => {
    const { call, list, jobs, graphql, session } = await fixture()
    const report = vi.fn()
    session.denied = report
    await list()
    await jobs()
    await call(open)
    await call({ kind: 'advance', reader, view })
    graphql.mockRejectedValueOnce(new GitHubFailure(429))
    expect(await list()).toMatchObject({ reason: 'limited' })
    expect(report).not.toHaveBeenCalled()
    graphql.mockRejectedValueOnce(new GitHubFailure(status))
    expect(await list()).toMatchObject({ reason: 'account' })
    expect(report).toHaveBeenCalledWith({ repo })
    expect(await call({ kind: 'rows', reader, view, start: 1, count: 1 })).toMatchObject({
      reason: 'account',
    })
  },
)

it('rechecks access before sharing or redisplaying a step and discards every copy on expiry', async () => {
  const { call, list, jobs, stream, session } = await fixture()
  await list()
  await jobs()
  await call(open)
  await call({ kind: 'advance', reader, view })
  const other = randomUUID()
  expect(await call({ ...open, view: other })).toMatchObject({ kind: 'progress' })
  expect(session.verifyLog).toHaveBeenCalledTimes(1)
  const verify = { kind: 'verify', reader, view } as const
  expect(await call(verify)).toEqual({ kind: 'done' })
  expect(session.verifyLog).toHaveBeenCalledTimes(2)
  expect(session.verifyLog).toHaveBeenCalledWith(
    '/repos/demo/transit/actions/jobs/902/steps/3/logs',
  )
  vi.mocked(session.verifyLog).mockRejectedValueOnce(new GitHubFailure(404))
  expect(await call(verify)).toEqual({ kind: 'error', reason: 'access' })
  for (const id of [view, other]) {
    expect(
      await call({ kind: 'find', reader, view: id, start: 1, query: 'reading' }),
    ).toMatchObject({ kind: 'error' })
  }
  expect(stream).toHaveBeenCalledTimes(1)
  expect(verifiedRun(session, reader, 428, 2)).toBeDefined()
})

it('rejects a shared log when GitHub stops returning its job', async () => {
  const { call, list, jobs, read, session, stream } = await fixture()
  await list()
  await jobs()
  await call(open)
  read.mockRejectedValueOnce(new GitHubFailure(403))
  expect(await call({ ...open, view: randomUUID() })).toMatchObject({
    reason: 'access',
    revokedJob: 902,
  })
  expect(await call({ kind: 'rows', reader, view, start: 1, count: 1 })).toMatchObject({
    kind: 'error',
  })
  expect(session.verifyLog).not.toHaveBeenCalled()
  expect(stream).toHaveBeenCalledTimes(1)
})

it.each(['verify', 'retry'] as const)(
  'blocks every read after an inconclusive %s until access is restored',
  async (kind) => {
    const { call, list, jobs, session, stream } = await fixture()
    await list()
    await jobs()
    await call(open)
    await call({ kind: 'advance', reader, view })
    const verify = { kind: 'verify', reader, view } as const
    const rows = { kind: 'rows', reader, view, start: 1, count: 1 } as const
    const probe = kind === 'verify' ? vi.mocked(session.verifyLog) : stream
    probe.mockRejectedValueOnce(new GitHubFailure(429))
    const result = await call(kind === 'verify' ? verify : { kind, reader, view, fromStart: false })
    expect(result).toEqual({ kind: 'error', reason: 'limited' })
    expect(await call(rows)).toMatchObject({ kind: 'error' })
    expect(await call({ kind: 'cancel', reader, view })).toMatchObject({ kind: 'error' })
    expect(await call(verify)).toEqual({ kind: 'done' })
    expect(await call(rows)).toMatchObject({ rows: [{ text: 'reading' }] })
    expect(stream).toHaveBeenCalledTimes(kind === 'verify' ? 1 : 2)
  },
)

it.each([true, false])(
  'handles overlapping access checks when the older request succeeds: %s',
  async (allowed) => {
    const { call, list, jobs, session } = await fixture()
    await list()
    await jobs()
    await call(open)
    await call({ kind: 'advance', reader, view })
    let finish!: () => void
    const late = new Promise<void>((resolve) => {
      finish = resolve
    })
    vi.mocked(session.verifyLog).mockImplementationOnce(async () => {
      await late
      if (!allowed) throw new GitHubFailure(404)
    })
    const verify = { kind: 'verify', reader, view } as const
    const first = call(verify)
    await vi.waitFor(() => expect(session.verifyLog).toHaveBeenCalledTimes(1))
    expect(await call(verify)).toEqual({ kind: 'done' })
    finish()
    expect(await first).toEqual({ kind: 'error', reason: allowed ? 'unavailable' : 'access' })
    const rows = await call({ kind: 'rows', reader, view, start: 1, count: 1 })
    expect(rows.kind).toBe(allowed ? 'rows' : 'error')
  },
)
