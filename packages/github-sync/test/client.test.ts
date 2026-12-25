import assert from 'node:assert/strict'
import { test } from 'node:test'
import { RateLimitedError, type ThreadRef } from 'forges'
import { github, type GitHubProvider } from 'forges/github'
import type { GitHubSync, RequestProvider, SyncResult, TargetRef } from '@kiroku/github-sync'
import { createGitHubSync } from '@kiroku/github-sync'

const pr = 'https://github.com/example/calendar/pull/42'
const issue = 'https://github.com/example/calendar/issues/42'
const provider = {
  async request() {
    return { data: {}, status: 200, headers: new Headers() }
  },
} satisfies RequestProvider
const checkedAt = new Date('2026-01-01T00:00:00Z')
const data = {
  title: 'Calendar',
  url: pr,
  state: 'merged',
  mergedAt: checkedAt,
  checkedAt,
  isDraft: false,
} as const

test('imports the package without starting a client', async () => {
  assert.equal((await import('@kiroku/github-sync')).createGitHubSync, createGitHubSync)
})

test('maps reordered results back to each input and reads one copy of each target', async () => {
  const client: GitHubSync<undefined> = createGitHubSync({ provider }, async (reader, refs) => {
    assert.equal(reader, provider)
    assert.deepEqual(
      refs.map((r) => [r.number, r.kind]),
      [
        ['42', 'pull_request'],
        ['42', 'issue'],
      ],
    )
    return [
      { ref: refs[1], ok: false, error: { code: 'not_found', message: 'Missing issue.' } },
      { input: pr, ref: { ...refs[0], kind: 'pull_request' }, ok: true, data },
    ]
  })
  const link = new URL(pr + '/files#diff-123')
  const inputs = [pr, issue, link, 'invalid', pr] as const
  const results = await client.fetch(inputs)
  assert.deepEqual(
    results.map((r) => r.input),
    inputs,
  )
  assert.deepEqual(
    results.map((r) => (r.ok ? r.data.title : r.error.code)),
    ['Calendar', 'not_found', 'Calendar', 'invalid_target', 'Calendar'],
  )
  assert.deepEqual(
    results.filter((r) => !r.ok).map((r) => r.ref?.kind ?? r.input),
    ['issue', 'invalid'],
  )
  assert.equal(results[2].input, link)
})

test('reads managed user repositories once across links and refs', async () => {
  const forge = github({ readOnly: true })
  const url = 'https://github.com/Alice_acme/calendar/issues/42'
  const ref = forge.parseUrl(url)!.thread!
  const owners: string[] = []
  const client = createGitHubSync({ provider: forge }, async (_, refs) => {
    owners.push(...refs.map((target) => target.repo.owner))
    return []
  })
  const results = await client.fetch([url, new URL(url), ref])
  assert.deepEqual(owners, ['alice_acme'])
  assert.deepEqual(
    results.map((result) => result.ref?.repo.owner),
    ['alice_acme', 'alice_acme', 'alice_acme'],
  )
})

test('preserves a forge passed through the request provider interface', () => {
  const forge = github({ readOnly: true })
  const transport: RequestProvider = forge
  const client = createGitHubSync({ provider: transport }, async () => [])
  // @ts-expect-error A request provider can also be a GitHub forge.
  client.forge satisfies undefined
  assert.equal(client.forge, forge)
})

test('keeps scalar and singleton array results distinct', async () => {
  const client = createGitHubSync({ token: 'fixture' }, async (_provider, [ref]) => [
    { ok: true, ref: { ...ref, kind: 'pull_request' }, data },
  ])
  const forge: GitHubProvider = client.forge
  const ref = forge.parseUrl(pr)!.thread!
  const result: SyncResult = await client.fetch(ref)
  assert.ok(result.ok)
  assert.equal(result.data.checkedAt, checkedAt)
  const batch: SyncResult[] = await client.fetch([pr])
  assert.equal(batch.length, 1)
  assert.deepEqual(batch[0].ref, result.ref)
  assert.deepEqual(await client.fetch([]), [])
})

test('keeps a supplied forge and rejects foreign or malformed targets before dispatch', async () => {
  const forge = github({ baseUrl: 'https://git.example.org/api/v3', readOnly: true })
  const calls: TargetRef[][] = []
  const client = createGitHubSync({ provider: forge }, async (_provider, refs) => {
    calls.push([...refs])
    return []
  })
  assert.equal(client.forge, forge)
  const url = pr.replace('github.com', 'git.example.org')
  const ref: ThreadRef = forge.parseUrl(url)!.thread!
  const invalid = await client.fetch([
    pr,
    url + 'bad',
    url.replace('42', '0'),
    url.replace('pull', 'discussions'),
    { ...ref, number: undefined },
    { ...ref, repo: { ...ref.repo, instance: 'github.com' } },
    { ...ref, forge: 'gitlab' },
  ])
  assert.ok(invalid.every((r) => !r.ok && r.error.code === 'invalid_target' && r.ref === null))
  assert.equal(calls.length, 0)
  const results = await client.fetch([url, ref, url.replace('example/calendar', 'example/other')])
  assert.equal(calls[0].length, 2)
  assert.ok(results.every((r) => !r.ok && r.error.code === 'provider_error' && r.ref))
})

