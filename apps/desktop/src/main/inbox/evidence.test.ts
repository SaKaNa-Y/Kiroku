import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished, vi } from 'vitest'
import {
  classify,
  defaults,
  type InboxInput,
  type RuleSettings,
  type Sender,
} from '../../shared/inbox'
import { type GitHubSession } from '../github-session'
import { confirmedPoint, type Activity, type Comment, type ReadPoint } from './activity'
import { inspectThread } from './evidence'
import { runInbox } from './index'
import { parseThread } from './notifications'
import { sameActivity } from './rules'

const settings: RuleSettings = { ...defaults, enabled: true, preset: 'maintainer' }
const at = '2026-01-05T12:00:00Z'
const base = 'a'.repeat(40),
  head = 'b'.repeat(40)
const user = { id: 'U1', login: 'riley', __typename: 'User' } as const
const bot = { id: 'B1', login: 'codecov', __typename: 'Bot' } as const
function page<T>(nodes: T[]) {
  return { nodes, totalCount: nodes.length, pageInfo: { hasNextPage: false as const } }
}
function commit(oid: string, parent: string) {
  return { commit: { oid, parents: { totalCount: 1, nodes: [{ oid: parent }] } } }
}
function comment(time: string): Comment {
  return {
    id: 'C1',
    databaseId: '4524818151',
    createdAt: time,
    updatedAt: time,
    author: bot,
    editor: null,
    lastEditedAt: null,
    isMinimized: false,
  }
}

const source = 'https://app.codecov.io/gh/demo/calendar'
const report = [
  `## [Codecov](${source}/pull/7?dropdown=coverage&src=pr&el=h1) Report`,
  ':white_check_mark: All modified and coverable lines are covered by tests.',
  ':white_check_mark: Project coverage is 90.00%. Comparing base ([`aaaaaaa`](' +
    source +
    '/commit/aaaaaaa?dropdown=coverage&el=desc)) to head ([`bbbbbbb`](' +
    source +
    '/commit/bbbbbbb?dropdown=coverage&el=desc)).',
  '',
  '```diff',
  '@@         Coverage Diff         @@',
  '##         main      #7    +/-   ##',
  '===================================',
  '  Coverage  90.00%    90.00%',
  '===================================',
  '  Files          1         1',
  '  Lines        100       100',
  '===================================',
  '  Hits          90        90',
  '  Misses        10        10',
  '```',
].join('\n')

