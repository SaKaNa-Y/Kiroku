import { workSourceDigest } from '@kiroku/github-sync'
import { randomUUID } from 'node:crypto'
import { expect, it, vi } from 'vitest'
import { relatedInput } from '../../shared/related'
import { GitHubFailure, type GitHubSession } from '../github-session'
import { revokeWork, withAccess } from '../work-access'
import { runRelated } from './index'
import { references } from './references'

const repo = 'demo/transit'
const target = { repo, number: 81, id: 'P_81', pull: true }
function item(number: number, pull = true, name = repo) {
  return {
    id: (pull ? 'P_' : 'I_') + number,
    number,
    title: 'Entry ' + number,
    repository: { nameWithOwner: name },
    ...(pull
      ? { __typename: 'PullRequest', pullState: 'OPEN' }
      : { __typename: 'Issue', issueState: 'CLOSED' }),
  }
}
function fixture() {
  const pageInfo = { hasNextPage: false, hasPreviousPage: false }
  const viewer = { databaseId: 7 }
  const nodes = [86, 81, 32].map((n, i) => {
    const oid = String(n).repeat(20)
    return {
      position: 3 - i,
      pullRequest: {
        ...item(n),
        headRefOid: oid,
        commits: {
          nodes: [{ commit: { oid, statusCheckRollup: { state: i ? 'SUCCESS' : 'FAILURE' } } }],
        },
      },
    }
  })
  const pullRequest = {
    ...item(81),
    body: 'Also see #32 and #27.',
    comments: {
      nodes: [{ id: 'IC_a', body: 'Related test #27, #92 and sample/guide#8' }],
      pageInfo,
    },
    closingIssuesReferences: { nodes: [item(27, false)], pageInfo },
    timelineItems: {
      nodes: [
        { target: { id: target.id }, source: item(27, false) },
        { target: { id: target.id }, source: item(92) },
      ],
      pageInfo,
    },
    stack: { baseRefName: 'main', size: 3, entries: { nodes, pageInfo } },
  }
  const data = { viewer, repository: { nameWithOwner: repo, pullRequest } }
  const lifetime = new AbortController().signal
  const session: GitHubSession = {
    directory: '',
    account: {
      id: 7,
      version: randomUUID(),
      state: 'connected',
      host: 'github.com',
      method: 'cli',
      login: 'example',
      notifications: 'unknown',
    },
    lifetime,
    signal: lifetime,
    current: () => true,
    denied: vi.fn(),
    read: vi.fn(),
    verifyLog: vi.fn(),
    stream: vi.fn(),
    write: vi.fn(),
    graphql: vi
      .fn()
      .mockResolvedValueOnce({ data })
      .mockResolvedValueOnce({
        data: { viewer, r0: { issueOrPullRequest: item(8, false, 'sample/guide') } },
      }),
  }
  return { session, pullRequest, viewer, data, nodes }
}
it('an older denial cannot cancel a new read, but still interrupts a pending write', async () => {
  const { session } = fixture()
  const dispatch = vi.fn()
  const write = withAccess(session, target, async (scoped) => {
    await Promise.resolve()
    if (scoped.current()) dispatch()
  })
  const later = runRelated({ ...session, readOrder: 4 }, target)
  revokeWork(session.lifetime, target, 2)
  await write
  expect(dispatch).not.toHaveBeenCalled()
  expect(await later).toMatchObject({
    kind: 'links',
    links: [{ number: 27 }, { number: 92 }, { number: 8 }],
  })
  session.graphql = fixture().session.graphql
  const earlier = runRelated({ ...session, readOrder: 5 }, target)
  revokeWork(session.lifetime, target, 6)
  expect(await earlier).toMatchObject({ kind: 'error' })
})

it('omits concurrently denied links and incomplete stacks while keeping other verified links', async () => {
  const { session } = fixture()
  const response = runRelated(session, target)
  revokeWork(session.lifetime, { repo: 'DEMO/transit', number: 86 })
  revokeWork(session.lifetime, { repo: 'demo/transit', number: 27 })
  revokeWork(session.lifetime, { repo: 'sample/guide' })
  const result = await response
  if (result.kind !== 'links') throw Error(result.reason)
  expect(result.partial).toBe(true)
  expect(result.stack).toBeUndefined()
  expect(result.links.map((link) => link.number)).toEqual([92])
})

