import { randomUUID } from 'node:crypto'
import { expect, it, vi } from 'vitest'
import {
  actionsInput,
  type ActionRequest,
  type ActionStart,
  type MergeMethod,
} from '../../shared/actions'
import { runChecks, verifiedRun } from '../checks'
import { githubSession, GitHubFailure, type GitHubSession } from '../github-session'
import { revokeActions, runActions } from './index'

const repo = 'demo/transit'
const fork = 'mika/transit'
const head = 'b'.repeat(40)
const base = 'a'.repeat(40)
const merged = 'c'.repeat(40)
const target = { repo, number: 86, id: 'PR_86', head }
const merge = { kind: 'merge', ...target } as const
const cleanup = { kind: 'cleanup', ...target } as const

function fixture(attempt = 2) {
  const owner = new AbortController()
  const reader = randomUUID()
  const rerun = { kind: 'rerun', reader, run: 428, attempt } as const
  const ref = 'fix/travel'
  const job = {
    id: 902,
    run_id: 428,
    run_attempt: attempt,
    head_sha: head,
    run_url: 'https://api.github.com/repos/' + repo + '/actions/runs/428',
    name: 'Tests',
    status: 'completed',
    conclusion: 'failure',
    labels: [],
    steps: [{ number: 1, name: 'Test', status: 'completed', conclusion: 'failure' }],
  }
  const jobs = [job]
  const workflow = {
    id: 428,
    run_number: 94,
    run_attempt: attempt,
    status: 'completed',
    conclusion: 'failure',
    head_sha: head,
    repository: { node_id: 'R_BASE', full_name: repo },
    head_repository: { node_id: 'R_HEAD', full_name: fork },
    head_branch: ref,
    workflow_id: 82,
    event: 'pull_request',
    created_at: new Date(Date.now() - 10000).toISOString(),
    pull_requests: [{ number: 86, head: { sha: head }, base: { ref: 'main' } }],
  }
  const check = {
    __typename: 'CheckRun',
    id: 'CR_1',
    name: job.name,
    repository: { nameWithOwner: repo },
    status: 'COMPLETED',
    conclusion: 'FAILURE',
    checkSuite: {
      app: { name: 'GitHub Actions' },
      commit: { oid: head },
      workflowRun: {
        resourcePath: '/demo/transit/actions/runs/428',
        runNumber: 94,
        runAttempt: attempt,
        workflow: { name: 'CI' },
      },
    },
    detailsUrl: 'https://github.com/demo/transit/actions/runs/428/job/902',
    annotations: { pageInfo: { hasNextPage: false }, nodes: [] },
  }
  const viewer = { databaseId: 15, login: 'mika' }
  const policy = {
    viewerPermission: 'WRITE',
    isArchived: false,
    isDisabled: false,
    isLocked: false,
  }
  const source = {
    id: 'R_HEAD',
    nameWithOwner: fork,
    deleteBranchOnMerge: false,
    ...policy,
    defaultBranchRef: { name: 'main' },
    pullRequests: { totalCount: 0 },
  }
  const branch = {
    name: ref,
    prefix: 'refs/heads/',
    target: { oid: head },
    repository: { id: source.id },
    branchProtectionRule: null as object | null,
    refUpdateRule: null as object | null,
    associatedPullRequests: { totalCount: 0 },
  }
  const pr = {
    id: target.id,
    number: 86,
    state: 'OPEN',
    merged: false,
    mergedAt: null as string | null,
    mergeCommit: null as { oid: string } | null,
    isDraft: false,
    headRefOid: head,
    headRefName: ref,
    headRepository: source,
    headRef: branch,
    baseRefOid: base,
    baseRefName: 'main',
    baseRepository: { id: 'R_BASE' },
    baseRef: {
      name: 'main',
      prefix: 'refs/heads/',
      target: { oid: base },
      repository: { id: 'R_BASE' },
      branchProtectionRule: null as { requiresLinearHistory: boolean } | null,
      associatedPullRequests: { totalCount: 0 },
    },
    isInMergeQueue: false,
    isMergeQueueEnabled: false,
    mergeQueueEntry: null as object | null,
    autoMergeRequest: null as object | null,
    stack: null as object | null,
    stackEntry: null as object | null,
    mergeable: 'MERGEABLE',
    canBeRebased: true,
    mergeStateStatus: 'CLEAN',
    reviewRequests: { totalCount: 0 },
    reviewDecision: 'APPROVED' as string | null,
    viewerCanDeleteHeadRef: true,
    commits: { nodes: [{ commit: { oid: head, statusCheckRollup: { state: 'SUCCESS' } } }] },
    timelineItems: {
      nodes: [
        {
          __typename: 'MergedEvent',
          createdAt: '2026-06-25T08:00:00Z',
          commit: { oid: merged },
          mergeRefName: 'main',
        },
      ],
    },
  }
  const repository = {
    ...policy,
    id: 'R_BASE',
    nameWithOwner: repo,
    mergeCommitAllowed: true,
    squashMergeAllowed: true,
    rebaseMergeAllowed: false,
    deleteBranchOnMerge: false,
    pullRequest: pr,
  }
  const rules: unknown[] = []
  const info = { name: ref, protected: false, commit: { sha: head } }
  const graphql = vi.fn<GitHubSession['graphql']>(async (query) => {
    if (query.includes('PullChecks')) {
      const commit = {
        oid: check.checkSuite.commit.oid,
        statusCheckRollup: {
          state: 'FAILURE',
          contexts: { nodes: [check], pageInfo: { hasNextPage: false } },
        },
      }
      return structuredClone({
        data: {
          viewer,
          repository: {
            nameWithOwner: repo,
            pullRequest: { number: 86, headRefOid: commit.oid, commits: { nodes: [{ commit }] } },
          },
        },
      })
    }
    if (query.includes('ActionSource'))
      return structuredClone({ data: { viewer, repository: { ...source, ref: branch } } })
    return structuredClone({ data: { viewer, repository } })
  })
  const read = vi.fn<GitHubSession['read']>(async (path) => {
    if (
      path === '/repos/demo/transit/actions/runs/428' ||
      path === '/repos/demo/transit/actions/runs/428/attempts/' + attempt
    )
      return structuredClone(workflow)
    if (
      path ===
      '/repos/demo/transit/actions/runs/428/attempts/' + attempt + '/jobs?per_page=100&page=1'
    )
      return { total_count: jobs.length, jobs: structuredClone(jobs) }
    if (path === '/repos/mika/transit/branches/fix%2Ftravel') return structuredClone(info)
    if (path === '/repos/mika/transit/rules/branches/fix%2Ftravel') return structuredClone(rules)
    const url = new URL(path, 'https://api.github.com')
    if (url.pathname === '/repos/demo/transit/rules/branches/main') {
      const page = Number(url.searchParams.get('page') ?? 1)
      return structuredClone(rules.slice((page - 1) * 30, page * 30))
    }
    throw Error('Unexpected read')
  })
  const write = vi.fn<GitHubSession['write']>(async () => {
    throw Error('Unexpected write')
  })
  const headers = new Headers({ 'x-oauth-scopes': 'read:user, repo' })
  const session: GitHubSession = {
    account: {
      id: 15,
      host: 'github.com',
      login: 'mika',
      version: randomUUID(),
      state: 'connected',
      method: 'cli',
      notifications: 'unknown',
    },
    signal: new AbortController().signal,
    lifetime: owner.signal,
    current: () => !owner.signal.aborted,
    read,
    readPage: async (path) => ({ data: await read(path), headers }),
    graphql,
    write,
    denied: vi.fn(),
    directory: '/fictional',
    verifyLog: vi.fn(),
    stream: async () => {
      throw Error('Unexpected stream')
    },
  }
  function call(request: ActionRequest) {
    const input = actionsInput.parse({ version: session.account.version, started: 1, request })
    return runActions(session, input.request)
  }
  function markMerged() {
    pr.state = 'MERGED'
    pr.merged = true
    pr.mergeCommit = { oid: merged }
    pr.mergedAt = pr.timelineItems.nodes[0].createdAt
  }
  async function openRun() {
    expect(await runChecks(session, { kind: 'overview', reader, repo, number: 86 })).toMatchObject({
      kind: 'overview',
    })
    expect(await runChecks(session, { kind: 'attempt', reader, run: 428, attempt })).toMatchObject({
      kind: 'attempt',
      partial: false,
    })
  }
  async function prepare(request: ActionStart) {
    const result = await call(request)
    if (result.kind !== 'preview') throw Error(JSON.stringify(result))
    const confirm = (method?: MergeMethod) =>
      call({ kind: 'confirm', confirmed: true, ticket: result.ticket, ...(method && { method }) })
    return { ...result, confirm }
  }
  return {
    owner,
    reader,
    rerun,
    check,
    jobs,
    workflow,
    job,
    viewer,
    repository,
    pr,
    source,
    info,
    branch,
    rules,
    headers,
    session,
    read,
    graphql,
    write,
    call,
    markMerged,
    prepare,
    openRun,
  }
}