function scenario() {
  const viewer = { databaseId: 3 }
  const raw = {
    id: '300',
    reason: 'subscribed',
    unread: false,
    updated_at: at,
    last_read_at: at,
    repository: { full_name: 'demo/calendar' },
    subject: {
      type: 'PullRequest',
      title: 'Dependency work',
      url: 'https://api.github.com/repos/demo/calendar/pulls/7',
      latest_comment_url: null as string | null,
    },
  }
  const pull: Activity & {
    url: string
    closed: boolean
    closedAt: string | null
    reviews: { totalCount: number }
  } = {
    url: 'https://github.com/demo/calendar/pull/7',
    closed: false,
    closedAt: null,
    id: 'PR7',
    author: user,
    createdAt: at,
    updatedAt: at,
    lastEditedAt: null,
    state: 'OPEN',
    isDraft: false,
    baseRefOid: base,
    baseRefName: 'main',
    headRefName: 'change',
    headRefOid: head,
    reviewDecision: 'APPROVED',
    commits: page([commit(head, base)]),
    assignees: page([]),
    reviewRequests: page([]),
    reviews: { totalCount: 0 },
    comments: page([]),
    submitted: page([]),
    reviewThreads: page([]),
    timelineItems: page([{ __typename: 'PullRequestCommit', id: 'E1' }]),
  }
  const repository = { id: 'R1', pullRequest: pull }
  const fixtures = { body: report, origin: base }
  const graphql = vi.fn<GitHubSession['graphql']>(async (query, variables) => {
    if (query.includes('InboxComparison')) {
      expect(variables).toMatchObject({ base: 'aaaaaaa', head: 'bbbbbbb' })
      return {
        data: { viewer, repository: { base: { oid: fixtures.origin }, head: { oid: head } } },
      }
    }
    if (query.includes('InboxReport')) {
      expect(variables).toEqual({ id: 'C1' })
      return {
        data: {
          viewer,
          node: { ...pull.comments.nodes[0], body: fixtures.body, pullRequest: pull },
        },
      }
    }
    expect(query).not.toMatch(/\bbody\b/)
    return { data: { viewer, repository } }
  })
  const write = vi.fn<GitHubSession['write']>().mockResolvedValue(null)
  const session: GitHubSession = {
    account: {
      id: 3,
      login: user.login,
      version: crypto.randomUUID(),
      state: 'connected',
      host: 'github.com',
      method: 'classic',
      notifications: 'eligible',
    },
    directory: '',
    signal: new AbortController().signal,
    lifetime: new AbortController().signal,
    current: () => true,
    hasDraft: async () => false,
    foreground: () => true,
    graphql,
    write,
    read: vi.fn(async () => raw),
    poll: async (path) => ({ data: path.includes('is_done=true') ? [] : [raw] }),
    verifyLog: vi.fn(),
    stream: vi.fn(),
  }
  const thread = () => parseThread(raw, false)!
  const inspect = async (before?: ReadPoint, rules = settings) => {
    const item = thread()
    item.signals = await inspectThread(session, item, rules, before)
    const decision = classify(item, rules, Date.now())
    return { ...decision, signals: item.signals, point: confirmedPoint(item) }
  }
  function advance() {
    raw.unread = true
    raw.updated_at = new Date(Date.parse(raw.updated_at) + 120000).toISOString()
    pull.updatedAt = raw.updated_at
  }
  function push(next: string) {
    advance()
    pull.commits = page([...pull.commits.nodes, commit(next, pull.headRefOid)])
    pull.headRefOid = next
  }
  const reads = () => graphql.mock.calls.filter(([query]) => /\bbody\b/.test(query)).length
  return {
    viewer,
    repository,
    pull,
    raw,
    thread,
    inspect,
    advance,
    push,
    session,
    graphql,
    fixtures,
    write,
    reads,
  }
}

it('distinguishes read timestamps, review links and unknown comment links even at the same timestamp', () => {
  const { thread, raw } = scenario()
  const original = thread()
  raw.last_read_at = '2026-01-05T10:00:00Z'
  expect(sameActivity(original, thread())).toBe(false)
  raw.last_read_at = at
  raw.subject.latest_comment_url = 'https://api.github.com/repos/demo/calendar/pulls/7/reviews/3'
  const review = thread()
  expect(sameActivity(original, review)).toBe(false)
  raw.subject.latest_comment_url = 'https://elsewhere.invalid/3'
  expect(sameActivity(review, thread())).toBe(false)
  expect(JSON.stringify(thread())).not.toContain('elsewhere.invalid')
})

it('accepts two descendant commits after a read comment and keeps all unread activity across refreshes', async () => {
  const { pull, raw, push, inspect } = scenario()
  pull.comments = page([{ ...comment(at), author: user }])
  raw.subject.latest_comment_url =
    'https://api.github.com/repos/demo/calendar/issues/comments/4524818151'
  const { point } = await inspect()
  expect(point).toBeDefined()
  push('c'.repeat(40))
  expect((await inspect()).reasons).toContain('uncertain')
  expect((await inspect(point)).point).toBeUndefined()
  push('d'.repeat(40))
  expect(await inspect(point)).toMatchObject({ winner: { id: 'push' }, blocked: undefined })
  pull.reviewThreads = page([
    {
      id: 'T',
      isResolved: false,
      comments: page([{ id: 'R', updatedAt: raw.updated_at, state: 'SUBMITTED' }]),
    },
  ])
  expect((await inspect(point)).reasons).toContain('uncertain')
  push('e'.repeat(40))
  expect((await inspect(point)).winner).toBeUndefined()
})

