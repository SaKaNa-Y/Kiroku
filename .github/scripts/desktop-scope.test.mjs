import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { resolve } from 'node:path'
import { test } from 'node:test'
import { needsMacOS, parseSuites } from './desktop-scope.mjs'

// A failure to list tests must not also break these checks and block the macOS job.
const portable = parseSuites(
  JSON.stringify([
    { projectName: 'portable', file: resolve('apps/desktop/src/main/accounts.test.ts') },
    { projectName: 'macos', file: resolve('apps/desktop/src/main/archive.test.ts') },
  ]),
)

test('a diagnostic or empty list cannot certify a change as portable', () => {
  assert.throws(() => parseSuites('List diagnostic\n[]'), SyntaxError)
  assert.throws(() => parseSuites('[]'), /No portable suites/)
})

test('Ubuntu covers documentation, library tests, portable desktop suites and profile tests', () => {
  const paths = [
    'README.md',
    'CONTRIBUTING.md',
    'TESTING.md',
    '.github/ISSUE_TEMPLATE/bug_report.yml',
    '.github/ISSUE_TEMPLATE/feature_request.yml',
    '.github/pull_request_template.md',
    'packages/records/test/archive-plan.test.ts',
    'packages/github-sync/test/gh.test.ts',
    'apps/desktop/src/main/accounts.test.ts',
    'apps/desktop/test/profile.test.mjs',
  ]
  assert.equal(needsMacOS(paths, portable), false)
})

test('one native, unknown or deleted desktop path keeps macOS in the run', () => {
  for (const path of [
    'apps/desktop/src/main/archive.test.ts',
    'apps/desktop/src/renderer/removed.test.tsx',
    'apps/desktop/test/launch.test.mjs',
    'packages/records/src/archive-plan.ts',
    'packages/records/test/nested/unlisted.test.ts',
    'packages/github-sync/test/unlisted.mjs',
    '.github/workflows/ci.yml',
    'vite.config.ts',
    'unknown',
  ]) {
    assert.equal(needsMacOS(['README.md', path], portable), true, path)
  }
})

test('a shallow checkout without the base still requests macOS', () => {
  const output = execFileSync(process.execPath, ['.github/scripts/desktop-scope.mjs'], {
    env: { ...process.env, BASE: '0'.repeat(40) },
    encoding: 'utf8',
    stdio: 'pipe',
  })
  assert.equal(output.trim(), 'macos=true\nfallback=true')
})