it('binds the action to a ticket and refuses arbitrary targets, refs or operations', () => {
  const valid = (request: unknown) =>
    actionsInput.safeParse({ version: randomUUID(), started: 1, request }).success
  expect(valid(merge)).toBe(true)
  for (const invalid of [
    { ...cleanup, repo: 'demo/..' },
    { ...cleanup, branch: 'other' },
    { ...merge, head: 'latest' },
    { ...merge, query: 'mutation' },
    { kind: 'confirm', ticket: randomUUID() },
    { kind: 'confirm', ticket: randomUUID(), confirmed: true, ref: 'refs/heads/main' },
    { kind: 'rerun', run: 123, attempt: 1, repo },
  ])
    expect(valid(invalid)).toBe(false)
})

it.each([
  [true, false, 'WRITE', false],
  [false, true, 'READ', false],
  [false, true, 'WRITE', true],
  [false, true, 'ADMIN', true],
] as const)(
  'uses the source setting and source permission for fork cleanup (%s, %s, %s)',
  async (baseSetting, forkSetting, permission, expected) => {
    const { source, repository, prepare } = fixture()
    repository.deleteBranchOnMerge = baseSetting
    source.deleteBranchOnMerge = forkSetting
    source.viewerPermission = permission
    expect((await prepare(merge)).plan).toMatchObject({ automaticDeletion: expected })
  },
)