it('merges a verified stack, closing links and both directions of mentions without counting a link twice', async () => {
  const { session, pullRequest } = fixture()
  const result = await runRelated(session, target)
  if (result.kind !== 'links') throw Error(result.reason)
  expect(result.partial).toBe(false)
  expect(result.stack?.entries.map((x) => x.number)).toEqual([32, 81, 86])
  expect(result.stack?.position).toBe(2)
  expect(result.stack?.entries.map((x) => x.checks)).toEqual(['SUCCESS', 'SUCCESS', 'FAILURE'])
  expect(result.stack?.entries[0].outgoing).toEqual({
    comment: undefined,
    digest: workSourceDigest(pullRequest.body),
  })
  expect(result.links.map((x) => x.number)).toEqual([27, 92, 8])
  expect(result.links[0]).toMatchObject({
    pull: false,
    closing: true,
    incoming: true,
    outgoing: { comment: 'IC_a' },
  })
  expect(result.links[1]).toMatchObject({ incoming: true, outgoing: { comment: 'IC_a' } })
  expect(session.graphql).toHaveBeenLastCalledWith(expect.stringContaining('KirokuMentions'), {
    o0: 'sample',
    n0: 'guide',
    i0: 8,
  })
  expect(session.write).not.toHaveBeenCalled()
})
it.each(['gap', 'repo', 'duplicate', 'wrong item', 'incomplete'])(
  'does not infer layer order for a stack with %s',
  async (kind) => {
    const { session, pullRequest, nodes } = fixture()
    if (kind === 'gap') nodes[0].position = 4
    if (kind === 'repo') nodes[0].pullRequest.repository.nameWithOwner = 'other/repo'
    if (kind === 'duplicate') nodes[0].pullRequest = nodes[2].pullRequest
    if (kind === 'wrong item') Object.assign(nodes[1].pullRequest, item(69))
    if (kind === 'incomplete') pullRequest.stack.size = 4
    const result = await runRelated(session, target)
    expect(result).toMatchObject({ kind: 'links', partial: true, stack: undefined })
  },
)
it('shows incoming closing PRs on an issue, keeping unverified and unrelated items private', async () => {
  const { session, viewer } = fixture()
  const issue = {
    ...item(27, false),
    body: 'See #80',
    comments: { nodes: [], pageInfo: { hasPreviousPage: true } },
    timelineItems: {
      nodes: [{ target: { id: 'other' }, source: item(11) }],
      pageInfo: { hasPreviousPage: false },
    },
    closedByPullRequestsReferences: { nodes: [item(81)], pageInfo: { hasNextPage: false } },
  }
  session.graphql = vi
    .fn()
    .mockResolvedValueOnce({ data: { viewer, repository: { nameWithOwner: repo, issue } } })
    .mockResolvedValueOnce({
      data: { viewer, r0: { issueOrPullRequest: item(80, true, 'another/repo') } },
    })
  const result = await runRelated(session, { repo, id: 'I_27', number: 27, pull: false })
  expect(result).toMatchObject({
    kind: 'links',
    partial: true,
    links: [{ number: 81, closing: true }],
  })
  expect(JSON.stringify(result)).not.toContain('another/repo')
  expect(JSON.stringify(result)).not.toContain('Entry 11')
})
it('keeps a denial scoped to the parent and rejects revoked in-flight responses', async () => {
  const { session, data } = fixture()
  session.graphql = async () => ({
    errors: [{ type: 'FORBIDDEN', path: ['repository', 'pullRequest'] }, { type: 'RATE_LIMITED' }],
    data,
  })
  expect(await runRelated(session, target)).toEqual({ kind: 'error', reason: 'inaccessible' })
  expect(session.denied).toHaveBeenCalledWith({ repo, number: 81 })
  session.graphql = async () => {
    revokeWork(session.lifetime, target)
    return { data }
  }
  expect(await runRelated(session, target)).toEqual({ kind: 'error', reason: 'unavailable' })
})
it('requires a stable viewer through the outgoing lookup', async () => {
  const { session, data } = fixture()
  session.graphql = vi
    .fn()
    .mockResolvedValueOnce({ data })
    .mockResolvedValueOnce({ data: { viewer: { databaseId: 88 } } })
  expect(await runRelated(session, target)).toEqual({ kind: 'error', reason: 'inaccessible' })
  expect(session.denied).toHaveBeenCalledWith({ repo })
})
it('bounds work on untrusted prose, skips code and restricts links to GitHub', () => {
  const { found } = references(
    target,
    '`#19` [#20](https://example.com/other/issues/21) #81 #0 #2147483648\n\n    #75\n\n[Details](https://github.com/sample/guide/issues/3#issuecomment-123) and #47',
    [],
  )
  expect([...found.keys()]).toEqual(['sample/guide#3', 'demo/transit#47'])
  const many = references(target, Array.from({ length: 25 }, (_, i) => '#' + (i + 1)).join(' '), [])
  expect(many.found.size).toBe(20)
  expect(many.partial).toBe(true)
  for (const request of [
    { ...target, query: 'query { viewer { login } }' },
    { ...target, repo: 'demo/..' },
    { ...target, number: 2147483648 },
  ]) {
    expect(relatedInput.safeParse({ version: randomUUID(), started: 1, request }).success).toBe(
      false,
    )
  }
})

