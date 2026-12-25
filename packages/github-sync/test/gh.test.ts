import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { createGitHubSync, gh } from '@kiroku/github-sync'
import type { GitHubProvider } from 'forges/github'

const url = 'https://github.com/acme/demo/issues/1'
function success(link = url) {
  return Response.json({
    data: {
      t0: {
        target: {
          __typename: 'Issue',
          url: link,
          number: 1,
          title: 'Test',
          state: 'OPEN',
          updatedAt: '2026-01-01T00:00:00Z',
          closedAt: null,
        },
      },
    },
  })
}

function fixture(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'github-sync-'))
  const path = process.env.PATH
  process.env.PATH = dir
  t.after(() => {
    process.env.PATH = path
    rmSync(dir, { recursive: true, force: true })
  })
  const calls = join(dir, 'calls')
  writeFileSync(calls, '')
  const install = (token: string, code = 0) =>
    writeFileSync(
      join(dir, 'gh'),
      `#!/bin/sh
echo "$@" >> "${calls}"
echo "${token}"
exit ${code}
`,
      { mode: 0o700 },
    )
  const state = {
    id: 7,
    login: 'alice',
    scopes: 'read:user, repo',
    install,
    calls: () => readFileSync(calls, 'utf8').trim().split('\n').filter(Boolean),
    requests: [] as string[],
    status: async (_auth: string) => success(),
  }
  t.mock.method(globalThis, 'fetch', async (input: string, init: RequestInit) => {
    state.requests.push(input)
    const auth = new Headers(init.headers).get('authorization') ?? ''
    if (input.endsWith('/user'))
      return Response.json(
        { id: state.id, login: state.login },
        {
          headers: state.scopes ? { 'x-oauth-scopes': state.scopes } : {},
        },
      )
    return state.status(auth)
  })
  return state
}

// Exercise concurrent authentication on one adapter without coalescing the status requests.
function independentRead(provider: GitHubProvider) {
  return createGitHubSync({ provider }).fetch(url)
}

test('resolves lazily, shares lookups with details and expires two minutes after verification', async (t) => {
  const f = fixture(t)
  f.install('first')
  t.mock.timers.enable({ apis: ['Date'], now: 1000 })
  const sync = createGitHubSync({ provider: gh() })
  const forge: GitHubProvider = sync.forge
  assert.deepEqual(f.calls(), [])
  const results = await Promise.all([sync.fetch(url), independentRead(sync.forge)])
  assert.ok(results.every((r) => r.ok))
  t.mock.timers.tick(119_000)
  await forge.request('GET', '/user')
  t.mock.timers.tick(1000)
  assert.deepEqual(f.calls(), ['auth token --hostname github.com'])
  await Promise.all([sync.fetch(url), independentRead(sync.forge)])
  assert.deepEqual(f.calls().slice(1), ['auth token --hostname github.com --user alice'])
  t.mock.timers.tick(120_000)
  f.install('sensitive-output', 1)
  const result = await sync.fetch(url)
  assert.ok(!result.ok && result.error.code === 'unauthorized')
  assert.doesNotMatch(JSON.stringify(result), /sensitive-output/)
})

test('does not need a CLI for token reads and never falls back when the CLI is missing', async (t) => {
  const f = fixture(t)
  assert.ok((await createGitHubSync({ token: 'fictional' }).fetch(url)).ok)
  const result = await createGitHubSync({ provider: gh() }).fetch(url)
  assert.ok(!result.ok && result.error.code === 'unauthorized')
  assert.deepEqual(f.requests, ['https://api.github.com/graphql'])
  assert.throws(() => gh({ user: '--help' }), TypeError)
})

test('shares one refresh after concurrent 401s and ignores a late rejection of the old token', async (t) => {
  const f = fixture(t)
  f.install('old')
  const sync = createGitHubSync({ provider: gh({ user: 'alice' }) })
  let release!: (response: Response) => void
  const late = new Promise<Response>((resolve) => {
    release = resolve
  })
  let count = 0
  f.status = async (auth) => {
    if (auth.endsWith('new')) return success()
    if (++count === 1) return late
    f.install('new')
    f.scopes = 'repo,read:user'
    return new Response(null, { status: 401 })
  }
  const first = sync.fetch(url)
  const results = await Promise.all([independentRead(sync.forge), independentRead(sync.forge)])
  release(new Response(null, { status: 401 }))
  assert.ok((await first).ok && results.every((r) => r.ok))
  assert.equal(count, 3)
  assert.deepEqual(f.calls(), Array(2).fill('auth token --hostname github.com --user alice'))
})