it('protects changed reviews, force pushes, incomplete histories and stale metadata from every rule', async () => {
  const { inspect, push, pull, raw } = scenario()
  const { point } = await inspect()
  push('c'.repeat(40))
  const custom: RuleSettings = {
    ...settings,
    custom: [{ id: crypto.randomUUID(), enabled: true, effect: 'fold', repo: 'demo/calendar' }],
  }
  const pristine = structuredClone(pull)
  for (const change of [
    () => {
      pull.closed = true
      pull.state = 'CLOSED'
      pull.closedAt = raw.updated_at
      pull.reviewThreads = page([
        {
          id: 'inline',
          isResolved: false,
          comments: page([{ id: 'reply', state: 'SUBMITTED', updatedAt: raw.updated_at }]),
        },
      ])
    },
    () => {
      pull.reviewDecision = null
    },
    () => {
      pull.submitted = page([{ id: 'review', state: 'COMMENTED', updatedAt: raw.updated_at }])
    },
    () => {
      pull.timelineItems = page([{ id: 'event', __typename: 'HeadRefForcePushedEvent' }])
    },
    () => {
      pull.commits = page([commit(pull.headRefOid, base)])
    },
    () => {
      pull.comments.totalCount = 2
    },
    () => {
      pull.headRefOid = 'd'.repeat(40)
    },
    () => {
      pull.updatedAt = '2026-01-06T12:00:00Z'
    },
  ]) {
    Object.assign(pull, structuredClone(pristine))
    change()
    expect(await inspect(point, custom)).toMatchObject({
      winner: { custom: true },
      blocked: 'uncertain',
    })
  }
})

it('reads only the selected sender and report after separate consent and rejects incomplete or regressing comparisons', async () => {
  const { pull, inspect, advance, raw, reads, fixtures, push, session } = scenario()
  const { point } = await inspect()
  advance()
  pull.comments = page([comment(raw.updated_at)])
  expect((await inspect(point)).winner).toBeUndefined()
  expect(reads()).toBe(0)
  const enabled = { ...settings, inspectReports: true }
  const candidate = pull.comments.nodes[0]
  candidate.author = { ...user, login: 'codecov' }
  expect((await inspect(point, enabled)).winner).toBeUndefined()
  expect(reads()).toBe(0)
  candidate.author = bot
  session.foreground = () => false
  expect((await inspect(point, enabled)).winner).toBeUndefined()
  expect(reads()).toBe(0)
  session.foreground = () => true
  expect(await inspect(point, enabled)).toMatchObject({
    winner: { id: 'report' },
    blocked: undefined,
  })
  expect(reads()).toBe(1)
  fixtures.origin = 'c'.repeat(40)
  expect((await inspect(point, enabled)).winner).toBeUndefined()
  fixtures.origin = base
  for (const invalid of [
    report.replace('90.00%    90.00%', '91.00%    90.00%'),
    report.replace('90        90', '91        90'),
    report.replace('Misses', 'Unknown'),
    report.replace('/pull/7', '/pull/8'),
    report.replace('aaaaaaa', 'bbbbbbb'),
    report.replace('All modified', 'Some modified'),
    report + '\n:warning: Processing failed',
    report.split('\n').slice(0, 3).join('\n'),
  ]) {
    fixtures.body = invalid
    expect((await inspect(point, enabled)).winner).toBeUndefined()
  }
  fixtures.body = report
  push('e'.repeat(40))
  expect(await inspect(point, enabled)).toMatchObject({ blocked: 'uncertain', caution: 'mixed' })
})