it('allows a same-repository push run and checks cleanup in that same repository', async () => {
  const { source, branch, repository, workflow, prepare, openRun, rerun } = fixture()
  source.id = branch.repository.id = repository.id
  source.nameWithOwner = repository.nameWithOwner
  repository.deleteBranchOnMerge = source.deleteBranchOnMerge = true
  workflow.head_repository = { ...workflow.repository }
  workflow.event = 'push'
  workflow.pull_requests = []
  await openRun()
  expect((await prepare(rerun)).plan.kind).toBe('rerun')
  expect((await prepare(merge)).plan).toMatchObject({ automaticDeletion: true })
})

it('previews allowed methods, discloses automatic deletion and sends only a SHA-conditional merge', async () => {
  const { source, write, prepare } = fixture()
  source.deleteBranchOnMerge = true
  const { ticket, confirm, plan } = await prepare(merge)
  expect(plan).toMatchObject({
    kind: 'merge',
    repo,
    source: fork,
    branch: 'fix/travel',
    baseName: 'main',
    head,
    methods: ['MERGE', 'SQUASH'],
    automaticDeletion: true,
  })
  expect(write).not.toHaveBeenCalled()
  write.mockResolvedValueOnce({
    data: {
      result: {
        clientMutationId: ticket,
        pullRequest: {
          id: target.id,
          state: 'MERGED',
          merged: true,
          headRefOid: head,
          baseRefName: 'main',
          mergeCommit: { oid: merged },
        },
      },
    },
  })
  expect(await confirm('SQUASH')).toEqual({ kind: 'sent', action: 'merge' })
  expect(write).toHaveBeenCalledExactlyOnceWith(
    'POST',
    '/graphql',
    {
      query: expect.stringContaining('mergePullRequest('),
      variables: {
        input: {
          pullRequestId: target.id,
          expectedHeadOid: head,
          mergeMethod: 'SQUASH',
          clientMutationId: ticket,
        },
      },
    },
    expect.any(Function),
  )
  expect(await confirm('MERGE')).toMatchObject({ kind: 'error' })
  expect(write).toHaveBeenCalledTimes(1)
})

it('deletes just the remote fork head after a separate conditional confirmation', async () => {
  const { markMerged, prepare, write } = fixture()
  markMerged()
  const { plan, ticket, confirm } = await prepare(cleanup)
  expect(plan).toMatchObject({
    kind: 'cleanup',
    repo,
    source: fork,
    branch: 'fix/travel',
    head,
    mergeCommit: merged,
  })
  expect(write).not.toHaveBeenCalled()
  write.mockResolvedValueOnce({ data: { result: { clientMutationId: ticket } } })
  expect(await confirm()).toEqual({ kind: 'sent', action: 'cleanup' })
  expect(write).toHaveBeenCalledExactlyOnceWith(
    'POST',
    '/graphql',
    {
      query: expect.stringContaining('updateRefs('),
      variables: {
        input: {
          repositoryId: 'R_HEAD',
          clientMutationId: ticket,
          refUpdates: [
            { name: 'refs/heads/fix/travel', beforeOid: head, afterOid: '0'.repeat(40) },
          ],
        },
      },
    },
    expect.any(Function),
  )
})

it('reruns only failed jobs for the latest verified attempt after explicit confirmation', async () => {
  const { rerun, call, prepare, openRun, write } = fixture()
  expect(await call(rerun)).toMatchObject({ kind: 'error' })
  await openRun()
  const { plan, confirm } = await prepare(rerun)
  expect(plan).toMatchObject({
    kind: 'rerun',
    repo,
    head,
    run: { id: 428, attempt: 2 },
    failed: ['Tests'],
  })
  expect(write).not.toHaveBeenCalled()
  write.mockResolvedValueOnce(null)
  expect(await confirm()).toEqual({ kind: 'sent', action: 'rerun' })
  expect(write).toHaveBeenCalledExactlyOnceWith(
    'POST',
    '/repos/demo/transit/actions/runs/428/rerun-failed-jobs',
    undefined,
    expect.any(Function),
  )
})

