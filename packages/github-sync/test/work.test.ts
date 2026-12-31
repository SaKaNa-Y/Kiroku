import assert from 'node:assert/strict'
import { test } from 'node:test'
import { setImmediate } from 'node:timers/promises'
import { readGitHubWork, type RequestProvider } from '@kiroku/github-sync'
import type { WorkRequest } from '@kiroku/github-sync/work'

const viewer = { databaseId: 56 }
const oid = 'e'.repeat(40)
const updatedAt = '2026-03-12T12:30:00Z'
const pull = {
  __typename: 'PullRequest',
  id: 'one',
  number: 81,
  title: 'Update the route',
  url: 'https://github.com/Demo/Transit/pull/81',
  updatedAt,
  viewerDidAuthor: true,
  author: { login: 'me' },
  repository: { nameWithOwner: 'Demo/Transit', viewerPermission: 'WRITE' },
  pullState: 'OPEN',
  isDraft: true,
  isInMergeQueue: false,
  reviewDecision: null,
  reviewRequests: { totalCount: 0 },
  mergeable: 'MERGEABLE',
  mergeStateStatus: 'CLEAN',
  headRefOid: oid,
  commits: { nodes: [{ commit: { oid, statusCheckRollup: { state: 'SUCCESS' } } }] },
}
const issue = {
  __typename: 'Issue',
  id: 'two',
  number: 27,
  title: 'Missing date',
  url: 'https://github.com/Demo/Transit/issues/27',
  updatedAt,
  viewerDidAuthor: false,
  author: null,
  repository: pull.repository,
  issueState: 'OPEN',
}
function page(...nodes: unknown[]) {
  return { nodes, issueCount: nodes.length, pageInfo: { hasNextPage: false, endCursor: null } }
}
const overview = { authored: page(pull), reviews: page(), assigned: page(issue) }
const thread = {
  ...pull,
  bodyText: 'Please review',
  comments: {
    nodes: [{ author: null, bodyText: 'Looks good', createdAt: updatedAt, privateField: 'secret' }],
    pageInfo: { hasPreviousPage: true },
  },
}

function setup(data: Record<string, unknown>, errors: unknown[] = [], status = 200) {
  const calls: Parameters<RequestProvider['request']>[] = []
  const deadlines: number[] = []
  const budgets: number[] = []
  const provider: RequestProvider = {
    async request(...args) {
      calls.push(args)
      return { status, headers: new Headers(), data: { data: { viewer, ...data }, errors } }
    },
  }
  const read = (input: WorkRequest = { kind: 'overview' }) =>
    readGitHubWork(provider, 56, input, {
      signal: new AbortController().signal,
      onLimit: (t) => deadlines.push(t),
      onBudget: (b) => budgets.push(b.remaining),
    })
  return { read, calls, deadlines, budgets }
}

test('requests three open role lists without conversation text and preserves independent PR evidence', async () => {
  const { read, calls } = setup(overview)
  const result = await read()
  assert.equal(calls.length, 1)
  const [[method, path, options]] = calls
  assert.deepEqual([method, path, options?.mutates], ['POST', '/graphql', false])
  const body = options?.body as { query: string; variables: Record<string, string> }
  assert.match(body.query, /^query WorkOverview/)
  assert.doesNotMatch(body.query, /bodyText|comments|mutation/)
  assert.deepEqual(body.variables, {
    authored: 'is:open is:pr author:@me sort:updated-desc',
    reviews: 'is:open is:pr review-requested:@me sort:updated-desc',
    assigned: 'is:open is:issue assignee:@me sort:updated-desc',
  })
  assert.equal(result.kind, 'overview')
  assert.equal(result.partial, false)
  assert.deepEqual(
    result.pages.map((p) => [p.role, p.items.length]),
    [
      ['authored', 1],
      ['reviews', 0],
      ['assigned', 1],
    ],
  )
  assert.deepEqual(result.pages[0].items[0].pull, {
    head: oid,
    draft: true,
    queued: false,
    review: 'NONE',
    requested: 0,
    mergeable: 'MERGEABLE',
    mergeState: 'CLEAN',
    permission: 'write',
    checks: 'SUCCESS',
  })
  assert.equal(result.pages[2].items[0].pull, null)
})