for (const scenario of ['unchanged', 'identity', 'scopes', 'unknown', 'second 401', '403']) {
  test('limits CLI recovery on ' + scenario, async (t) => {
    const f = fixture(t)
    f.install('original')
    let sends = 0
    f.status = async () => {
      sends++
      if (scenario !== 'unchanged') f.install('replacement')
      if (scenario === 'identity') f.id++
      if (scenario === 'scopes') f.scopes = 'repo'
      if (scenario === 'unknown') f.scopes = ''
      return new Response('sensitive-body', { status: scenario === '403' ? 403 : 401 })
    }
    const sync = createGitHubSync({ provider: gh() })
    const result = await sync.fetch(url)
    assert.ok(
      !result.ok && result.error.code === (scenario === '403' ? 'forbidden' : 'unauthorized'),
    )
    assert.equal(sends, scenario === 'second 401' ? 2 : 1)
    assert.equal(f.calls().length, scenario === '403' ? 1 : 2)
    assert.doesNotMatch(JSON.stringify(result), /sensitive-body|replacement|original/)
  })
}

test('rejects stale results when a pending read loses its account', async (t) => {
  const f = fixture(t)
  f.install('first')
  t.mock.timers.enable({ apis: ['Date'], now: 1000 })
  const sync = createGitHubSync({ provider: gh() })
  let started!: () => void
  const sent = new Promise<void>((resolve) => {
    started = resolve
  })
  let release!: (response: Response) => void
  f.status = async () =>
    new Promise<Response>((resolve) => {
      release = resolve
      started()
    })
  const first = sync.fetch(url)
  await sent
  t.mock.timers.tick(120_000)
  f.id++
  const second = await sync.fetch(url)
  release(success())
  for (const result of [second, await first])
    assert.ok(!result.ok && result.error.code === 'unauthorized')
})

test('cancelling a caller during shared verification leaves the other read active', async (t) => {
  const f = fixture(t)
  f.install('first')
  const sync = createGitHubSync({ provider: gh() })
  const controller = new AbortController()
  const first = sync.fetch(url, { signal: controller.signal })
  const second = independentRead(sync.forge)
  await Promise.resolve()
  controller.abort()
  await assert.rejects(first, (e) => e === controller.signal.reason)
  assert.ok((await second).ok)
  assert.equal(f.calls().length, 1)
  assert.equal(f.requests.length, 2)
})

test('checks the CLI deadline again before a transport retry', async (t) => {
  const f = fixture(t)
  f.install('first')
  t.mock.timers.enable({ apis: ['Date'], now: 1000 })
  const sync = createGitHubSync({ provider: gh() })
  await sync.fetch(url)
  t.mock.timers.tick(119_000)
  let sends = 0
  f.status = async () => {
    sends++
    t.mock.timers.tick(2000)
    f.install('logout', 1)
    return new Response(null, { status: 429, headers: { 'retry-after': '0' } })
  }
  const result = await sync.fetch(url)
  assert.equal(sends, 1)
  assert.ok(!result.ok && result.error.code === 'unauthorized')
})

test('never replays a late 401 with the original token after two rotations', async (t) => {
  const f = fixture(t)
  f.install('first')
  const sync = createGitHubSync({ provider: gh() })
  let release!: (value: Response) => void
  const late = new Promise<Response>((resolve) => {
    release = resolve
  })
  const sent: string[] = []
  f.status = async (auth) => {
    sent.push(auth.split(' ').at(-1)!)
    if (sent.length === 1) return late
    if (sent.length === 2 || sent.length === 4) {
      f.install(sent.length === 2 ? 'second' : 'first')
      return new Response(null, { status: 401 })
    }
    return success()
  }
  const first = sync.fetch(url)
  assert.ok((await independentRead(sync.forge)).ok)
  assert.ok((await independentRead(sync.forge)).ok)
  release(new Response(null, { status: 401 }))
  const result = await first
  assert.deepEqual(sent, ['first', 'first', 'second', 'second', 'first'])
  assert.ok(!result.ok && result.error.code === 'unauthorized')
})