it.each([403, 404])('clears the repository on HTTP %s reading the parent', async (status) => {
  const { session } = fixture()
  session.graphql = vi.fn().mockRejectedValueOnce(new GitHubFailure(status))
  expect(await runRelated(session, target)).toEqual({ kind: 'error', reason: 'inaccessible' })
  expect(session.denied).toHaveBeenCalledExactlyOnceWith({ repo })
})

it.each(['NOT_FOUND', 'FORBIDDEN'])(
  'clears the repository on a rejected %s request',
  async (type) => {
    const { session } = fixture()
    session.graphql = async () => ({ errors: [{ type, message: 'Unavailable' }] })
    expect(await runRelated(session, target)).toEqual({ kind: 'error', reason: 'inaccessible' })
    expect(session.denied).toHaveBeenCalledExactlyOnceWith({ repo })
  },
)

it('revokes the requested item when the parent identity changed', async () => {
  const { session, pullRequest } = fixture()
  pullRequest.id = 'P_unrelated'
  expect(await runRelated(session, target)).toEqual({ kind: 'error', reason: 'inaccessible' })
  expect(session.denied).toHaveBeenCalledWith({ repo, number: 81 })
})

it.each([
  { errors: [{ type: 'INTERNAL' }] },
  { errors: [{ path: [{}] }] },
  { errors: { invalid: true } },
])('rejects parent data with unscoped errors %j', async ({ errors }) => {
  const { session, data } = fixture()
  session.graphql = vi.fn().mockResolvedValueOnce({ data, errors })
  expect(await runRelated(session, target)).toMatchObject({
    kind: 'error',
    reason: 'unavailable',
  })
  expect(session.denied).not.toHaveBeenCalled()
})

it('preserves confirmed siblings of a throttled field and skips further lookups during cooldown', async () => {
  const { session, data } = fixture()
  session.graphql = vi.fn().mockResolvedValueOnce({
    data,
    errors: [{ type: 'RATE_LIMITED', path: ['repository', 'pullRequest', 'stack'] }],
  })
  const result = await runRelated(session, target)
  expect(result).toMatchObject({
    kind: 'links',
    partial: true,
    links: [{ number: 27 }, { number: 92 }],
  })
  if (result.kind === 'links') expect(result.stack).toBeUndefined()
  expect(session.graphql).toHaveBeenCalledTimes(1)
  expect(session.denied).not.toHaveBeenCalled()
})

it('keeps an unscoped throttle separate from a partial graph', async () => {
  const { session, data } = fixture()
  session.graphql = vi.fn().mockResolvedValueOnce({ data, errors: [{ type: 'RATE_LIMITED' }] })
  expect(await runRelated(session, target)).toEqual({ kind: 'error', reason: 'limited' })
  expect(session.denied).not.toHaveBeenCalled()
})

it('discards tainted edges and comment text even if GitHub also returned values', async () => {
  const { session, data, pullRequest } = fixture()
  pullRequest.body = ''
  session.graphql = vi.fn().mockResolvedValueOnce({
    data,
    errors: [
      { path: ['repository', 'pullRequest', 'comments', 'nodes', 0, 'body'] },
      { path: ['repository', 'pullRequest', 'closingIssuesReferences', 'nodes', 0, 'title'] },
      { path: ['repository', 'pullRequest', 'timelineItems', 'nodes', 0, 'source'] },
    ],
  })
  expect(await runRelated(session, target)).toMatchObject({
    kind: 'links',
    partial: true,
    links: [{ number: 92, incoming: true }],
  })
  expect(session.graphql).toHaveBeenCalledTimes(1)
})