it.each([
  'identity',
  'repo-id',
  'pr-id',
  'base',
  'head',
  'source',
  'state',
  'checks',
  'review',
  'requested',
  'head-commit',
  'permission',
  'archived',
  'draft',
  'behind',
  'conflict',
  'queue',
  'queue-enabled',
  'queue-entry',
  'stack',
  'stack-entry',
  'dependency',
  'auto-merge',
  'auto-delete',
  'source-role',
  'method',
  'method-rule',
  'merge-queue-rule',
] as const)('never merges after a change to %s', async (field) => {
  const { prepare, viewer, repository, pr, source, rules, write } = fixture()
  const { confirm } = await prepare(merge)
  switch (field) {
    case 'identity':
      viewer.databaseId++
      break
    case 'repo-id':
      repository.id = 'other'
      break
    case 'pr-id':
      pr.id = 'other'
      break
    case 'base':
      pr.baseRefOid = pr.baseRef.target.oid = merged
      break
    case 'head':
      pr.headRefOid = pr.headRef.target.oid = pr.commits.nodes[0].commit.oid = merged
      break
    case 'source':
      source.nameWithOwner = 'elsewhere/transit'
      break
    case 'state':
      pr.state = 'CLOSED'
      break
    case 'checks':
      pr.commits.nodes[0].commit.statusCheckRollup.state = 'FAILURE'
      break
    case 'requested':
      pr.reviewRequests.totalCount++
      break
    case 'review':
      pr.reviewDecision = 'REVIEW_REQUIRED'
      break
    case 'head-commit':
      pr.commits.nodes[0].commit.oid = merged
      break
    case 'permission':
      repository.viewerPermission = 'READ'
      break
    case 'archived':
      repository.isArchived = true
      break
    case 'draft':
      pr.isDraft = true
      break
    case 'behind':
      pr.mergeStateStatus = 'BEHIND'
      break
    case 'conflict':
      pr.mergeable = 'CONFLICTING'
      break
    case 'queue':
      pr.isInMergeQueue = true
      break
    case 'queue-enabled':
      pr.isMergeQueueEnabled = true
      break
    case 'queue-entry':
      pr.mergeQueueEntry = {}
      break
    case 'stack':
      pr.stack = {}
      break
    case 'stack-entry':
      pr.stackEntry = {}
      break
    case 'dependency':
      pr.baseRef.associatedPullRequests.totalCount++
      break
    case 'auto-merge':
      pr.autoMergeRequest = {}
      break
    case 'source-role':
      source.viewerPermission = 'READ'
      break
    case 'auto-delete':
      source.deleteBranchOnMerge = true
      break
    case 'method':
      repository.mergeCommitAllowed = false
      break
    case 'method-rule':
      rules.push({ type: 'required_linear_history' })
      break
    case 'merge-queue-rule':
      rules.push({ type: 'merge_queue' })
      break
  }
  expect(await confirm('MERGE')).toMatchObject({ kind: 'error' })
  expect(write).not.toHaveBeenCalled()
})

it('offers only the intersection of supported repository, protection and active ruleset methods', async () => {
  const { repository, pr, rules, prepare, write } = fixture()
  repository.rebaseMergeAllowed = true
  pr.baseRef.branchProtectionRule = { requiresLinearHistory: true }
  rules.push({ type: 'pull_request', parameters: { allowed_merge_methods: ['merge', 'rebase'] } })
  const { plan, confirm } = await prepare(merge)
  expect(plan).toMatchObject({ methods: ['REBASE'] })
  expect(await confirm('SQUASH')).toEqual({ kind: 'error', reason: 'stale' })
  expect(await confirm('REBASE')).toEqual({ kind: 'error', reason: 'stale' })
  expect(write).not.toHaveBeenCalled()
})

it('offers rebase only while the PR itself can be rebased', async () => {
  const { repository, pr, graphql, prepare, write } = fixture()
  repository.rebaseMergeAllowed = true
  pr.canBeRebased = false
  expect((await prepare(merge)).plan).toMatchObject({ methods: ['MERGE', 'SQUASH'] })
  expect(graphql.mock.calls[0][0]).toContain('canBeRebased')
  pr.canBeRebased = true
  const { plan, confirm } = await prepare(merge)
  expect(plan).toMatchObject({ methods: ['MERGE', 'SQUASH', 'REBASE'] })
  pr.canBeRebased = false
  expect(await confirm('REBASE')).toEqual({ kind: 'error', reason: 'stale' })
  expect(write).not.toHaveBeenCalled()
})

it('applies later rule pages and rechecks them before merging', async () => {
  const { rules, prepare, write } = fixture()
  const unrestricted = { type: 'deletion' }
  rules.push(...Array(30).fill(unrestricted), {
    type: 'pull_request',
    parameters: { allowed_merge_methods: ['squash'] },
  })
  expect((await prepare(merge)).plan).toMatchObject({ methods: ['SQUASH'] })
  rules[30] = unrestricted
  const { plan, confirm } = await prepare(merge)
  expect(plan).toMatchObject({ methods: ['MERGE', 'SQUASH'] })
  rules[30] = { type: 'required_linear_history' }
  expect(await confirm('MERGE')).toEqual({ kind: 'error', reason: 'stale' })
  expect(write).not.toHaveBeenCalled()
})

it('stops on endless rule pages without following an external URL', async () => {
  const { read, headers, call, write } = fixture()
  headers.set('link', '<https://example.org/outside>; rel="next"')
  expect(await call(merge)).toMatchObject({ kind: 'error' })
  expect(read.mock.calls.length).toBeLessThanOrEqual(10)
  for (const [path] of read.mock.calls)
    expect(path).toMatch(/^\/repos\/demo\/transit\/rules\/branches\/main(\?|$)/)
  expect(write).not.toHaveBeenCalled()
})

