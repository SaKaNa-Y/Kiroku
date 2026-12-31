import assert from 'node:assert/strict'
import { test } from 'node:test'
import { github } from 'forges/github'
import { createGitHubSync, type RequestProvider } from '@kiroku/github-sync'

const pr = 'https://github.com/example/calendar/pull/42'
const issue = 'https://github.com/example/calendar/issues/2'
const updatedAt = '2026-02-28T11:15:00Z'
const open = {
  __typename: 'PullRequest',
  number: 42,
  url: pr,
  title: 'Calendar',
  state: 'OPEN',
  isDraft: true,
  mergedAt: null,
  updatedAt,
  closedAt: null,
}
const closed = {
  __typename: 'Issue',
  number: 2,
  url: issue,
  title: 'Report',
  state: 'CLOSED',
  updatedAt,
  closedAt: updatedAt,
}

function fixture(data: unknown, status = 200) {
  const calls: Parameters<RequestProvider['request']>[] = []
  const provider: RequestProvider = {
    async request(...args) {
      calls.push(args)
      return { status, headers: new Headers(), data }
    },
  }
  return { client: createGitHubSync({ provider }), calls }
}

test('reads only status fields for canonical targets through one JSON request', async () => {
  const { client, calls } = fixture({ data: { t1: { target: closed }, t0: { target: open } } })
  const signal = new AbortController().signal
  const before = Date.now()
  const results = await client.fetch([pr + '/files?secret=value', issue, pr], { signal })
  assert.equal(calls.length, 1)
  const [[method, path, options]] = calls
  assert.ok(options)
  assert.ok(options.signal && options.signal !== signal && !options.signal.aborted)
  assert.deepEqual([method, path, options.mutates], ['POST', '/graphql', false])
  const { query, variables } = options.body as { query: string; variables: unknown }
  assert.deepEqual(variables, {
    owner0: 'example',
    name0: 'calendar',
    number0: 42,
    owner1: 'example',
    name1: 'calendar',
    number1: 2,
  })
  assert.deepEqual(
    query.replace(/\s+/g, ' '),
    'query Status($owner0: String!, $name0: String!, $number0: Int!, $owner1: String!, $name1: String!, $number1: Int!) { ' +
      't0: repository(owner: $owner0, name: $name0) { visibility target: pullRequest(number: $number0) { __typename number url title state updatedAt closedAt isDraft mergedAt mergeCommit { oid } } } ' +
      't1: repository(owner: $owner1, name: $name1) { visibility target: issue(number: $number1) { __typename number url title state updatedAt closedAt } } ' +
      'rateLimit { cost remaining resetAt } }',
  )
  assert.deepEqual(
    results.map((result) => result.ok && result.data.state),
    ['open', 'closed', 'open'],
  )
  const [draft, report] = results
  assert.ok(draft.ok && report.ok)
  assert.equal(draft.data.isDraft, true)
  assert.ok(
    draft.data.checkedAt.getTime() >= before && draft.data.checkedAt.getTime() <= Date.now(),
  )
  assert.deepEqual(report.data.updatedAt, new Date(updatedAt))
  assert.deepEqual(report.data.closedAt, new Date(updatedAt))
  assert.ok(!('isDraft' in report.data) && !('mergedAt' in report.data))
})

test('attributes visibility to each repository and uses only a confirmed merge commit', async () => {
  const oid = 'a'.repeat(40)
  const merged = {
    ...open,
    state: 'MERGED',
    closedAt: updatedAt,
    mergedAt: updatedAt,
    isDraft: false,
    headRefOid: 'b'.repeat(40),
    potentialMergeCommit: { oid: 'c'.repeat(40) },
  }
  const { client } = fixture({
    data: {
      t0: { visibility: 'PRIVATE', target: { ...merged, mergeCommit: { oid } } },
      t1: { visibility: 'PUBLIC', target: closed },
    },
  })
  const [pull, report] = await client.fetch([pr, issue])
  assert.ok(pull.ok && report.ok)
  assert.equal(pull.data.visibility, 'private')
  assert.equal(pull.data.mergeCommit, oid)
  assert.equal(report.data.visibility, 'public')
  assert.ok(!('mergeCommit' in report.data))

  for (const mergeCommit of [undefined, null, { oid: 'abcdef' }, { oid: 'z'.repeat(40) }]) {
    const t0 = { visibility: 'INTERNAL', target: { ...merged, mergeCommit } }
    const result = await fixture({ data: { t0 } }).client.fetch(pr)
    assert.ok(result.ok)
    assert.equal(result.data.visibility, 'internal')
    assert.ok(!('mergeCommit' in result.data))
  }
})

