import './calendar.mjs'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { registerSettingsCopy, registerEvidenceCopy } from './clipboard.mjs'
import { launchNative } from './launch.mjs'

// Never replace a developer's clipboard. Only the disposable runner exercises
// real writes and the denial of writes without user activation.
if (process.env.GITHUB_ACTIONS === 'true' && process.env.RUNNER_ENVIRONMENT === 'github-hosted') {
  registerEvidenceCopy(launchNative, true)
  registerSettingsCopy(launchNative, true)
}

async function fullScreen(app, action) {
  return app.evaluate(async ({ BrowserWindow }, action) => {
    const window = BrowserWindow.getAllWindows()[0]
    const enter = action !== 'leave'
    if (action !== 'restore' || !window.isFullScreen()) {
      await new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('Full screen transition timed out')), 8000)
        window.once(enter ? 'enter-full-screen' : 'leave-full-screen', () => {
          clearTimeout(timer)
          resolve()
        })
        if (action !== 'restore') window.setFullScreen(enter)
      })
    }
    return window.isFullScreen()
  }, action)
}

test(
  'restores full screen and returns to the original normal bounds',
  { timeout: 40000 },
  async (t) => {
    const home = await mkdtemp(join(tmpdir(), 'kiroku-fullscreen-'))
    const start = () =>
      launchNative({ env: { ...process.env, HOME: home, KIROKU_DATA_DIR: join(home, 'profile') } })
    const bounds = ({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].getNormalBounds()
    t.after(() => rm(home, { recursive: true, force: true }))
    const first = await start()
    let normal
    try {
      normal = await first.evaluate(bounds)
      assert.equal(await fullScreen(first, 'enter'), true)
    } finally {
      await first.close()
    }
    const next = await start()
    try {
      assert.equal(await fullScreen(next, 'restore'), true)
      assert.equal(await fullScreen(next, 'leave'), false)
      assert.deepEqual(await next.evaluate(bounds), normal)
    } finally {
      await next.close()
    }
  },
)