it('rechecks edits and binds the report role to the same repository, account type and actor ID', async () => {
  const { pull, raw, inspect, advance, reads, fixtures, repository } = scenario()
  const candidate = comment(at)
  candidate.author = { ...bot, login: 'coverage-app' }
  pull.comments = page([candidate])
  const { point } = await inspect()
  advance()
  candidate.lastEditedAt = candidate.updatedAt = raw.updated_at
  candidate.editor = candidate.author
  const mapping: Sender = {
    role: 'reporter',
    type: 'Bot',
    actorId: bot.id,
    repositoryId: repository.id,
    login: 'old-name',
    repo: 'demo/calendar',
  }
  const enabled = { ...settings, inspectReports: true, senders: [mapping] }
  for (const change of [
    { actorId: 'B2' },
    { repositoryId: 'R2' },
    { role: 'updater' as const },
    { type: 'User' as const },
  ]) {
    expect(
      (await inspect(point, { ...enabled, senders: [{ ...mapping, ...change }] })).winner,
    ).toBeUndefined()
  }
  candidate.editor = user
  expect((await inspect(point, enabled)).winner).toBeUndefined()
  candidate.editor = candidate.author
  expect(reads()).toBe(0)
  expect((await inspect(point, enabled)).winner?.id).toBe('report')
  fixtures.body += '\n:warning: Some test results are missing.'
  expect((await inspect(point, enabled)).caution).toBe('reportChanged')
  candidate.author = { ...bot, login: 'github-actions' }
  expect((await inspect(point, enabled)).winner).toBeUndefined()
  expect(reads()).toBe(2)
})

function dependency() {
  const fixture = scenario()
  const { viewer, pull, raw, session, graphql } = fixture
  raw.unread = true
  pull.author = { ...bot, login: 'dependabot' }
  const previous = { clock: '2.3.1', dates: '1.1.0' }
  const current = { clock: '2.3.2', dates: '1.2.0' }
  let policy = 'version-updates'
  const info = {
    alerts: [] as { dependabotUpdate: { pullRequest: { id: string } } }[],
    verified: true,
    empty: false,
    metadata: true,
    clockStep: 'patch',
    limits: '',
    preceding: '',
    setPolicy(value: string) {
      policy = value
    },
  }
  const inspect = graphql.getMockImplementation()!
  graphql.mockImplementation(async (query, variables) => {
    if (!query.includes('InboxDependency')) return inspect(query, variables)
    expect(variables).toMatchObject({
      old: base + ':package.json',
      next: pull.headRefOid + ':package.json',
    })
    const manifest = (dependencies: typeof previous) => ({
      isTruncated: false,
      text: JSON.stringify({ dependencies }),
    })
    return {
      data: {
        viewer,
        repository: {
          id: 'R1',
          defaultBranchRef: { name: 'main', target: { oid: base } },
          pullRequest: { ...pull, files: { totalCount: 1, nodes: [{ path: 'package.json' }] } },
          previous: manifest(previous),
          current: manifest(current),
          vulnerabilityAlerts: info.empty ? null : page(info.alerts),
          policy: {
            isTruncated: false,
            text: `version: 2
updates:
  - package-ecosystem: npm
    directory: /
    ${info.limits}
    groups:
      ${info.preceding}
      dates:
        applies-to: ${policy}
`,
          },
        },
      },
    }
  })
  session.read = vi.fn(async (path) => {
    expect(path).toBe('/repos/demo/calendar/commits/' + head)
    return {
      sha: head,
      author: { type: pull.author.__typename, node_id: pull.author.id },
      commit: {
        verification: { verified: info.verified },
        message: info.metadata
          ? `Bump the dates group

---
updated-dependencies:
- dependency-name: clock
  dependency-group: dates
  update-type: version-update:semver-${info.clockStep}
- dependency-name: dates
  dependency-group: dates
  update-type: version-update:semver-minor
...
`
          : 'Bump clock from 2.3.1 to 2.3.2',
      },
    }
  })
  return { ...fixture, current, previous, info }
}

it('rejects unsupported update filters and competing policy groups', async () => {
  const { inspect, info } = dependency()
  for (const limits of [
    'ignore: [{dependency-name: dates}]',
    'allow: [{dependency-name: clock}]',
    'unknown-scope: dates',
  ]) {
    info.limits = limits
    expect((await inspect()).blocked, limits).toBe('uncertain')
  }
  info.limits = 'schedule: { interval: weekly }'
  info.preceding = 'earlier: {patterns: [dates]}'
  expect((await inspect()).blocked).toBe('uncertain')
  info.preceding = 'earlier: {patterns: [other]}'
  expect((await inspect()).winner?.id).toBe('dependency')
})

