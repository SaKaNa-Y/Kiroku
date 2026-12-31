import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import {
  createGitHubSync,
  gh,
  isCredentialRejected,
  verifyCliAccount,
  verifyTokenAccount,
} from '@kiroku/github-sync'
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
    dir,
    id: 7,
    login: 'alice',
    scopes: 'read:user, repo',
    install,
    calls: () => readFileSync(calls, 'utf8').trim().split('\n').filter(Boolean),
    requests: [] as string[],
    identities: [] as Response[],
    status: async (_auth: string) => success(),
  }
  t.mock.method(globalThis, 'fetch', async (input: string, init: RequestInit) => {
    state.requests.push(input)
    const auth = new Headers(init.headers).get('authorization') ?? ''
    if (input.endsWith('/user')) {
      const reply = state.identities.shift()
      if (reply) return reply
      return Response.json(
        { id: state.id, login: state.login },
        {
          headers: state.scopes ? { 'x-oauth-scopes': state.scopes } : {},
        },
      )
    }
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

test('shares CLI recovery across desktop exchanges and ignores a late rejection', async (t) => {
  const f = fixture(t)
  f.install('first')
  const client = await verifyCliAccount('alice')
  const read = () =>
    client.exchange!({
      method: 'GET',
      path: '/repos/acme/demo',
      mutation: false,
      signal: new AbortController().signal,
      dispatch() {},
    })
  let release!: (response: Response) => void
  const late = new Promise<Response>((resolve) => {
    release = resolve
  })
  const sent: string[] = []
  f.status = async (auth) => {
    sent.push(auth.split(' ').at(-1)!)
    if (sent.length === 1) return late
    return new Response(null, { status: auth.endsWith('first') ? 401 : 200 })
  }
  f.install('second')
  const first = read()
  const responses = await Promise.all([read(), read()])
  release(new Response(null, { status: 401 }))
  assert.ok([await first, ...responses].every((response) => response.status === 401))
  assert.equal((await read()).status, 200)
  assert.deepEqual(sent, ['first', 'first', 'first', 'second'])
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

test('desktop verification and renewal use the named CLI credential in an isolated child', async (t) => {
  const f = fixture(t)
  const keys = [
    'GH_TOKEN',
    'GITHUB_TOKEN',
    'GH_ENTERPRISE_TOKEN',
    'GITHUB_ENTERPRISE_TOKEN',
    'GH_HOST',
  ]
  for (const key of keys) {
    const prior = process.env[key]
    t.after(() => {
      if (prior === undefined) delete process.env[key]
      else process.env[key] = prior
    })
    process.env[key] = 'override'
  }
  writeFileSync(
    join(f.dir, 'gh'),
    `#!/bin/sh
echo "$@" >> "${join(f.dir, 'calls')}"
test -z "$GH_TOKEN$GITHUB_TOKEN$GH_ENTERPRISE_TOKEN$GITHUB_ENTERPRISE_TOKEN$GH_HOST" || exit 1
test "$GH_PROMPT_DISABLED$GH_NO_UPDATE_NOTIFIER$GH_NO_EXTENSION_UPDATE_NOTIFIER$GH_TELEMETRY" = "1110" || exit 1
echo fictional
`,
    { mode: 0o700 },
  )
  t.mock.timers.enable({ apis: ['Date'], now: 1000 })
  const { provider, id, login, scopes } = await verifyCliAccount('alice')
  const identity = { id, login, scopes }
  assert.deepEqual(identity, { id: 7, login: 'alice', scopes: 'read:user,repo' })
  assert.deepEqual(f.requests, ['https://api.github.com/user'])
  const sync = createGitHubSync({ provider })
  assert.ok((await sync.fetch(url)).ok)
  assert.equal(f.calls().length, 1)
  t.mock.timers.tick(120_000)
  assert.ok((await sync.fetch(url)).ok)
  assert.deepEqual(f.calls(), Array(2).fill('auth token --hostname github.com --user alice'))
  assert.ok(keys.every((key) => process.env[key] === 'override'))
  f.id++
  t.mock.timers.tick(120_000)
  const result = await sync.fetch(url)
  assert.ok(!result.ok && result.error.code === 'unauthorized')
})

test('desktop verification refuses missing and mismatched logins without exposing CLI errors', async (t) => {
  const f = fixture(t)
  await assert.rejects(verifyCliAccount('--help'), TypeError)
  f.install('sensitive-output', 1)
  await assert.rejects(
    verifyCliAccount('alice'),
    (error) => isCredentialRejected(error) && !String(error).includes('sensitive-output'),
  )
  assert.deepEqual(f.requests, [])
  f.install('fictional')
  await assert.rejects(verifyCliAccount('bob'), isCredentialRejected)
  assert.deepEqual(f.calls(), [
    'auth token --hostname github.com --user alice',
    'auth token --hostname github.com --user bob',
  ])
})

test('desktop verification distinguishes rejected credentials from denied access', async (t) => {
  const f = fixture(t)
  f.install('fictional')
  let status = 401
  t.mock.method(globalThis, 'fetch', async () => new Response(null, { status }))
  await assert.rejects(verifyCliAccount('alice'), isCredentialRejected)
  status = 403
  await assert.rejects(verifyCliAccount('alice'), (error) => !isCredentialRejected(error))
  assert.equal(isCredentialRejected(new TypeError('offline')), false)
})

test('honors a REST limit reported while the CLI is resolving a token', async (t) => {
  const f = fixture(t)
  f.install('first')
  const client = await verifyCliAccount('alice')
  let until = 0
  client.bindSession?.({
    retryAt: () => until,
    limited: async () => {},
    rejected: async () => {},
    rotated: () => {},
  })
  const check = client.recheck()
  const preview = verifyCliAccount('alice', false, undefined, () => ({ id: 7, retryAt: until }))
  until = Date.now() + 90_000
  await Promise.all([
    assert.rejects(check, { status: 429 }),
    assert.rejects(preview, { status: 429 }),
  ])
  assert.equal(f.requests.length, 1)
  assert.equal(client.isPaused(), false)
})

test('explicit rechecks cannot replace a credential with unknown scopes', async (t) => {
  const f = fixture(t)
  f.scopes = ''
  f.install('first')
  const account = await verifyCliAccount('alice')
  await account.recheck()
  f.install('second')
  await assert.rejects(account.recheck(), isCredentialRejected)
  assert.ok(account.isPaused())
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

test('shares a pending personal token read only while the credential is active', async (t) => {
  const f = fixture(t)
  const { provider } = await verifyTokenAccount('ghp_fixture')
  const sync = createGitHubSync({ provider })
  let start!: () => void
  const started = new Promise<void>((resolve) => {
    start = resolve
  })
  let release!: (response: Response) => void
  f.status = () =>
    new Promise((resolve) => {
      release = resolve
      start()
    })
  const first = sync.fetch(url)
  await started
  const joined = sync.fetch(url)
  f.status = async () => new Response(null, { status: 401 })
  assert.equal((await independentRead(provider)).ok, false)
  const denied = await sync.fetch(url)
  assert.ok(!denied.ok && denied.error.code === 'unauthorized')
  release(new Response(null, { status: 401 }))
  for (const result of await Promise.all([first, joined]))
    assert.ok(!result.ok && result.error.code === 'unauthorized')
  assert.equal(f.requests.length, 3)
})

for (const restore of [false, true]) {
  test(
    'recovers a rotated named CLI token once on ' + (restore ? 'restore' : 'recheck'),
    async (t) => {
      const f = fixture(t)
      f.install('first')
      const client = restore ? undefined : await verifyCliAccount('alice')
      let calls = 0
      t.mock.method(globalThis, 'fetch', async (_url: string, init: RequestInit) => {
        calls++
        if (calls === 1) {
          f.install('second')
          return new Response(null, { status: 401 })
        }
        assert.match(new Headers(init.headers).get('authorization') ?? '', / second$/)
        return Response.json({ id: 7, login: 'alice' }, { headers: { 'x-oauth-scopes': f.scopes } })
      })
      if (client) await client.recheck()
      else await verifyCliAccount('alice', true)
      assert.equal(calls, 2)
      assert.ok(f.calls().every((call) => call === 'auth token --hostname github.com --user alice'))
    },
  )
}

test('pauses after the replacement for a rejected CLI token cannot be verified', async (t) => {
  const f = fixture(t)
  f.install('first')
  const client = await verifyCliAccount('alice')
  let calls = 0
  t.mock.method(globalThis, 'fetch', async () => {
    calls++
    if (calls === 1) {
      f.install('second')
      return new Response(null, { status: 401 })
    }
    return new Response(null, { status: 503 })
  })
  await assert.rejects(client.recheck(), isCredentialRejected)
  assert.equal(client.isPaused(), true)
  await assert.rejects(client.recheck(), isCredentialRejected)
  assert.equal(calls, 2)
})

for (const source of ['verified CLI', 'verified token', 'token', 'CLI'] as const) {
  test(`returns Records rate limits immediately and shares deadlines for ${source}`, async (t) => {
    const f = fixture(t)
    f.install('first')
    const now = Date.UTC(2026, 0, 1)
    t.mock.timers.enable({ apis: ['Date'], now })
    const sync =
      source === 'token'
        ? createGitHubSync({ token: 'ghp_fixture', backoffOnLimit: true })
        : createGitHubSync({
            provider:
              source === 'CLI'
                ? gh()
                : (
                    await (source === 'verified CLI'
                      ? verifyCliAccount('alice')
                      : verifyTokenAccount('ghp_fixture'))
                  ).provider,
            backoffOnLimit: true,
          })
    let calls = 0
    const replies = [
      new Response(null, { status: 429, headers: { 'retry-after': '1' } }),
      new Response(null, {
        status: 429,
        headers: {
          'retry-after': '1',
          'x-ratelimit-remaining': '0',
          'x-ratelimit-reset': String(now / 1000 + 5),
        },
      }),
      Response.json({ errors: [{ type: 'RATE_LIMITED' }] }, { headers: { 'retry-after': '2' } }),
      new Response(null, { status: 429 }),
      Response.json({ errors: [{ type: 'RATE_LIMITED' }] }),
      success(),
    ]
    f.status = async () => replies[calls++]
    for (const [index, seconds] of [1, 4, 2, 60, 120].entries()) {
      const result = await sync.fetch(url)
      assert.ok(!result.ok && result.error.code === 'rate_limited')
      assert.deepEqual(result.error.retryAt, new Date(Date.now() + seconds * 1000))
      const blocked = await sync.fetch(url + '2')
      assert.ok(!blocked.ok && blocked.error.code === 'rate_limited')
      assert.deepEqual(blocked.error.retryAt, result.error.retryAt)
      assert.equal(calls, index + 1)
      t.mock.timers.tick(seconds * 1000)
    }
    assert.ok((await sync.fetch(url)).ok)
    assert.equal(calls, replies.length)
  })
}

test('handles a lazy CLI identity limit before sending the Records query', async (t) => {
  const f = fixture(t)
  f.install('first')
  const now = Date.UTC(2026, 0, 1)
  t.mock.timers.enable({ apis: ['Date'], now })
  f.identities.push(
    new Response(null, {
      status: 429,
      headers: {
        'retry-after': '1',
        'x-ratelimit-remaining': '0',
        'x-ratelimit-reset': String(now / 1000 + 300),
      },
    }),
  )
  const sync = createGitHubSync({ provider: gh(), backoffOnLimit: true })
  const result = await sync.fetch(url)
  assert.ok(!result.ok && result.error.code === 'rate_limited')
  assert.deepEqual(result.error.retryAt, new Date(now + 300_000))
  t.mock.timers.tick(299_999)
  assert.equal((await sync.fetch(url)).ok, false)
  assert.deepEqual(f.requests, ['https://api.github.com/user'])
  t.mock.timers.tick(1)
  assert.ok((await sync.fetch(url)).ok)
})

test('retains the standalone retry for lazy CLI verification', async (t) => {
  const f = fixture(t)
  f.install('first')
  f.identities.push(new Response(null, { status: 429, headers: { 'retry-after': '0' } }))
  assert.ok((await createGitHubSync({ provider: gh() }).fetch(url)).ok)
  assert.deepEqual(
    f.requests.map((request) => new URL(request).pathname),
    ['/user', '/user', '/graphql'],
  )
})

test('keeps the one verified CLI credential replacement separate from Records throttling', async (t) => {
  const f = fixture(t)
  f.install('first')
  const { provider } = await verifyCliAccount('alice')
  const sync = createGitHubSync({ provider, backoffOnLimit: true })
  const sent: string[] = []
  f.status = async (auth) => {
    sent.push(auth.split(' ').at(-1)!)
    if (sent.length === 1) {
      f.install('second')
      return new Response(null, { status: 401 })
    }
    return new Response(null, { status: 429, headers: { 'retry-after': '0' } })
  }
  const result = await sync.fetch(url)
  assert.ok(!result.ok && result.error.code === 'rate_limited')
  assert.deepEqual(sent, ['first', 'second'])
})

test('retains the standalone short retry for token and CLI reads', async (t) => {
  const f = fixture(t)
  f.install('first')
  for (const sync of [
    createGitHubSync({ token: 'ghp_fixture' }),
    createGitHubSync({ provider: gh() }),
    createGitHubSync({ provider: (await verifyCliAccount('alice')).provider }),
    createGitHubSync({ provider: (await verifyTokenAccount('ghp_fixture')).provider }),
  ]) {
    let calls = 0
    f.status = async () =>
      ++calls === 1
        ? new Response(null, { status: 429, headers: { 'retry-after': '0' } })
        : success()
    assert.ok((await sync.fetch(url)).ok)
    assert.equal(calls, 2)
  }
})