it('checks only a matching head and distinguishes absent from inaccessible checks in wire order', async () => {
  const { session, data, nodes } = fixture()
  nodes[1].pullRequest.commits.nodes[0].commit.oid = 'a'.repeat(40)
  Object.assign(nodes[2].pullRequest.commits.nodes[0].commit, { statusCheckRollup: null })
  session.graphql = vi.fn().mockResolvedValueOnce({
    data,
    errors: [
      {
        path: [
          'repository',
          'pullRequest',
          'stack',
          'entries',
          'nodes',
          0,
          'pullRequest',
          'commits',
          'nodes',
          0,
          'commit',
          'statusCheckRollup',
        ],
        type: 'FORBIDDEN',
      },
    ],
  })
  const result = await runRelated(session, target)
  if (result.kind !== 'links') throw Error(result.reason)
  expect(result.stack?.entries.map((x) => x.checks)).toEqual(['NONE', 'UNKNOWN', 'UNKNOWN'])
  expect(session.denied).not.toHaveBeenCalled()
})

it.each([
  new GitHubFailure(403),
  new GitHubFailure(404),
  new GitHubFailure(429),
  new GitHubFailure(503),
  new Error('offline'),
])('keeps verified links if resolving mentions fails', async (error) => {
  const { session, data } = fixture()
  session.graphql = vi.fn().mockResolvedValueOnce({ data }).mockRejectedValueOnce(error)
  expect(await runRelated(session, target)).toMatchObject({
    kind: 'links',
    partial: true,
    stack: { position: 2 },
    links: [{ number: 27 }, { number: 92 }],
  })
  expect(session.denied).not.toHaveBeenCalled()
})

it('never retains verified links after access revocation during a failed lookup', async () => {
  const { session, data } = fixture()
  session.graphql = vi
    .fn()
    .mockResolvedValueOnce({ data })
    .mockImplementationOnce(() => {
      revokeWork(session.lifetime, target)
      throw new GitHubFailure(503)
    })
  expect(await runRelated(session, target)).toEqual({ kind: 'error', reason: 'unavailable' })
})

it.each([
  { errors: [{ type: 'INTERNAL' }] },
  { errors: [{ type: 'FORBIDDEN' }] },
  { errors: [{ type: 'INTERNAL', path: ['r0', 'issueOrPullRequest', 'title'] }] },
  { errors: [{ path: ['r9'] }] },
  { errors: { message: 'invalid' } },
  { r0: undefined },
  { r0: {} },
  { r0: null, errors: [{ path: ['r0'], type: 'RATE_LIMITED' }] },
])(
  'suppresses incomplete alias data without revoking the parent %j',
  async ({ errors, ...overrides }) => {
    const { session, data, viewer } = fixture()
    session.graphql = vi
      .fn()
      .mockResolvedValueOnce({ data })
      .mockResolvedValueOnce({
        data: { viewer, r0: { issueOrPullRequest: item(8, false, 'sample/guide') }, ...overrides },
        errors,
      })
    expect(await runRelated(session, target)).toMatchObject({
      kind: 'links',
      partial: true,
      links: [{ number: 27 }, { number: 92 }],
    })
    expect(session.denied).not.toHaveBeenCalled()
  },
)

it.each([
  { r0: null, scope: { repo: 'sample/guide' } },
  { r0: { issueOrPullRequest: null }, scope: { repo: 'sample/guide', number: 8 } },
  { r0: { issueOrPullRequest: item(80) }, scope: { repo: 'sample/guide', number: 8 } },
])(
  'revokes only the requested scope for an unavailable or changed alias %j',
  async ({ r0, scope }) => {
    const { session, data, viewer } = fixture()
    session.graphql = vi
      .fn()
      .mockResolvedValueOnce({ data })
      .mockResolvedValueOnce({ data: { viewer, r0 } })
    expect(await runRelated(session, target)).toMatchObject({
      kind: 'links',
      partial: true,
      links: [{ number: 27 }, { number: 92 }],
    })
    expect(session.denied).toHaveBeenCalledExactlyOnceWith(scope)
  },
)

it('removes denied repository siblings from both queries and preserves unrelated aliases through a scoped rate limit', async () => {
  const { session, data, viewer, pullRequest } = fixture()
  pullRequest.closingIssuesReferences.nodes.push(item(14, false, 'Sample/Guide'))
  pullRequest.body = 'sample/guide#9 sample/lib#10 sample/ui#11 demo/dark#5'
  session.graphql = vi
    .fn()
    .mockResolvedValueOnce({ data })
    .mockResolvedValueOnce({
      data: {
        viewer,
        r0: { issueOrPullRequest: item(8, false, 'sample/guide') },
        r1: { issueOrPullRequest: item(9, false, 'Sample/Guide') },
        r2: { issueOrPullRequest: item(10, false, 'sample/lib') },
        r3: { issueOrPullRequest: item(11, false, 'sample/ui') },
        r4: { issueOrPullRequest: item(5, true, 'demo/dark') },
      },
      errors: [
        { type: 'RATE_LIMITED', path: ['r3'] },
        { extensions: { code: 'FORBIDDEN' }, path: ['r1'] },
        { type: 'NOT_FOUND', path: ['r2', 'issueOrPullRequest'] },
      ],
    })
  expect(await runRelated(session, target)).toMatchObject({
    kind: 'links',
    partial: true,
    stack: { position: 2 },
    links: [{ number: 27 }, { number: 92 }, { number: 5 }],
  })
  expect(session.denied).toHaveBeenCalledWith({ repo: 'sample/guide' })
  expect(session.denied).toHaveBeenCalledWith({ repo: 'sample/lib', number: 10 })
  expect(session.denied).toHaveBeenCalledTimes(2)
})

