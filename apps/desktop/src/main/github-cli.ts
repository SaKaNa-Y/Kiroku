import type { GitHubCliHint } from '../shared/bridge'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'

const run = promisify(execFile)

// This is a display hint only. Listing accounts with gh auth status would contact GitHub.
export async function getGitHubCliHint(): Promise<GitHubCliHint> {
  const { HOME, PATH, GH_CONFIG_DIR, XDG_CONFIG_HOME } = process.env
  try {
    const { stdout, stderr } = await run('gh', ['config', 'get', 'user', '--host', 'github.com'], {
      env: {
        HOME,
        PATH,
        GH_CONFIG_DIR,
        XDG_CONFIG_HOME,
        GH_PROMPT_DISABLED: '1',
        GH_NO_UPDATE_NOTIFIER: '1',
        GH_NO_EXTENSION_UPDATE_NOTIFIER: '1',
        GH_TELEMETRY: '0',
      },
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
