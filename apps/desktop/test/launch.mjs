import electron from 'electron'
import { _electron } from 'playwright-core'

export const headed = process.env.GITHUB_ACTIONS === 'true' || process.env.KIROKU_E2E_HEADED === '1'

export async function launch({ env }) {
  if (!env.KIROKU_DATA_DIR || !env.HOME)
    throw new Error('E2E requires an isolated profile and home')
  const app = await _electron.launch({
    executablePath: electron,
    args: ['.'],
    env: { ...env, KIROKU_E2E_HIDDEN: headed ? '0' : '1' },
  })
  if (!headed) {
    try {
      await app.firstWindow()
      const visible = await app.evaluate(({ BrowserWindow }) =>
        BrowserWindow.getAllWindows().some((win) => win.isVisible()),
      )
      if (visible) throw new Error('Unexpected visible window in quiet mode')
    } catch (error) {
      await app.close()
      throw error
    }
  }
  return app
}