test('maps a request failure to every target without leaking the response body', async () => {
  const retryAt = new Date()
  const client = createGitHubSync({ provider }, async () => {
    throw new RateLimitedError('private', 429, 'private', { resetAt: retryAt })
  })
  const results = await client.fetch([pr, issue])
  assert.deepEqual(
    results.map((r) => r.ref?.kind),
    ['pull_request', 'issue'],
  )
  assert.ok(
    results.every((r) => !r.ok && r.error.code === 'rate_limited' && r.error.retryAt === retryAt),
  )
  assert.ok(!JSON.stringify(results).includes('private'))
})

test('rejects cancellation with its reason even when a reader ignores the signal', async () => {
  const controller = new AbortController()
  const reason = new Error('done')
  let received: AbortSignal | undefined
  let calls = 0
  const client = createGitHubSync({ provider }, async (_provider, _refs, { signal }) => {
    calls++
    received = signal
    return new Promise(() => {})
  })
  const pending = client.fetch(pr, { signal: controller.signal })
  await Promise.resolve()
  controller.abort(reason)
  await assert.rejects(pending, (e) => e === reason)
  await assert.rejects(client.fetch(pr, { signal: controller.signal }), (e) => e === reason)
  assert.notEqual(received, controller.signal)
  assert.equal(received?.reason, reason)
  assert.equal(calls, 1)
})

test('rejects invalid credentials configuration before reading', () => {
  assert.throws(() => createGitHubSync({ token: '' }, async () => []), TypeError)
  // @ts-expect-error The client requires one explicit credential source.
  assert.throws(() => createGitHubSync({ token: 'fixture', provider }, async () => []), TypeError)
})

test('handles cancellation when a reader aborts and throws before returning a promise', async () => {
  const controller = new AbortController()
  const client = createGitHubSync({ provider }, () => {
    controller.abort()
    throw controller.signal.reason
  })
  await assert.rejects(
    client.fetch(pr, { signal: controller.signal }),
    (error) => error === controller.signal.reason,
  )
})

test('binds a JSON-only provider to its declared host', async () => {
  const instance = 'git.example.org'
  const reads: string[] = []
  const statuses: number[] = []
  const client = createGitHubSync(
    { provider: { ...provider, instance: 'GIT.example.org:443' } },
    async (reader, refs) => {
      reads.push(...refs.map((r) => r.instance))
      const result = await reader.request('POST', '/graphql', {
        mutates: false,
        body: { query: 'query { viewer { login } }' },
      })
      statuses.push(result.status)
      return []
    },
  )
  const results = await client.fetch([
    pr,
    pr.replace('github.com', instance),
    pr.replace('github.com', instance + ':8443'),
  ])
  assert.deepEqual(statuses, [200])
  assert.deepEqual(reads, [instance])
  assert.equal(results[0].ref, null)
  assert.equal(results[1].ref?.instance, instance)
  assert.equal(results[2].ref, null)
  assert.equal(client.forge, undefined)
  // @ts-expect-error JavaScript callers can still supply a null provider.
  assert.throws(() => createGitHubSync({ provider: null }, async () => []), TypeError)
  assert.throws(
    () =>
      createGitHubSync({ provider: { ...provider, instance: 'github.com/other' } }, async () => []),
    TypeError,
  )
})

test('accepts a CLI-style lazy token provider without resolving credentials on import or construction', async () => {
  let resolutions = 0
  const forge = github({
    auth: {
      type: 'token',
      token: async () => {
        resolutions++
        return 'fixture'
      },
    },
    readOnly: true,
    fetch: async (_url, init) => {
      assert.equal(new Headers(init?.headers).has('authorization'), true)
      return Response.json({ data: {} })
    },
  })
  const client = createGitHubSync({ provider: forge }, async (reader, [ref], options) => {
    await reader.request('POST', '/graphql', {
      ...options,
      mutates: false,
      body: { query: 'query { viewer { login } }' },
    })
    return [{ ok: true, ref: { ...ref, kind: 'pull_request' }, data }]
  })
  assert.equal(client.forge, forge)
  assert.equal(resolutions, 0)
  assert.equal((await client.fetch(pr)).ok, true)
  assert.equal(resolutions, 1)
})