test('keeps unknown visibility unset and ignores merge revisions on unmerged PRs', async () => {
  for (const visibility of [undefined, null, 'UNKNOWN', 'public']) {
    for (const patch of [{}, { state: 'CLOSED', closedAt: updatedAt }]) {
      const target = { ...open, ...patch, mergeCommit: { oid: 'a'.repeat(40) } }
      const result = await fixture({ data: { t0: { visibility, target } } }).client.fetch(pr)
      assert.ok(result.ok)
      assert.ok(!('visibility' in result.data) && !('mergeCommit' in result.data))
    }
  }
})

test('distinguishes merged and closed pull requests', async () => {
  for (const merged of [true, false]) {
    const t0 = {
      ...open,
      state: merged ? 'MERGED' : 'CLOSED',
      isDraft: false,
      closedAt: updatedAt,
      mergedAt: merged ? updatedAt : null,
    }
    const result = await fixture({ data: { t0: { target: t0 } } }).client.fetch(pr)
    assert.ok(result.ok)
    assert.equal(result.data.state, merged ? 'merged' : 'closed')
    assert.deepEqual(result.data.mergedAt, merged ? new Date(updatedAt) : undefined)
  }
})

test('keeps confirmed siblings and rejects fields with attributed errors', async () => {
  const resetAt = '2026-05-01T12:00:00Z'
  const { client, calls } = fixture({
    data: {
      t0: { target: open },
      t1: { target: closed },
      t2: null,
      rateLimit: { cost: 1, remaining: 0, resetAt },
    },
    errors: [
      { path: ['t1', 'target', 'title'], type: 'RATE_LIMITED', message: 'private' },
      { path: ['t2'], type: 'NOT_FOUND', message: 'private' },
    ],
  })
  const results = await client.fetch([pr, issue, issue + '3'])
  assert.deepEqual(
    results.map((r) => (r.ok ? r.data.state : r.error.code)),
    ['open', 'rate_limited', 'not_found'],
  )
  assert.deepEqual(!results[1].ok && results[1].error.retryAt, new Date(resetAt))
  assert.ok(!JSON.stringify(results).includes('private'))
  assert.equal(calls.length, 1)
})

test('rejects unscoped failures, missing aliases and invalid status fields', async () => {
  const data = { t0: { target: open } }
  for (const envelope of [
    { data, errors: [{ message: 'private' }] },
    { data, errors: [{ path: ['other'] }] },
    { data, errors: 'private' },
    { data: {} },
    ...[
      { __typename: 'Issue' },
      { number: 43 },
      { url: pr + '?private' },
      { url: pr.replace('github.com', 'git.example.org') },
      { url: pr.replace('example', 'other') },
      { title: null },
      { isDraft: 1 },
      { updatedAt: '2026-02-30T12:00:00Z' },
      { closedAt: updatedAt },
      { mergedAt: updatedAt },
      { state: 'CLOSED' },
      { state: 'MERGED', closedAt: updatedAt },
      { state: 'UNKNOWN', closedAt: updatedAt },
    ].map((patch) => ({ data: { t0: { target: { ...open, ...patch } } } })),
  ]) {
    const result = await fixture(envelope).client.fetch(pr)
    assert.ok(!result.ok && result.error.code === 'provider_error' && !('data' in result))
    assert.ok(!('movedTo' in result.error))
  }
  const wrong = await fixture({
    data: { t0: { target: { ...closed, __typename: 'PullRequest' } } },
  }).client.fetch(issue)
  assert.ok(!wrong.ok)
  const missing = await fixture({ data: { t0: null } }).client.fetch(issue)
  assert.ok(!missing.ok && missing.error.code === 'not_found')
  assert.ok(!('movedTo' in missing.error))
})