it('keeps a dependency group visible when its restrictions conflict or are unsupported', async () => {
  const { inspect, info } = dependency()
  for (const restriction of [
    'exclude-patterns: ["dates"]',
    'update-types: [major]',
    'patterns: ["clock"]',
    'dependency-type: production',
    'unrecognized: true',
  ]) {
    info.setPolicy('version-updates\n        ' + restriction)
    const result = await inspect()
    expect(result.reasons, restriction).toContain('uncertain')
    expect(result.winner).toBeUndefined()
  }
  info.setPolicy('version-updates\n        patterns: ["*"]\n        update-types: [minor, patch]')
  expect((await inspect()).winner?.id).toBe('dependency')
})

it('requires signed, complete, routine group policy independently of the version increase', async () => {
  const { inspect, pull, info, current, previous } = dependency()
  for (const login of ['dependabot', 'dependabot[bot]']) {
    pull.author.login = login
    expect(await inspect()).toMatchObject({ winner: { id: 'dependency' }, blocked: undefined })
  }
  info.setPolicy('security-updates')
  expect((await inspect()).blocked).toBe('security')
  current.clock = '3.0.0'
  info.clockStep = 'major'
  const confirmed = await inspect()
  expect(confirmed.reasons).toEqual(['security', 'major'])
  expect(confirmed.winner).toBeUndefined()
  expect(confirmed.caution).toBeUndefined()
  current.clock = '2.3.2'
  info.clockStep = 'patch'
  info.setPolicy('version-updates')
  info.alerts.push({ dependabotUpdate: { pullRequest: { id: pull.id } } })
  expect((await inspect()).reasons).toEqual(['security', 'uncertain'])
  info.alerts = []
  info.verified = false
  expect((await inspect()).reasons).toContain('uncertain')
  info.verified = true
  info.empty = true
  expect((await inspect()).reasons).toContain('uncertain')
  info.empty = false
  info.metadata = false
  for (const login of ['renovate', 'renovate[bot]', 'unknown[bot]']) {
    pull.author.login = login
    expect((await inspect()).reasons).toContain('uncertain')
  }
  info.metadata = true
  pull.author.login = 'dependabot'
  for (const version of ['2.3.0', '2.3.1', '2.3.3-pre.1', '^2.3.2', '0.3.0']) {
    current.clock = version
    if (version.startsWith('0')) previous.clock = '0.2.0'
    expect((await inspect()).reasons).toContain('uncertain')
  }
})

it('preserves both protections and missing evidence across the closed and custom rules', async () => {
  const { inspect, pull, raw, current, info } = dependency()
  pull.closed = true
  pull.closedAt = raw.updated_at
  raw.unread = false
  info.alerts.push({ dependabotUpdate: { pullRequest: { id: pull.id } } })
  current.clock = '3.0.0'
  current.dates = '^2.0.0'
  const closed = await inspect()
  expect(closed.winner?.id).toBe('closed')
  expect(closed.reasons).toEqual(['security', 'major', 'uncertain'])
  const custom: RuleSettings = {
    ...settings,
    custom: [{ id: crypto.randomUUID(), repo: 'demo/calendar', enabled: true, effect: 'fold' }],
  }
  for (const protect of [['major'], ['security'], []] as RuleSettings['protect'][]) {
    const result = await inspect(undefined, { ...custom, protect })
    expect(result.winner?.custom).toBe(true)
    expect(result.reasons).toEqual([...protect, 'uncertain'])
  }
  pull.author = { ...user, login: 'dependabot' }
  expect((await inspect()).blocked).toBeUndefined()
})