it('honors a repository denial from a same-repo alias even with a simultaneous rate limit', async () => {
  const { session, data, viewer, pullRequest } = fixture()
  pullRequest.comments.nodes[0].body = '#42'
  session.graphql = vi
    .fn()
    .mockResolvedValueOnce({ data })
    .mockResolvedValueOnce({
      data: { viewer, r0: null },
      errors: [{ type: 'RATE_LIMITED' }, { type: 'FORBIDDEN', path: ['r0'] }],
    })
  expect(await runRelated(session, target)).toMatchObject({ kind: 'error', reason: 'inaccessible' })
  expect(session.denied).toHaveBeenCalledExactlyOnceWith({ repo })
})

it('resolves Markdown definitions within each document without reading labels, unused definitions or code', () => {
  const result = references(
    target,
    [
      '[#12][Doc] [test][] [Shortcut] https://github.com/sample/guide/pull/92/files#diff-a',
      '',
      '[doc]: https://github.com/sample/guide/pull/19/changes',
      '[Doc]: https://github.com/sample/guide/pull/20',
      '[test]: https://github.com/sample/guide/issues/21',
      '[Shortcut]: https://github.com/sample/guide/pull/22/files',
      '[Unused]: https://github.com/sample/guide/issues/23',
      '',
      '~~~',
      '[#55](https://github.com/sample/guide/issues/54)',
      '~~~',
    ].join('\n'),
    [{ id: 'C1', body: '[#66][doc]\n\n[Doc]: https://example.org/other/issues/88' }],
  )
  expect([...result.found.keys()]).toEqual([
    'sample/guide#19',
    'sample/guide#21',
    'sample/guide#22',
    'sample/guide#92',
  ])
  expect(result.found.get('sample/guide#19')?.comment).toBeUndefined()
})

it('revokes a missing issue before reporting a mixed rate limit', async () => {
  const { session, viewer } = fixture()
  session.graphql = vi.fn().mockResolvedValueOnce({
    data: { viewer, repository: { nameWithOwner: repo, issue: null } },
    errors: [{ type: 'NOT_FOUND' }, { type: 'RATE_LIMITED' }],
  })
  expect(await runRelated(session, { ...target, pull: false, id: 'I_81' })).toEqual({
    kind: 'error',
    reason: 'inaccessible',
  })
  expect(session.denied).toHaveBeenCalledExactlyOnceWith({ repo, number: 81 })
})

it('preserves the parent and clears an explicitly denied alias even without GraphQL data', async () => {
  const { session, data } = fixture()
  session.graphql = vi
    .fn()
    .mockResolvedValueOnce({ data })
    .mockResolvedValueOnce({
      errors: [{ type: 'NOT_FOUND', path: ['r0', 'issueOrPullRequest'] }, { type: 'RATE_LIMITED' }],
    })
  expect(await runRelated(session, target)).toMatchObject({
    kind: 'links',
    partial: true,
    stack: { position: 2 },
    links: [{ number: 27 }, { number: 92 }],
  })
  expect(session.denied).toHaveBeenCalledExactlyOnceWith({ repo: 'sample/guide', number: 8 })
})

it('keeps a resolved comment as the source, skips oversized prose and ignores local and remote fragments', () => {
  const { found, partial } = references(target, '[#17](#19) [#20](https://example.org/#18) #42', [
    { id: 'C1', body: '[#3][ref]\n\n[ref]: https://github.com/demo/transit/pull/42/changes' },
    { id: 'C2', body: '#100 ' + 'a'.repeat(65536) },
  ])
  expect(partial).toBe(true)
  expect([...found.keys()]).toEqual(['demo/transit#42'])
  expect(found.get('demo/transit#42')?.comment).toBe('C1')
})