it.each([
  'not-merged',
  'merge-commit',
  'timeline',
  'source-id',
  'head-oid',
  'source-oid',
  'ref-prefix',
  'default',
  'protection',
  'update-rule',
  'active-rule',
  'shared-head',
  'shared-base',
  'permission',
  'viewer',
  'head-name',
  'default-evidence',
  'source-gone',
  'branch-protected',
  'invalid-ref',
  'partial',
] as const)('preserves the remote branch when the cleanup check fails for %s', async (field) => {
  const { markMerged, prepare, pr, source, info, branch, rules, write, graphql, read } = fixture()
  markMerged()
  const { confirm } = await prepare(cleanup)
  switch (field) {
    case 'not-merged':
      pr.merged = false
      break
    case 'merge-commit':
      pr.mergeCommit = { oid: head }
      break
    case 'timeline':
      pr.timelineItems.nodes[0].__typename = 'HeadRefRestoredEvent'
      break
    case 'source-id':
      source.id = 'elsewhere'
      break
    case 'head-oid':
      branch.target.oid = merged
      break
    case 'source-oid':
      info.commit.sha = merged
      break
    case 'ref-prefix':
      branch.prefix = 'refs/tags/'
      break
    case 'default':
      source.defaultBranchRef.name = branch.name
      break
    case 'protection':
      branch.branchProtectionRule = {}
      break
    case 'update-rule':
      branch.refUpdateRule = {}
      break
    case 'active-rule':
      rules.push({ type: 'deletion' })
      break
    case 'shared-head':
      branch.associatedPullRequests.totalCount = 1
      break
    case 'shared-base':
      source.pullRequests.totalCount = 1
      break
    case 'permission':
      source.viewerPermission = 'READ'
      break
    case 'viewer':
      pr.viewerCanDeleteHeadRef = false
      break
    case 'head-name':
      info.name = 'main'
      break
    case 'default-evidence':
      source.defaultBranchRef.name = ''
      break
    case 'source-gone':
      read.mockRejectedValueOnce(new GitHubFailure(404))
      break
    case 'branch-protected':
      info.protected = true
      break
    case 'invalid-ref':
      pr.headRefName = branch.name = info.name = '../untrusted'
      break
    case 'partial':
      graphql.mockResolvedValueOnce({ errors: [{ type: 'INTERNAL' }] })
      break
  }
  expect(await confirm()).toMatchObject({ kind: 'error' })
  expect(write).not.toHaveBeenCalled()
})

it.each([
  ['cli', 'notifications'],
  ['classic', 'public_repo, repo:status'],
  ['fine-grained', ''],
  ['cli', undefined],
] as const)(
  'keeps checks readable without a verified rerun scope (%s, %s)',
  async (method, scopes) => {
    const { session, headers, openRun, call, rerun, write } = fixture()
    session.account.method = method
    if (scopes === undefined) headers.delete('x-oauth-scopes')
    else headers.set('x-oauth-scopes', scopes)
    headers.set('x-accepted-github-permissions', 'actions=write')
    await openRun()
    expect(await call(rerun)).toEqual({ kind: 'error', reason: 'denied' })
    expect(session.denied).not.toHaveBeenCalled()
    expect(write).not.toHaveBeenCalled()
  },
)

it.each([
  ['attempt', 403],
  ['jobs', 404],
  ['latest', 403],
  ['attempt', 429],
] as const)('handles a %s read returning %i during a rerun preview', async (resource, status) => {
  const { session, reader, openRun, read, call, rerun, write } = fixture()
  await openRun()
  const original = read.getMockImplementation()!
  if (resource !== 'attempt') read.mockImplementationOnce(original)
  if (resource === 'latest') read.mockImplementationOnce(original)
  read.mockRejectedValueOnce(new GitHubFailure(status))
  expect(await call(rerun)).toEqual({
    kind: 'error',
    reason: status === 429 ? 'limited' : 'attemptDenied',
  })
  expect(!!verifiedRun(session, reader, 428, 2)).toBe(status === 429)
  expect(session.denied).not.toHaveBeenCalled()
  expect(write).not.toHaveBeenCalled()
})

it('keeps the attempt in a reader opened after a rejected rerun preview started', async () => {
  const { session, reader, openRun, read, call, rerun, write } = fixture()
  session.readOrder = 1
  await openRun()
  const pending = Promise.withResolvers<never>()
  const started = Promise.withResolvers<void>()
  read.mockImplementationOnce(() => {
    started.resolve()
    return pending.promise
  })
  session.readOrder = 2
  const preview = call(rerun)
  await started.promise
  const next = { ...session, readOrder: 3 }
  const reopened = randomUUID()
  await runChecks(next, { kind: 'release', reader })
  await runChecks(next, { kind: 'overview', reader: reopened, repo, number: 86 })
  const loaded = await runChecks(next, { kind: 'attempt', reader: reopened, run: 428, attempt: 2 })
  expect(loaded.kind).toBe('attempt')
  pending.reject(new GitHubFailure(403))
  expect(await preview).toEqual({ kind: 'error', reason: 'attemptDenied' })
  session.readOrder = 4
  expect(await call({ ...rerun, reader: reopened })).toMatchObject({ kind: 'preview' })
  expect(write).not.toHaveBeenCalled()
})

