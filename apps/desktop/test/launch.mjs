import { isAbsolute } from 'node:path'
import electron from 'electron'
import { _electron } from 'playwright-core'

export const headed = process.env.KIROKU_E2E_HEADED === '1'

export function launch({ env }) {
  return start(env, headed)
}

export function launchNative({ env }) {
  return start(env, true)
}

async function start(env, visible) {
  if (!isAbsolute(env.KIROKU_DATA_DIR ?? '') || !isAbsolute(env.HOME ?? ''))
    throw new Error('E2E requires an isolated profile and home')
  const app = await _electron.launch({
    executablePath: electron,
    args: [visible ? 'test/native-entry.mjs' : 'test/hidden.mjs'],
    env,
  })
  try {
    await app.firstWindow({ timeout: 8000 })
    await app.evaluate(async ({ BrowserWindow }, visible) => {
      const win = BrowserWindow.getAllWindows()[0]
      if (visible && !win.isVisible()) {
        await new Promise((resolve, reject) => {
          const timer = setTimeout(() => reject(new Error('The app did not show its window')), 8000)
          win.once('show', () => {
            clearTimeout(timer)
            resolve()
          })
        })
      }
      if (win.isVisible() !== visible) throw new Error('Unexpected Electron window visibility')
    }, visible)
    return app
  } catch (error) {
    await app.close()
    throw error
  }
}

// The initial recheck can replace rows and disable the next menu action mid-click.
export async function openAndRecheck(open) {
  const recheck = await open.evaluateHandle(() => {
    const state = { done: false }
    let first
    const unsubscribe = window.kiroku.onWatchStatus(({ viewId, failed }) => {
      if (failed) return
      first ??= viewId
      if (viewId === first) return
      unsubscribe()
      state.done = true
    })
    return state
  })
  try {
    await open.click()
    await open.page().waitForFunction((state) => state.done, recheck)
  } finally {
    await recheck.dispose()
  }
}
