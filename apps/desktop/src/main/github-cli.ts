import { githubCliEnvironment } from '@kiroku/github-sync'
import * as z from 'zod/mini'
import { login as loginSchema, type AccountResult } from '../shared/accounts'
import type { GitHubCliHint } from '../shared/bridge'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'

const run = promisify(execFile)

// This is a display hint only. Listing accounts with gh auth status would contact GitHub.
export async function getGitHubCliHint(): Promise<GitHubCliHint> {
  try {
    const { stdout, stderr } = await run('gh', ['config', 'get', 'user', '--host', 'github.com'], {
      env: githubCliEnvironment(),
      timeout: 3000,
      maxBuffer: 4096,
    })
    const login = stdout.trim()
    if (stderr || !/^[a-z0-9][a-z0-9_-]{0,38}$/i.test(login)) return { kind: 'unavailable' }
    return { kind: 'configured', host: 'github.com', login }
  } catch (error) {
    // gh also exits with 1 for invalid configuration. Never return its diagnostics.
    if (
      error instanceof Error &&
      'code' in error &&
      error.code === 1 &&
      'stderr' in error &&
      typeof error.stderr === 'string' &&
      error.stderr.trim() === 'could not find key "user"'
    )
      return { kind: 'unconfigured' }
    return { kind: 'unavailable' }
  }
}

// gh checks each login remotely. Never pass its token, error or other fields to the window.
export async function listCliAccounts(): Promise<AccountResult> {
  try {
    const { stdout } = await run(
      'gh',
      ['auth', 'status', '--hostname', 'github.com', '--json', 'hosts'],
      { env: githubCliEnvironment() },
    )
    const choice = z.object({ login: loginSchema, active: z.boolean() })
    const result = z
      .object({ hosts: z.object({ 'github.com': z.array(choice) }) })
      .parse(JSON.parse(stdout))
    return { kind: 'choices', choices: result.hosts['github.com'] }
  } catch {
    return { kind: 'unavailable' }
  }
}