test('distinguishes repository access from a missing item or a failed nested field', async () => {
  const { client } = fixture({
    data: { t0: null, t1: { target: null }, t2: null, t3: null, t4: null, t5: null },
    errors: [
      { path: ['t0'], type: 'FORBIDDEN' },
      { path: ['t1', 'target'], type: 'NOT_FOUND' },
      { path: ['t2', 'target', 'title'], type: 'FORBIDDEN' },
      { path: ['t3'], type: 'RATE_LIMITED' },
      { path: ['t4'], type: 'NOT_FOUND' },
      { path: ['t4', 'target'], type: 'FORBIDDEN' },
    ],
  })
  const results = await client.fetch([
    pr,
    issue,
    issue + '3',
    issue + '4',
    issue + '5',
    issue + '6',
  ])
  assert.deepEqual(
    results.map((r) => !r.ok && r.error.scope),
    ['repository', 'target', undefined, undefined, 'repository', 'repository'],
  )
})

test('keeps scoped denials when a pathless error invalidates the rest of a batch', async () => {
  const refusal = { path: ['t0'], type: 'FORBIDDEN' }
  for (const type of ['RATE_LIMITED', 'INTERNAL']) {
    for (const errors of [
      [{ type }, refusal],
      [refusal, { type }],
    ]) {
      const { client } = fixture({ data: { t0: null, t1: { target: closed } }, errors })
      const [denied, other] = await client.fetch([pr, issue])
      assert.ok(
        !denied.ok && denied.error.code === 'forbidden' && denied.error.scope === 'repository',
      )
      assert.ok(
        !other.ok &&
          other.error.code === (type === 'RATE_LIMITED' ? 'rate_limited' : 'provider_error'),
      )
    }
  }
})

test('checks HTTP status even for JSON providers returning a complete object', async () => {
  for (const [status, code] of [
    [401, 'unauthorized'],
    [403, 'forbidden'],
    [404, 'not_found'],
    [429, 'rate_limited'],
    [500, 'provider_error'],
  ] as const) {
    const result = await fixture({ data: { t0: { target: open } } }, status).client.fetch(pr)
    assert.equal(!result.ok && result.error.code, code)
  }
})

test('routes Enterprise status reads to the GraphQL endpoint outside the REST base', async () => {
  const host = 'https://git.example.org'
  const url = pr.replace('https://github.com', host)
  const requests: string[] = []
  const provider = github({
    readOnly: true,
    baseUrl: host + '/api/v3',
    async fetch(input) {
      requests.push(String(input))
      return Response.json({ data: { t0: { target: { ...open, url } } } })
    },
  })
  const result = await createGitHubSync({ provider }).fetch(url)
  assert.deepEqual(requests, [host + '/api/graphql'])
  assert.ok(result.ok)
})

test('keeps the configured host and the original response URL for object references', async () => {
  for (const instance of ['git.example.org:9443', 'api.github.com', 'api.acme.ghe.com']) {
    const url = `https://${instance}/Example/Calendar/pull/42`
    const client = createGitHubSync({
      provider: {
        instance,
        async request() {
          const data = { t0: { target: { ...open, url } } }
          return { status: 200, headers: new Headers(), data: { data } }
        },
      },
    })
    const result = await client.fetch({
      forge: 'github',
      instance,
      repo: { forge: 'github', instance, owner: 'Example', name: 'Calendar' },
      kind: 'pull_request',
      number: '42',
    })
    assert.ok(result.ok)
    assert.equal(result.data.url, url)
  }
})