it('stops if the credential loses its repo scope after the preview', async () => {
  const { session, headers, openRun, prepare, rerun, write } = fixture()
  session.account.method = 'classic'
  await openRun()
  const { confirm } = await prepare(rerun)
  headers.set('x-oauth-scopes', 'notifications')
  expect(await confirm()).toEqual({ kind: 'error', reason: 'denied' })
  expect(write).not.toHaveBeenCalled()
})

it.each([50, 51])(
  'allows at most 50 reruns after the initial run (attempt %i)',
  async (attempt) => {
    const { openRun, call, rerun, write } = fixture(attempt)
    await openRun()
    const result = await call(rerun)
    if (attempt === 50) expect(result.kind).toBe('preview')
    else expect(result).toEqual({ kind: 'error', reason: 'blocked' })
    expect(write).not.toHaveBeenCalled()
  },
)

it.each(['no-pr', 'other-base', 'two-prs', 'fork-push'] as const)(
  'rejects ambiguous linkage at preview (%s)',
  async (field) => {
    const { workflow, openRun, call, rerun, write } = fixture()
    if (field === 'no-pr' || field === 'fork-push') workflow.pull_requests = []
    if (field === 'fork-push') workflow.event = 'push'
    if (field === 'other-base') workflow.pull_requests[0].base.ref = 'release'
    if (field === 'two-prs')
      workflow.pull_requests.push({ ...workflow.pull_requests[0], number: 87 })
    await openRun()
    expect(await call(rerun)).toMatchObject({ kind: 'error', reason: 'stale' })
    expect(write).not.toHaveBeenCalled()
  },
)

it.each([
  'new-attempt',
  'job-change',
  'partial-jobs',
  'head',
  'current-head',
  'repo',
  'permission',
  'success',
  'running',
  'reader-closed',
  'stale',
  'different-event',
  'different-pr',
  'retarget',
] as const)('does not rerun on %s', async (field) => {
  const {
    job,
    workflow,
    pr,
    repository,
    rerun,
    reader,
    session,
    prepare,
    read,
    write,
    openRun,
    source,
    branch,
  } = fixture()
  if (field === 'retarget') {
    source.id = branch.repository.id = repository.id
    source.nameWithOwner = repository.nameWithOwner
    workflow.head_repository = { ...workflow.repository }
    workflow.event = 'push'
    workflow.pull_requests = []
  }
  await openRun()
  const { confirm } = await prepare(rerun)
  switch (field) {
    case 'new-attempt':
      workflow.run_attempt = 3
      break
    case 'job-change':
      job.id++
      break
    case 'partial-jobs':
      read.mockResolvedValueOnce(workflow).mockResolvedValueOnce({ total_count: 2, jobs: [job] })
      break
    case 'head':
      workflow.head_sha = merged
      break
    case 'current-head':
      pr.headRefOid = pr.headRef.target.oid = pr.commits.nodes[0].commit.oid = merged
      break
    case 'repo':
      workflow.repository.full_name = fork
      break
    case 'permission':
      repository.viewerPermission = 'READ'
      break
    case 'success':
      workflow.conclusion = 'success'
      break
    case 'running':
      workflow.status = 'in_progress'
      break
    case 'reader-closed':
      await runChecks(session, { kind: 'release', reader })
      break
    case 'stale':
      workflow.created_at = '2020-01-01T01:00:00Z'
      break
    case 'different-event':
      workflow.event = 'pull_request_target'
      break
    case 'retarget':
      pr.baseRefName = 'release'
      break
    case 'different-pr':
      workflow.pull_requests[0].number++
      break
  }
  expect(await confirm()).toMatchObject({ kind: 'error' })
  expect(write).not.toHaveBeenCalled()
})

it.each([
  'newer',
  'head',
  'check-passed',
  'lost-job',
  'changed-job',
  'running',
  'unknown',
  'passed',
  'cancelled',
  'unchanged',
] as const)(
  'binds dispatch to the latest observed head, attempt and job list (%s)',
  async (field) => {
    const { session, reader, check, job, jobs, read, openRun, prepare, rerun, workflow } = fixture()
    const states = {
      running: { status: 'in_progress', conclusion: null },
      unknown: { status: null, conclusion: null },
      passed: { status: 'completed', conclusion: 'success' },
      cancelled: { status: 'completed', conclusion: 'cancelled' },
    }
    jobs.push({ ...job, id: 903, name: 'Smoke' })
    await openRun()
    const { confirm } = await prepare(rerun)
    const dispatch = vi.fn()
    let observation: unknown
    session.write = githubSession({
      ...session,
      blocked: () => false,
      limit: async () => {},
      retireRejected: async () => {},
      exchange: async (request) => {
        if (field === 'lost-job') {
          read.mockRejectedValueOnce(new GitHubFailure(404))
          observation = await runChecks(session, {
            kind: 'open',
            reader,
            view: randomUUID(),
            run: 428,
            attempt: 2,
            job: 902,
            step: 1,
          })
        } else if (field === 'newer' || field === 'head' || field === 'check-passed') {
          if (field === 'newer') check.checkSuite.workflowRun.runAttempt++
          else if (field === 'check-passed') check.conclusion = 'SUCCESS'
          else check.checkSuite.commit.oid = merged
          observation = await runChecks(session, { kind: 'overview', reader, repo, number: 86 })
        } else {
          if (field === 'changed-job') jobs[1].name = 'Changed'
          else if (field !== 'unchanged')
            read.mockResolvedValueOnce({ ...workflow, ...states[field] })
          observation = await runChecks(session, { kind: 'attempt', reader, run: 428, attempt: 2 })
        }
        request.dispatch()
        dispatch()
        return new Response(null, { status: 201 })
      },
    }).write
    const result = await confirm()
    if (field === 'lost-job') expect(observation).toMatchObject({ revokedJob: 902 })
    else if (field === 'newer' || field === 'head' || field === 'check-passed')
      expect(observation).toMatchObject({ kind: 'overview' })
    else
      expect(observation).toMatchObject({
        kind: 'attempt',
        partial: false,
        state: field in states ? field : 'failed',
      })
    expect(result.kind).toBe(field === 'unchanged' ? 'sent' : 'error')
    expect(dispatch).toHaveBeenCalledTimes(field === 'unchanged' ? 1 : 0)
  },
)

