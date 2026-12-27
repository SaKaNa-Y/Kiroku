import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdir, mkdtemp, readdir, rename, rm, symlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { acquireSyncLock } from '#src/sync-lock'

async function fixture(t: TestContext) {
  const home = await mkdtemp(join(tmpdir(), 'kiroku-lock-'))
  const key = process.platform === 'win32' ? 'USERPROFILE' : 'HOME'
  const previous = process.env[key]
  process.env[key] = home
  t.after(async () => {
    if (previous === undefined) delete process.env[key]
    else process.env[key] = previous
    await rm(home, { recursive: true, force: true })
  })
  const root = join(home, 'records')
  await mkdir(root)
  return root
}

test('share schedule ownership across aliases and moves but allow independent copies and writes', async (t) => {
  const root = await fixture(t)
  const alias = root + '-alias'
  await symlink(root, alias, 'junction')
  const owner = await acquireSyncLock(root, 'schedule')
  assert.ok(owner)
  assert.equal(await acquireSyncLock(alias, 'schedule'), undefined)
  const write = await acquireSyncLock(root, 'write', { waitMs: 0 })
  assert.ok(write)
  await write()
  assert.deepEqual(await readdir(root), [])
  await rename(root, root + '-moved')
  assert.equal(await acquireSyncLock(root + '-moved', 'schedule'), undefined)
  await mkdir(root)
  const clone = await acquireSyncLock(root, 'schedule')
  assert.ok(clone)
  await clone()
  await owner()
})

test('timeout and cancellation leave the writer intact and later waits start fresh', async (t) => {
  const root = await fixture(t)
  const release = await acquireSyncLock(root, 'write')
  assert.ok(release)
  await assert.rejects(acquireSyncLock(root, 'write', { waitMs: -1 }), RangeError)
  assert.equal(await acquireSyncLock(root, 'write', { waitMs: 20 }), undefined)
  const controller = new AbortController()
  const waiting = acquireSyncLock(root, 'write', { signal: controller.signal })
  await sleep(10)
  const reason = new Error('Deadline expired')
  controller.abort(reason)
  await assert.rejects(waiting, (error) => error === reason)
  await assert.rejects(
    acquireSyncLock(root, 'schedule', { signal: controller.signal }),
    (error) => error === reason,
  )
  assert.equal(await acquireSyncLock(root, 'write', { waitMs: 0 }), undefined)
  const pending = acquireSyncLock(root, 'write')
  await sleep(10)
  await release()
  const next = await pending
  assert.ok(next)
  await release()
  assert.equal(await acquireSyncLock(root, 'write', { waitMs: 0 }), undefined)
  await next()
})

test(
  'process exit releases both locks even after a competing process times out',
  { timeout: 10000 },
  async (t) => {
    const root = await fixture(t)
    const child = spawn(
      process.execPath,
      [
        '--input-type=module',
        '-e',
        `
    import { acquireSyncLock } from '${import.meta.resolve('#src/sync-lock')}'
    const locks = []
    for (const kind of ['schedule', 'write']) locks.push(await acquireSyncLock(process.argv[1], kind))
    process.send(locks.every(Boolean))
    setInterval(() => locks.length, 1000)
  `,
        root,
      ],
      { stdio: ['ignore', 'ignore', 'inherit', 'ipc'] },
    )
    const exited = once(child, 'exit')
    t.after(async () => {
      if (child.exitCode === null && !child.signalCode) child.kill('SIGKILL')
      await exited
    })
    assert.deepEqual(await Promise.race([once(child, 'message'), exited]), [true, undefined])
    assert.equal(await acquireSyncLock(root, 'schedule'), undefined)
    assert.equal(await acquireSyncLock(root, 'write', { waitMs: 10 }), undefined)
    child.kill('SIGKILL')
    await exited
    for (const kind of ['schedule', 'write'] as const) {
      const release = await acquireSyncLock(root, kind, { waitMs: 0 })
      assert.ok(release)
      await release()
    }
  },
)
