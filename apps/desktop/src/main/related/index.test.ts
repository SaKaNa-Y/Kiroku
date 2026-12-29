import { randomUUID } from 'node:crypto'
import { expect, it, vi } from 'vitest'
import { relatedInput } from '../../shared/related'
import { type GitHubSession } from '../github-session'
import { revokeWork } from '../work-access'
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
  const nodes = [86, 81, 32].map((n, i) => ({ position: 3 - i, pullRequest: item(n) }))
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
it('merges a verified stack, closing links and both directions of mentions without counting a link twice', async () => {
  const { session } = fixture()
  const result = await runRelated(session, target)
  if (result.kind !== 'links') throw Error(result.reason)
  expect(result.partial).toBe(false)
  expect(result.stack?.entries.map((x) => x.number)).toEqual([32, 81, 86])
  expect(result.stack?.position).toBe(2)
  expect(result.stack?.entries[0].outgoing).toEqual({ comment: undefined })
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
    if (kind === 'wrong item') nodes[1].pullRequest = item(69)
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
    expect(relatedInput.safeParse({ version: randomUUID(), request }).success).toBe(false)
  }
})
