import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { getGitHubCliHint, listCliAccounts } from './github-cli'

afterEach(() => vi.unstubAllEnvs())

async function fixture() {
  const dir = await mkdtemp(join(tmpdir(), 'kiroku-gh-'))
  vi.stubEnv('HOME', dir)
  vi.stubEnv('GH_CONFIG_DIR', dir)
  vi.stubEnv('PATH', dir)
  return {
    async gh(script: string) {
      await writeFile(join(dir, 'gh'), '#!/bin/sh\n' + script, { mode: 0o700 })
    },
    async [Symbol.asyncDispose]() {
      await rm(dir, { recursive: true, force: true })
    },
  }
}

it('asks only for the local GitHub.com login without passing credential overrides', async () => {
  await using cli = await fixture()
  for (const name of [
    'GH_TOKEN',
    'GITHUB_TOKEN',
    'GH_ENTERPRISE_TOKEN',
    'GITHUB_ENTERPRISE_TOKEN',
    'GH_HOST',
  ]) {
    vi.stubEnv(name, 'fixture')
  }
  await cli.gh(`
    test "$#" = 5 && test "$*" = 'config get user --host github.com' || exit 2
    test -z "$GH_TOKEN$GITHUB_TOKEN$GH_ENTERPRISE_TOKEN$GITHUB_ENTERPRISE_TOKEN$GH_HOST" || exit 3
    test "$GH_CONFIG_DIR" = "$HOME" || exit 4
    test "$GH_TELEMETRY" = 0 && test "$GH_NO_UPDATE_NOTIFIER" = 1 || exit 5
    test "$GH_NO_EXTENSION_UPDATE_NOTIFIER" = 1 && test "$GH_PROMPT_DISABLED" = 1 || exit 6
    echo 'example-reader'
  `)
  expect(await getGitHubCliHint()).toEqual({
    kind: 'configured',
    host: 'github.com',
    login: 'example-reader',
  })
  expect(process.env.GH_TOKEN).toBe('fixture')
})

it('distinguishes a missing CLI, a missing login and a failed lookup without exposing output', async () => {
  await using cli = await fixture()
  expect(await getGitHubCliHint()).toEqual({ kind: 'unavailable' })
  await cli.gh(`echo 'could not find key "user"' >&2; exit 1`)
  expect(await getGitHubCliHint()).toEqual({ kind: 'unconfigured' })
  await cli.gh('echo private-diagnostic >&2; exit 1')
  expect(await getGitHubCliHint()).toEqual({ kind: 'unavailable' })
  await cli.gh('echo alice; echo bob')
  expect(await getGitHubCliHint()).toEqual({ kind: 'unavailable' })
})

it('lists only GitHub.com login names and active flags on request', async () => {
  await using cli = await fixture()
  for (const name of [
    'GH_TOKEN',
    'GITHUB_TOKEN',
    'GH_ENTERPRISE_TOKEN',
    'GITHUB_ENTERPRISE_TOKEN',
    'GH_HOST',
  ])
    vi.stubEnv(name, 'conflict')
  const choices = [
    { login: 'personal', active: true },
    { login: 'work', active: false },
  ]
  const hosts = { 'github.com': choices.map((c) => ({ ...c, token: 'sentinel', error: 'secret' })) }
  await cli.gh(`
 test "$*" = 'auth status --hostname github.com --json hosts' || exit 1
 test -z "$GH_TOKEN$GITHUB_TOKEN$GH_ENTERPRISE_TOKEN$GITHUB_ENTERPRISE_TOKEN$GH_HOST" || exit 2
 echo '${JSON.stringify({ hosts })}'
 `)
  expect(await listCliAccounts()).toEqual({ kind: 'choices', choices })
  await cli.gh('echo secret >&2; exit 1')
  expect(await listCliAccounts()).toEqual({ kind: 'unavailable' })
})