it.each(['scope', 'source', 'credential', 'reader'] as const)(
  'rechecks %s at the transport dispatch after asynchronous credential lookup',
  async (field) => {
    const { session, reader, rerun, openRun, prepare, markMerged, owner } = fixture()
    if (field === 'reader') await openRun()
    if (field === 'source') markMerged()
    const { confirm } = await prepare(
      field === 'reader' ? rerun : field === 'source' ? cleanup : merge,
    )
    const dispatch = vi.fn()
    const perform = vi.fn()
    const transport = githubSession({
      ...session,
      blocked: () => false,
      limit: async () => {},
      retireRejected: async () => {},
      exchange: async (request) => {
        perform()
        await Promise.resolve()
        switch (field) {
          case 'scope':
            revokeActions(session.lifetime, { repo, number: 86 })
            break
          case 'source':
            revokeActions(session.lifetime, { repo: fork })
            break
          case 'credential':
            owner.abort()
            break
          case 'reader':
            await runChecks(session, { kind: 'release', reader })
            break
        }
        request.dispatch()
        dispatch()
        return new Response(null, { status: 201 })
      },
    })
    session.write = transport.write
    expect(
      await confirm(field === 'source' || field === 'reader' ? undefined : 'MERGE'),
    ).toMatchObject({ kind: 'error' })
    expect(perform).toHaveBeenCalledTimes(1)
    expect(dispatch).not.toHaveBeenCalled()
  },
)

it('cancels a confirmation and binds the replacement to the original account, credential and frame', async () => {
  const { prepare, call, session, write } = fixture()
  const first = await prepare(merge)
  expect(await call({ kind: 'cancel', ticket: first.ticket })).toEqual({ kind: 'cancelled' })
  expect(await first.confirm('MERGE')).toEqual({ kind: 'error', reason: 'stale' })
  const next = await prepare(merge)
  const request = {
    kind: 'confirm',
    ticket: next.ticket,
    confirmed: true,
    method: 'MERGE',
  } as const
  expect(
    await runActions({ ...session, lifetime: new AbortController().signal }, request),
  ).toMatchObject({ kind: 'error' })
  session.account.version = randomUUID()
  expect(await next.confirm('MERGE')).toMatchObject({ kind: 'error' })
  expect(write).not.toHaveBeenCalled()
})

it('does not retry an uncertain action while the same run attempt remains current', async () => {
  const { prepare, call, openRun, rerun, write } = fixture()
  await openRun()
  const { confirm } = await prepare(rerun)
  write.mockRejectedValueOnce(new GitHubFailure(0, true))
  expect(await confirm()).toEqual({ kind: 'error', reason: 'uncertain' })
  expect(await confirm()).toEqual({ kind: 'error', reason: 'stale' })
  expect(await call(rerun)).toEqual({ kind: 'error', reason: 'uncertain' })
  expect(write).toHaveBeenCalledTimes(1)
})

it('requires the exact response to the conditional ref update and prevents a concurrent second confirmation', async () => {
  const { prepare, markMerged, write } = fixture()
  markMerged()
  const { confirm } = await prepare(cleanup)
  write.mockResolvedValueOnce({ data: { result: { clientMutationId: randomUUID() } } })
  const [first, again] = await Promise.all([confirm(), confirm()])
  expect(first).toEqual({ kind: 'error', reason: 'uncertain' })
  expect(again).toEqual({ kind: 'error', reason: 'stale' })
  expect(write).toHaveBeenCalledTimes(1)
})

it('separates an explicit write denial from an unavailable read or a lost receipt', async () => {
  const { prepare, session, write, graphql, call } = fixture()
  const denied = { errors: [{ type: 'INSUFFICIENT_SCOPES', message: 'Missing permission' }] }
  write.mockResolvedValueOnce(denied)
  expect(await (await prepare(merge)).confirm('MERGE')).toEqual({ kind: 'error', reason: 'denied' })
  expect(session.denied).not.toHaveBeenCalled()
  write.mockResolvedValueOnce({ ...denied, data: { result: null } })
  expect(await (await prepare(merge)).confirm('MERGE')).toEqual({
    kind: 'error',
    reason: 'uncertain',
  })
  graphql.mockResolvedValueOnce({ data: { repository: null }, errors: [{ type: 'NOT_FOUND' }] })
  expect(await call(merge)).toEqual({ kind: 'error', reason: 'denied' })
  expect(session.denied).toHaveBeenCalledExactlyOnceWith({ repo })
  expect(write).toHaveBeenCalledTimes(2)
})