it('binds mapped updaters to the original actor, never a shared workflow or later reply', async () => {
  const { inspect, pull, raw, advance } = dependency()
  const sender: Sender = {
    repo: 'demo/calendar',
    role: 'updater',
    repositoryId: 'R1',
    actorId: 'B1',
    type: 'Bot',
    login: 'old-name',
  }
  for (const type of ['User', 'Bot'] as const) {
    pull.author = { id: 'B1', login: 'calendar-updater', __typename: type }
    sender.type = type
    const mapped = { ...settings, senders: [sender] }
    expect((await inspect(undefined, mapped)).winner?.id).toBe('dependency')
    expect((await inspect()).winner).toBeUndefined()
    for (const change of [
      { actorId: 'B2' },
      { repositoryId: 'R2' },
      { role: 'reporter' as const },
    ]) {
      expect(
        (await inspect(undefined, { ...mapped, senders: [{ ...sender, ...change }] })).winner,
      ).toBeUndefined()
    }
  }
  const mapped = { ...settings, senders: [sender] }
  pull.author.login = 'github-actions[bot]'
  expect((await inspect(undefined, mapped)).winner).toBeUndefined()
  pull.author.login = 'calendar-updater'
  advance()
  pull.comments = page([{ ...comment(raw.updated_at), author: user }])
  expect((await inspect(undefined, mapped)).winner).toBeUndefined()
  pull.reviewRequests = page([{ id: 'R2' }])
  expect((await inspect(undefined, mapped)).blocked).toBe('review')
})

async function connected() {
  const fixture = scenario()
  const { session, raw } = fixture
  const directory = await mkdtemp(join(tmpdir(), 'kiroku-evidence-'))
  const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.parse(at) + 1000)
  const vault = new Map<string, string>()
  session.directory = directory
  session.storage = {
    isAsyncEncryptionAvailable: async () => true,
    encryptStringAsync: async (body) => {
      const id = crypto.randomUUID()
      vault.set(id, body)
      return Buffer.from(id)
    },
    decryptStringAsync: async (id) => ({
      result: vault.get(id.toString())!,
      shouldReEncrypt: false,
    }),
  }
  onTestFinished(async () => {
    clock.mockRestore()
    await rm(directory, { recursive: true, force: true })
  })
  async function run(request: InboxInput['request']) {
    const result = await runInbox(session, request)
    expect(result.outcome).toBe('ok')
    return result
  }
  async function grant(id: 'push' | 'report') {
    const { preview } = await run({ kind: 'preview', id })
    expect(preview?.count).toBe(1)
    await run({ kind: 'authorize', id, preview: preview!.token, confirmed: true })
  }
  async function poll() {
    clock.mockReturnValue(Date.parse(raw.updated_at) + 1000)
    return run({ kind: 'refresh', automatic: true })
  }
  await run({ kind: 'permission', setting: 'read', enabled: true })
  await run({ kind: 'rules', settings: { ...settings, inspectReports: true } })
  await poll()
  return { ...fixture, run, poll, grant, vault }
}

it('keeps confirmed reads across relaunch, never adopts a poll as a baseline and writes only after a fresh grant', async () => {
  const { session, push, poll, grant, write } = await connected()
  session.lifetime = new AbortController().signal
  push('c'.repeat(40))
  await poll()
  expect(write).not.toHaveBeenCalled()
  await grant('push')
  push('d'.repeat(40))
  const result = await poll()
  expect(result.snapshot?.threads[0]).toMatchObject({
    done: true,
    ruleAction: { id: 'push', outcome: 'ok' },
  })
  expect(write.mock.calls).toEqual([
    ['DELETE', '/notifications/threads/300', undefined, expect.any(Function)],
  ])
})

it('cancels Done when the head changes between confirmation of the thread and dispatch', async () => {
  const { session, raw, push, poll, grant, write, pull } = await connected()
  push('c'.repeat(40))
  await poll()
  await grant('push')
  push('d'.repeat(40))
  session.read = async () => {
    pull.headRefOid = 'e'.repeat(40)
    return raw
  }
  const result = await poll()
  expect(result.snapshot?.threads[0].signals?.uncertain).toBe(true)
  expect(write).not.toHaveBeenCalled()
})