test('resolves mixed-case repositories and excludes out-of-range GraphQL integers', async () => {
  const url = pr.replace('calendar', 'Calendar')
  const { client, calls } = fixture({ data: { t0: { target: { ...open, url } } } })
  const results = await client.fetch([url, pr, pr.replace('42', '2147483648')])
  assert.deepEqual(
    results.map((r) => (r.ok ? r.data.url : r.error.code)),
    [url, url, 'invalid_target'],
  )
  assert.equal(calls.length, 1)
  const options = calls[0][2]
  assert.ok(options)
  assert.deepEqual((options.body as { variables: unknown }).variables, {
    owner0: 'example',
    name0: 'calendar',
    number0: 42,
  })
})

test('preserves retry hints from JSON providers without treating every 403 as throttling', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.UTC(2026, 0, 1) })
  const retryAt = new Date(Date.now() + 61000)
  for (const [status, fields] of [
    [403, { 'retry-after': '61' }],
    [429, { 'retry-after': retryAt.toUTCString() }],
    [403, { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': String(retryAt.getTime() / 1000) }],
  ] as const) {
    const client = createGitHubSync({
      provider: {
        async request() {
          return { status, headers: new Headers(fields), data: null }
        },
      },
    })
    const result = await client.fetch(pr)
    assert.ok(!result.ok && result.error.code === 'rate_limited')
    assert.deepEqual(result.error.retryAt, retryAt)
  }
})

test('separates missing scopes and secondary limits from malformed responses', async () => {
  const { client } = fixture({
    data: { t0: { target: open }, t1: null, t2: null, t3: null },
    errors: [
      { path: ['t1'], type: 'INSUFFICIENT_SCOPES', message: 'private' },
      { path: ['t2'], message: 'You have exceeded a secondary rate limit.' },
      { path: ['t3'], message: 'private' },
    ],
  })
  const results = await client.fetch([pr, issue, issue + '3', issue + '4'])
  assert.deepEqual(
    results.map((r) => (r.ok ? r.data.state : r.error.code)),
    ['open', 'forbidden', 'rate_limited', 'provider_error'],
  )
  assert.doesNotMatch(JSON.stringify(results), /private|secondary rate limit/)
})

test('uses the applicable retry deadline for GraphQL errors in HTTP 200', async (t) => {
  const now = Date.UTC(2026, 0, 1)
  t.mock.timers.enable({ apis: ['Date'], now })
  const reset = String(now / 1000 + 1800)
  for (const [remaining, after, seconds] of [
    ['800', '90', 90],
    ['0', null, 1800],
    ['0', '90', 1800],
    ['800', null, undefined],
  ] as const) {
    const headers = new Headers({ 'x-ratelimit-remaining': remaining, 'x-ratelimit-reset': reset })
    if (after) headers.set('retry-after', after)
    const client = createGitHubSync({
      provider: {
        async request() {
          return { status: 200, headers, data: { errors: [{ type: 'RATE_LIMITED' }] } }
        },
      },
    })
    const result = await client.fetch(issue)
    assert.ok(!result.ok && result.error.code === 'rate_limited')
    assert.deepEqual(result.error.retryAt, seconds && new Date(now + seconds * 1000))
  }
})

test('honors the same secondary limit on token reads with HTTP 200 and 429', async (t) => {
  const now = Date.UTC(2026, 0, 1)
  t.mock.timers.enable({ apis: ['Date'], now })
  for (const status of [200, 429]) {
    const provider = github({
      readOnly: true,
      auth: { type: 'token', token: 'fixture' },
      async fetch() {
        return Response.json(
          {
            errors: [
              { type: 'RATE_LIMITED', message: 'You have exceeded a secondary rate limit.' },
            ],
          },
          {
            status,
            headers: {
              'retry-after': '90',
              'x-ratelimit-limit': '5000',
              'x-ratelimit-remaining': '800',
              'x-ratelimit-reset': String(now / 1000 + 1800),
              'x-ratelimit-resource': 'graphql',
            },
          },
        )
      },
    })
    const result = await createGitHubSync({ provider }).fetch(issue)
    assert.ok(!result.ok && result.error.code === 'rate_limited')
    assert.deepEqual(result.error.retryAt, new Date(now + 90_000))
  }
})