test('does not resend a rejected credential after a concurrent rotation during throttling', async (t) => {
  const f = fixture(t)
  f.install('first')
  const sync = createGitHubSync({ provider: gh() })
  const sent: string[] = []
  f.status = async (auth) => {
    sent.push(auth.split(' ').at(-1)!)
    if (sent.length === 1) {
      f.install('second')
      const rotated = await independentRead(sync.forge)
      assert.ok(rotated.ok)
      return new Response(null, { status: 429, headers: { 'retry-after': '0' } })
    }
    if (sent.length === 2) return new Response(null, { status: 401 })
    return success()
  }
  const result = await sync.fetch(url)
  assert.deepEqual(sent, ['first', 'first', 'second'])
  assert.ok(!result.ok && result.error.code === 'unauthorized')
})

test('binds both verification and status requests to the selected Enterprise host', async (t) => {
  const f = fixture(t)
  f.install('first')
  const instance = 'git.example.org'
  const link = url.replace('github.com', instance)
  f.status = async () => success(link)
  const sync = createGitHubSync({ provider: gh({ instance }) })
  assert.ok((await sync.fetch(link)).ok)
  assert.deepEqual(f.calls(), ['auth token --hostname git.example.org'])
  assert.deepEqual(f.requests, [
    'https://git.example.org/api/v3/user',
    'https://git.example.org/api/graphql',
  ])
})

for (const elapsed of [119_999, 120_000]) {
  test('checks the CLI binding when joining an active read at ' + elapsed + ' ms', async (t) => {
    const f = fixture(t)
    f.install('first')
    t.mock.timers.enable({ apis: ['Date'], now: 1000 })
    const sync = createGitHubSync({ provider: gh() })
    await sync.fetch(url)
    t.mock.timers.tick(119_000)
    let sent!: () => void
    const started = new Promise<void>((resolve) => {
      sent = resolve
    })
    let release!: (value: Response) => void
    f.status = async () =>
      new Promise<Response>((resolve) => {
        release = resolve
        sent()
      })
    const first = sync.fetch(url)
    await started
    t.mock.timers.tick(elapsed - 119_000)
    f.id++
    const second = sync.fetch(url)
    release(success())
    const results = await Promise.all([first, second])
    if (elapsed === 120_000) {
      assert.ok(results.every((r) => !r.ok && r.error.code === 'unauthorized'))
      assert.equal(f.calls().length, 2)
    } else {
      assert.ok(results.every((r) => r.ok))
      assert.equal(f.calls().length, 1)
    }
    assert.equal(f.requests.filter((path) => path.endsWith('/graphql')).length, 2)
  })
}

for (const scenario of ['rotation', 'rotation and 401', 'cancel first', 'cancel second']) {
  test('shares an active CLI read across expiry with ' + scenario, async (t) => {
    const f = fixture(t)
    f.install('first')
    t.mock.timers.enable({ apis: ['Date'], now: 1000 })
    const sync = createGitHubSync({ provider: gh() })
    await sync.fetch(url)
    t.mock.timers.tick(119_000)
    let start!: () => void
    const started = new Promise<void>((resolve) => {
      start = resolve
    })
    let release!: (response: Response) => void
    const held = new Promise<Response>((resolve) => {
      release = resolve
    })
    const sent: string[] = []
    f.status = async (auth) => {
      sent.push(auth.split(' ').at(-1)!)
      start()
      return sent.length === 1 ? held : success()
    }
    const a = new AbortController()
    const b = new AbortController()
    const first = sync.fetch(url, { signal: a.signal })
    await started
    t.mock.timers.tick(1000)
    if (scenario.startsWith('rotation')) f.install('second')
    const second = sync.fetch(url, { signal: b.signal })
    if (scenario === 'cancel first') {
      a.abort()
      await assert.rejects(first, (error) => error === a.signal.reason)
    }
    if (scenario === 'cancel second') {
      b.abort()
      await assert.rejects(second, (error) => error === b.signal.reason)
    }
    if (scenario === 'rotation and 401') {
      // Wait for the same pending credential lookup before the old request gets a 401.
      await sync.forge.request('GET', '/user')
      release(new Response(null, { status: 401 }))
    } else release(success())
    if (!a.signal.aborted) {
      const result = await first
      if (scenario === 'rotation') assert.ok(!result.ok && result.error.code === 'unauthorized')
      else assert.ok(result.ok)
    }
    if (!b.signal.aborted) assert.ok((await second).ok)
    assert.deepEqual(sent, scenario.startsWith('rotation') ? ['first', 'second'] : ['first'])
  })
}