it('rejects a branch chain when another open PR starts targeting this head during preview', async () => {
  const { prepare, source, write } = fixture()
  const { confirm } = await prepare(merge)
  source.pullRequests.totalCount = 1
  expect(await confirm('MERGE')).toEqual({ kind: 'error', reason: 'automatic' })
  expect(write).not.toHaveBeenCalled()
})

it('checks the latest workflow run even if the selected historical attempt still looks valid', async () => {
  const { prepare, rerun, openRun, read, workflow, job, write } = fixture()
  await openRun()
  const { confirm } = await prepare(rerun)
  read
    .mockResolvedValueOnce(workflow)
    .mockResolvedValueOnce({ total_count: 1, jobs: [job] })
    .mockResolvedValueOnce({ ...workflow, run_attempt: 3 })
  expect(await confirm()).toEqual({ kind: 'error', reason: 'stale' })
  expect(write).not.toHaveBeenCalled()
})

it('invalidates a pending preview if its source repository loses access before it is identified', async () => {
  const { call, session, graphql, write } = fixture()
  const read = graphql.getMockImplementation()!
  graphql.mockImplementationOnce(async (...args) => {
    const metadata = await read(...args)
    revokeActions(session.lifetime, { repo: fork })
    return metadata
  })
  expect(await call(merge)).toEqual({ kind: 'error', reason: 'stale' })
  expect(write).not.toHaveBeenCalled()
})

it('expires a ticket even when all other information still matches', async () => {
  const { prepare, write } = fixture()
  const { confirm } = await prepare(merge)
  const now = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 121_000)
  try {
    expect(await confirm('MERGE')).toEqual({ kind: 'error', reason: 'stale' })
  } finally {
    now.mockRestore()
  }
  expect(write).not.toHaveBeenCalled()
})

it.each([403, 404])('revokes the queried repository on an HTTP %s read denial', async (status) => {
  const { session, graphql, call, write } = fixture()
  graphql.mockRejectedValueOnce(new GitHubFailure(status))
  expect(await call(merge)).toEqual({ kind: 'error', reason: 'denied' })
  expect(session.denied).toHaveBeenCalledExactlyOnceWith({ repo })

  graphql
    .mockImplementationOnce(graphql.getMockImplementation()!)
    .mockRejectedValueOnce(new GitHubFailure(status))
  expect(await call(merge)).toEqual({ kind: 'error', reason: 'denied' })
  expect(session.denied).toHaveBeenLastCalledWith({ repo: fork })
  expect(session.denied).toHaveBeenCalledTimes(2)
  expect(write).not.toHaveBeenCalled()
})

it('keeps a visible fork on a policy refusal and limits a PR denial to that PR', async () => {
  const { session, graphql, call, viewer, source, write } = fixture()
  const original = graphql.getMockImplementation()!
  graphql.mockImplementationOnce(original).mockResolvedValueOnce({
    errors: [{ type: 'FORBIDDEN', message: 'Unavailable' }],
    data: { viewer, repository: source },
  })
  expect(await call(merge)).toEqual({ kind: 'error', reason: 'denied' })
  expect(session.denied).not.toHaveBeenCalled()
  graphql.mockRejectedValueOnce(new GitHubFailure(429))
  expect(await call(merge)).toEqual({ kind: 'error', reason: 'limited' })
  expect(session.denied).not.toHaveBeenCalled()
  graphql.mockResolvedValueOnce({
    data: { viewer, repository: { pullRequest: null } },
    errors: [{ type: 'NOT_FOUND', path: ['repository', 'pullRequest'] }],
  })
  expect(await call(merge)).toEqual({ kind: 'error', reason: 'denied' })
  expect(session.denied).toHaveBeenCalledExactlyOnceWith({ repo, number: 86 })
  expect(write).not.toHaveBeenCalled()
})

it('stops after an ambiguous write even if an old confirmation is still visible elsewhere', async () => {
  const { session, write, call, prepare } = fixture()
  const { ticket, confirm } = await prepare(merge)
  write.mockImplementationOnce(async () => {
    revokeActions(session.lifetime, { repo })
    return {
      data: {
        result: {
          clientMutationId: ticket,
          pullRequest: {
            id: target.id,
            state: 'MERGED',
            merged: true,
            headRefOid: head,
            baseRefName: 'main',
            mergeCommit: { oid: merged },
          },
        },
      },
    }
  })
  expect(await confirm('MERGE')).toEqual({ kind: 'error', reason: 'uncertain' })
  expect(await call(merge)).toEqual({ kind: 'error', reason: 'uncertain' })
  expect(write).toHaveBeenCalledTimes(1)
})
