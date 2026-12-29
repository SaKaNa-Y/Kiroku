import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { test } from 'node:test'
import { report } from './dependency-updates.mjs'

test('list package and action versions without exposing checkout locations', () => {
  const updates = {
    '@example/reader': {
      current: '1.2.3',
      latest: '1.2.4',
      dependencyType: 'dependencies',
      dependentPackages: [{ name: 'example', location: '/private/example' }],
    },
    'example/check': { current: '1.0.0', latest: '2.0.0', dependencyType: 'githubAction' },
  }
  const result = report(1, JSON.stringify(updates))
  assert.ok(result.includes('| `@example/reader` | Package | `1.2.3` | `1.2.4` |'))
  assert.ok(result.includes('| `example/check` | GitHub Action | `1.0.0` | `2.0.0` |'))
  assert.ok(!result.includes('/private/example'))
})

test('only a successful empty report means everything is current', () => {
  assert.match(report(0, '{}'), /no available updates/)
  for (const value of ['', '{}', '[]', '{"error":"registry unavailable"}']) {
    assert.throws(() => report(1, value))
  }
  assert.throws(() => report(null, '{}'))
})

test('reject a version that would add another line to the summary', () => {
  const updates = { reader: { current: '1.0.0', latest: '1.0.1\n# unrelated' } }
  assert.throws(() => report(1, JSON.stringify(updates)), /Invalid name or version/)
})

test('a missing pnpm command fails without printing a report or local paths', () => {
  const result = spawnSync(process.execPath, ['.github/scripts/dependency-updates.mjs'], {
    encoding: 'utf8',
    env: { PATH: '' },
  })
  assert.equal(result.status, 1)
  assert.equal(result.stdout, '')
  assert.match(result.stderr, /Run pnpm --recursive outdated/)
  assert.ok(!result.stderr.includes(process.cwd()))
})