test('continues only the requested role and binds even opaque cursors as variables', async () => {
  const cursor = 'x") { something }'
  const { read, calls } = setup({
    reviews: { ...page(pull), pageInfo: { hasNextPage: true, endCursor: 'next' } },
  })
  const result = await read({ kind: 'more', role: 'reviews', cursor })
  assert.equal(result.kind, 'overview')
  assert.equal(result.pages.length, 1)
  assert.equal(result.pages[0].next, 'next')
  const body = calls[0][2]?.body as { query: string; variables: Record<string, string> }
  assert.equal(body.variables.cursor, cursor)
  assert.doesNotMatch(body.query, /something|authored|assigned/)
  assert.match(body.query, /after: \$cursor/)
})

test('does not report old checks, missing approvals, forged links or inaccessible roles as complete', async () => {
  const changed = {
    ...pull,
    headRefOid: 'a'.repeat(40),
    reviewDecision: undefined,
    reviewRequests: null,
  }
  const { read } = setup(
    {
      ...overview,
      authored: page(changed, null, { ...pull, url: issue.url }, { ...pull, pullState: 'MERGED' }),
    },
    [{ path: ['assigned'], message: 'secret' }],
  )
  const result = await read()
  assert.equal(result.kind, 'overview')
  assert.equal(result.partial, true)
  assert.deepEqual(
    result.pages.map((p) => p.role),
    ['authored', 'reviews'],
  )
  assert.equal(result.pages[0].items.length, 1)
  const state = result.pages[0].items[0].pull
  assert.equal(state?.checks, 'UNKNOWN')
  assert.equal(state?.review, 'UNKNOWN')
  assert.equal(state?.requested, null)
  assert.doesNotMatch(JSON.stringify(result), /secret/)
})

test('keeps a stable comment identity and accepts only links to that conversation', async () => {
  const comment = thread.comments.nodes[0]
  const value = {
    ...thread,
    comments: {
      ...thread.comments,
      nodes: [
        { ...comment, id: 'IC_one', url: pull.url + '#issuecomment-123' },
        { ...comment, id: 'IC_two', url: issue.url + '#issuecomment-123' },
      ],
    },
  }
  const result = await setup({ repository: { issueOrPullRequest: value } }).read({
    kind: 'read',
    target: pull.url,
  })
  assert.equal(result.kind, 'thread')
  assert.deepEqual(
    result.comments.map((c) => [c.id, c.url]),
    [
      ['IC_one', pull.url + '#issuecomment-123'],
      ['IC_two', undefined],
    ],
  )
})