it('checks report edits before automatic Done, retains no report body and cancels access when consent changes', async () => {
  const { pull, raw, advance, poll, grant, write, vault, fixtures, session, run, reads } =
    await connected()
  advance()
  const candidate = comment(raw.updated_at)
  pull.comments = page([candidate])
  await poll()
  await grant('report')
  advance()
  candidate.editor = candidate.author
  candidate.lastEditedAt = candidate.updatedAt = raw.updated_at
  session.read = async () => {
    fixtures.body += '\n:warning: Missing uploads.'
    return raw
  }
  const result = await poll()
  expect(reads()).toBe(3)
  expect(JSON.stringify([...vault.values(), result])).not.toContain('Coverage Diff')
  expect(result.snapshot?.threads[0].signals?.caution).toBe('reportChanged')
  expect(write).not.toHaveBeenCalled()
  const changed = await run({ kind: 'rules', settings })
  expect(changed.snapshot?.grants).toEqual([])
  await run({ kind: 'inspect' })
  expect(reads()).toBe(3)
})

it('previews a dedicated account only on the selected PR and does not record it until the rule is saved', async () => {
  const { pull, session, write } = dependency()
  pull.author = { login: 'calendar-updater', id: 'U2', __typename: 'User' }
  const directory = await mkdtemp(join(tmpdir(), 'kiroku-senders-'))
  onTestFinished(() => rm(directory, { recursive: true, force: true }))
  session.directory = directory
  await runInbox(session, { kind: 'permission', setting: 'read', enabled: true })
  await runInbox(session, { kind: 'refresh' })
  const picked = await runInbox(session, { kind: 'inspect', id: '300' })
  const item = picked.snapshot!.threads[0]
  const updater = item.signals!.identities![0]
  expect(updater).toMatchObject({
    type: 'User',
    repositoryId: 'R1',
    actorId: 'U2',
    role: 'updater',
  })
  const request = {
    kind: 'previewSender',
    id: item.id,
    activity: item.activity,
    updatedAt: item.updatedAt,
    sender: updater,
  } as const
  expect((await runInbox(session, request)).senderPreview?.facts.dependency).toBe('routine')
  expect((await runInbox(session, { kind: 'status' })).snapshot?.settings?.senders).toBeUndefined()
  const rules = { ...settings, senders: [updater] }
  const forged = { ...updater, actorId: 'another' }
  expect(
    (await runInbox(session, { kind: 'rules', settings: { ...settings, senders: [forged] } }))
      .outcome,
  ).toBe('denied')
  await runInbox(session, { kind: 'rules', settings: rules })
  const inspected = await runInbox(session, { kind: 'inspect' })
  expect(inspected.snapshot!.threads[0].signals?.facts.dependency).toBe('routine')
  const preview = await runInbox(session, { kind: 'preview', id: 'dependency' })
  expect(preview.preview?.count).toBe(1)
  await runInbox(session, { kind: 'rules', settings })
  const grant = await runInbox(session, {
    kind: 'authorize',
    id: 'dependency',
    confirmed: true,
    preview: preview.preview!.token,
  })
  expect(grant.outcome).toBe('stale')
  expect(write).not.toHaveBeenCalled()
})

it('cancels a foreground body read when the report permission is revoked during credential lookup', async () => {
  const { pull, raw, advance, poll, session, graphql, write } = await connected()
  advance()
  pull.comments = page([comment(raw.updated_at)])
  let applying: Promise<unknown> | undefined
  let read = false
  const response = graphql.getMockImplementation()!
  graphql.mockImplementation(async (query, variables, permitted) => {
    if (query.includes('InboxReport')) {
      applying = runInbox(session, { kind: 'rules', settings })
      if (permitted?.() === false) throw new Error('Access ended')
      read = true
    }
    return response(query, variables, permitted)
  })
  await poll()
  expect(applying).toBeDefined()
  await applying
  expect(read).toBe(false)
  expect(write).not.toHaveBeenCalled()
})

it('rejects a changed head while retrieving the signed dependency commit', async () => {
  const { session, pull, inspect } = dependency()
  const before = session.read
  session.read = async (path) => {
    const response = await before(path)
    pull.headRefOid = 'e'.repeat(40)
    return response
  }
  const result = await inspect()
  expect(result.winner).toBeUndefined()
  expect(result.blocked).toBe('uncertain')
})