test('reads only the requested thread with canonical variables and bounded recent comments', async () => {
  const { read, calls } = setup({ repository: { issueOrPullRequest: thread } })
  for (const target of [pull.url + '/files?token=secret', 'Demo/Transit#81']) {
    const result = await read({ kind: 'read', target })
    assert.equal(result.kind, 'thread')
    assert.equal(result.item.url, pull.url)
    assert.equal(result.body, 'Please review')
    assert.equal(result.partial, true)
    assert.deepEqual(result.comments, [
      { author: null, body: 'Looks good', createdAt: '2026-03-12T12:30:00.000Z' },
    ])
    assert.doesNotMatch(JSON.stringify(result), /secret/)
  }
  const body = calls[0][2]?.body as { query: string; variables: unknown }
  assert.deepEqual(body.variables, { owner: 'demo', name: 'transit', number: 81 })
  assert.match(body.query, /comments\(last: 10\)/)
  assert.doesNotMatch(body.query, /secret|mutation|search\(/)
  for (const target of [issue.url, pull.url.replace('/pull/', '/issues/'), 'other/repo#81']) {
    assert.equal((await read({ kind: 'read', target })).kind, 'error')
  }
})

test('identifies link target edits without returning the underlying Markdown', async () => {
  const description = '[Please review](https://github.com/demo/transit/pull/81)'
  const comment = {
    ...thread.comments.nodes[0],
    id: 'IC_one',
    body: '[Looks good](https://github.com/demo/transit/issues/27)',
  }
  const node = { ...thread, body: description, comments: page(comment) }
  const original = setup({ repository: { issueOrPullRequest: node } })
  const before = await original.read({ kind: 'read', target: pull.url })
  const edited = setup({
    node: {
      ...node,
      body: description.replace('81', '82'),
      comments: page({ ...comment, body: comment.body.replace('27', '28') }),
    },
  })
  const after = await edited.read({ kind: 'resume', id: thread.id })
  for (const { calls } of [original, edited]) {
    const body = calls[0][2]?.body as { query: string }
    assert.match(body.query, /body bodyText comments\(last: 10\)/)
    assert.match(body.query, /createdAt body bodyText/)
  }
  assert.equal(before.kind, 'thread')
  assert.equal(after.kind, 'thread')
  for (const [a, b] of [
    [before, after],
    [before.comments[0], after.comments[0]],
  ]) {
    assert.equal(a.body, b.body)
    assert.ok(a.sourceDigest && b.sourceDigest)
    assert.notEqual(a.sourceDigest, b.sourceDigest)
  }
  assert.doesNotMatch(JSON.stringify([before, after]), /\]\(https:/)
})

test('rejects foreign hosts, credentials and invalid identifiers before dispatch', async () => {
  const { read, calls } = setup({})
  for (const target of [
    'https://other.example/Demo/Transit/pull/81',
    'https://user@github.com/demo/transit/pull/81',
    'demo/transit#0',
    'demo/transit#2147483648',
    'not a link',
  ]) {
    assert.deepEqual(await read({ kind: 'read', target }), { kind: 'error', reason: 'invalid' })
  }
  assert.equal(calls.length, 0)
})

test('withholds all data after viewer mismatch, unscoped errors or revocation', async () => {
  for (const [fixture, reason] of [
    [setup({ ...overview, viewer: { databaseId: 57 } }), 'account'],
    [setup(overview, [{ message: 'secret' }]), 'unavailable'],
    [setup(overview, [], 401), 'account'],
    [setup(overview, [], 403), 'inaccessible'],
  ] as const)
    assert.deepEqual(await fixture.read(), { kind: 'error', reason })
})

test('keeps the last funded page and returns throttling without replay', async () => {
  const resetAt = new Date(Date.now() + 120000).toISOString()
  const { read, deadlines, budgets } = setup({
    ...overview,
    rateLimit: { cost: 1, remaining: 0, resetAt },
  })
  assert.equal((await read()).kind, 'overview')
  assert.deepEqual(deadlines, [Date.parse(resetAt)])
  assert.deepEqual(budgets, [0])
  const blocked = setup(overview, [{ type: 'RATE_LIMITED', message: 'secret' }])
  assert.deepEqual(await blocked.read(), { kind: 'error', reason: 'limited' })
  assert.equal(blocked.calls.length, 1)
  assert.equal(blocked.deadlines.length, 1)
})

test('discards a response after caller cancellation even when a provider ignores its signal', async () => {
  const controller = new AbortController()
  const provider: RequestProvider = {
    async request() {
      controller.abort()
      return { status: 200, headers: new Headers(), data: { data: { viewer, ...overview } } }
    },
  }
  await assert.rejects(
    readGitHubWork(provider, 56, { kind: 'overview' }, { signal: controller.signal }),
    { name: 'AbortError' },
  )
})

test('cancels one caller while another still waits for the same provider response', async () => {
  let release!: () => void
  const waiting = new Promise<void>((resolve) => {
    release = resolve
  })
  const provider: RequestProvider = {
    async request() {
      await waiting
      return { status: 200, headers: new Headers(), data: { data: { viewer, ...overview } } }
    },
  }
  const read = (signal: AbortSignal) =>
    readGitHubWork(provider, 56, { kind: 'overview' }, { signal })
  const controller = new AbortController()
  const first = read(controller.signal)
  const second = read(new AbortController().signal)
  const reason = new Error('Stopped waiting')
  controller.abort(reason)
  const outcome = await Promise.race([first.catch((error: unknown) => error), setImmediate()])
  release()
  assert.equal(outcome, reason)
  assert.equal((await second).kind, 'overview')
})

test('keeps siblings and the next page when a node or a nullable field fails', async () => {
  const authored = {
    ...page(null, pull, { ...pull, id: 'other', number: 82, url: pull.url.replace('81', '82') }),
    pageInfo: { hasNextPage: true, endCursor: 'next' },
  }
  const errors = [
    { path: ['authored', 'nodes', 0] },
    { path: ['authored', 'nodes', 1, 'commits', 'nodes', 0, 'commit', 'statusCheckRollup'] },
    { path: ['authored', 'nodes', 1, 'reviewDecision'] },
  ]
  const { read } = setup({ ...overview, authored }, errors)
  for (const request of [
    { kind: 'overview' },
    { kind: 'more', role: 'authored', cursor: 'start' },
  ] as const) {
    const result = await read(request)
    assert.equal(result.kind, 'overview')
    assert.equal(result.partial, true)
    const [group] = result.pages
    assert.equal(group.next, 'next')
    assert.deepEqual(
      group.items.map((i) => [i.number, i.pull?.checks, i.pull?.review]),
      [
        [81, 'UNKNOWN', 'UNKNOWN'],
        [82, 'SUCCESS', 'NONE'],
      ],
    )
  }
})

test('retains an accessible conversation when one optional fact is unavailable', async () => {
  const { read } = setup({ repository: { issueOrPullRequest: { ...thread, comments: page() } } }, [
    { path: ['repository', 'issueOrPullRequest', 'repository', 'viewerPermission'] },
  ])
  const result = await read({ kind: 'read', target: pull.url })
  assert.equal(result.kind, 'thread')
  assert.equal(result.item.pull?.permission, 'unknown')
  assert.equal(result.body, thread.bodyText)
  assert.equal(result.partial, true)
})

test('marks a role over the search cap incomplete and recognizes throttled HTTP 403', async () => {
  for (const count of [1000, 1001]) {
    const result = await setup({
      ...overview,
      authored: { ...page(pull), issueCount: count },
    }).read()
    assert.equal(result.kind, 'overview')
    assert.equal(result.partial, count > 1000)
  }
  const { read, deadlines } = setup(
    { rateLimit: { cost: 1, remaining: 0, resetAt: new Date(Date.now() + 60000).toISOString() } },
    [],
    403,
  )
  assert.deepEqual(await read(), { kind: 'error', reason: 'limited' })
  assert.equal(deadlines.length, 1)
})

test('revalidates a destination by ID without carrying a private title or URL across launches', async () => {
  const { read, calls } = setup({ node: thread })
  const result = await read({ kind: 'resume', id: thread.id })
  assert.equal(result.kind, 'thread')
  assert.equal(result.item.pull?.head, oid)
  const options = calls[0][2]
  assert.ok(options)
  assert.deepEqual((options.body as { variables: unknown }).variables, { id: thread.id })
  assert.equal((await read({ kind: 'resume', id: 'another' })).kind, 'error')
  assert.deepEqual(await read({ kind: 'resume', id: '"not-a-node"' }), {
    kind: 'error',
    reason: 'invalid',
  })
  assert.equal(calls.length, 2)
  const denied = setup({ node: null }, [{ path: ['node'], message: 'secret' }])
  assert.deepEqual(await denied.read({ kind: 'resume', id: thread.id }), {
    kind: 'error',
    reason: 'inaccessible',
  })
})

test('isolates a failed author or comment within a conversation, including after resume', async () => {
  const comments = {
    nodes: [
      { author: { login: 'hidden' }, createdAt: updatedAt, bodyText: 'first' },
      null,
      { author: { login: 'sam' }, createdAt: updatedAt, bodyText: 'last' },
    ],
    pageInfo: { hasPreviousPage: false },
  }
  const value = { ...thread, comments }
  for (const request of [
    { kind: 'resume', id: thread.id },
    { kind: 'read', target: pull.url },
  ] as const) {
    const root = request.kind === 'read' ? ['repository', 'issueOrPullRequest'] : ['node']
    const { read } = setup({ node: value, repository: { issueOrPullRequest: value } }, [
      { path: [...root, 'comments', 'nodes', 0, 'author'] },
      { path: [...root, 'comments', 'nodes', 1, 'bodyText'] },
    ])
    const result = await read(request)
    assert.equal(result.kind, 'thread')
    assert.equal(result.partial, true)
    assert.deepEqual(
      result.comments.map((c) => [c.author, c.body]),
      [
        [null, 'first'],
        ['sam', 'last'],
      ],
    )
  }
})

test('separates rejected resume requests from temporary failures and partial reads', async () => {
  const request = { kind: 'resume', id: thread.id } as const
  const read = (...errors: unknown[]) =>
    readGitHubWork(
      { request: async () => ({ status: 200, headers: new Headers(), data: { errors } }) },
      56,
      request,
      { signal: new AbortController().signal },
    )
  const denied = { kind: 'error', reason: 'inaccessible' }
  const limited = { type: 'RATE_LIMITED', path: ['rateLimit'] }
  assert.deepEqual(await read({ type: 'NOT_FOUND' }), denied)
  assert.deepEqual(await read(limited, { type: 'FORBIDDEN', path: ['node'] }), denied)
  assert.deepEqual(await read({ extensions: { code: 'INSUFFICIENT_SCOPES' } }), denied)
  assert.deepEqual(await read(limited), { kind: 'error', reason: 'limited' })
  assert.deepEqual(await read({ type: 'INTERNAL' }), { kind: 'error', reason: 'unavailable' })
  const partial = setup({ node: thread }, [{ type: 'FORBIDDEN', path: ['node', 'comments'] }])
  assert.equal((await partial.read(request)).kind, 'thread')
})

test('reports a budget limit without hiding a separate access denial', async () => {
  const budget = { type: 'RATE_LIMITED', path: ['rateLimit', 'cost'] }
  for (const request of [
    { kind: 'read', target: pull.url },
    { kind: 'resume', id: thread.id },
  ] as const) {
    const root = request.kind === 'read' ? 'repository' : 'node'
    const data = { [root]: null, rateLimit: null }
    const denied = { type: 'FORBIDDEN', path: [root] }
    for (const errors of [
      [denied, budget],
      [budget, denied],
    ]) {
      const { read, deadlines } = setup(data, errors)
      const result = await read(request)
      assert.equal(result.kind, 'error')
      assert.equal(result.reason, 'inaccessible')
      assert.equal(deadlines.length, 1)
    }
    const limited = setup(data, [{ type: 'RATE_LIMITED', path: [root] }])
    assert.deepEqual(await limited.read(request), { kind: 'error', reason: 'limited' })
    assert.equal(limited.deadlines.length, 1)
  }
})

test('preserves confirmed work on a field-level limit and tolerates missing budget metadata', async () => {
  const data = {
    ...overview,
    node: thread,
    repository: { issueOrPullRequest: thread },
    rateLimit: null,
  }
  for (const request of [
    { kind: 'overview' },
    { kind: 'more', role: 'authored', cursor: 'start' },
    { kind: 'read', target: pull.url },
    { kind: 'resume', id: thread.id },
  ] as const) {
    const root =
      request.kind === 'read'
        ? ['repository', 'issueOrPullRequest']
        : request.kind === 'resume'
          ? ['node']
          : ['authored', 'nodes', 0]
    const control = setup(data, [{ path: ['rateLimit', 'cost'] }])
    assert.notEqual((await control.read(request)).kind, 'error')
    const { read, deadlines } = setup(data, [
      { type: 'RATE_LIMITED', path: [...root, 'reviewDecision'] },
    ])
    const result = await read(request)
    assert.notEqual(result.kind, 'error')
    assert.equal(deadlines.length, 1)
    if (result.kind === 'error') assert.fail(result.reason)
    assert.equal(result.partial, true)
    const value = result.kind === 'thread' ? result.item : result.pages[0].items[0]
    assert.equal(value.pull?.review, 'UNKNOWN')
    assert.equal(value.pull?.checks, 'SUCCESS')
  }
})

test('scopes a missing target and a denied repository to the validated request', async () => {
  const request = { kind: 'read', target: 'https://github.com/Demo/Transit/pull/81/files' } as const
  const missing = setup({ repository: { issueOrPullRequest: null } })
  assert.deepEqual(await missing.read(request), {
    kind: 'error',
    reason: 'inaccessible',
    denied: { repo: 'demo/transit', number: 81 },
  })
  for (const fixture of [
    setup({}, [], 403),
    setup({ repository: null }, [{ path: ['repository'], message: 'secret' }]),
  ])
    assert.deepEqual(await fixture.read(request), {
      kind: 'error',
      reason: 'inaccessible',
      denied: { repo: 'demo/transit' },
    })
})
