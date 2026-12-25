import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { registerSettingsCopy } from './clipboard.mjs'
import { launch as launchApp } from './launch.mjs'

test(
  'restores normal window bounds, reader widths and preferences in one profile',
  { timeout: 30000 },
  async (t) => {
    const home = await mkdtemp(join(tmpdir(), 'kiroku-restore-'))
    const profile = join(home, 'profile')
    const start = () =>
      launchApp({
        env: { ...process.env, HOME: home, KIROKU_DATA_DIR: profile },
      })
    let app = await start()
    t.after(async () => {
      await app.close()
      await rm(home, { recursive: true, force: true })
    })
    const first = await app.firstWindow()
    await first.getByRole('heading', { name: 'Kiroku' }).waitFor()
    const readBounds = ({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].getNormalBounds()
    const initial = await app.evaluate(readBounds)
    assert.equal(initial.width, 920)
    assert.equal(initial.height, 590)
    await app.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows()[0].setBounds({ x: 70, y: 90, width: 600, height: 520 }),
    )
    const saved = await app.evaluate(readBounds)
    assert.equal(saved.width, 600)
    const panes = { sidebar: 190, results: 305, collapsed: true }
    await first.evaluate(async (layout) => {
      await window.kiroku.saveLayout(layout)
      await window.kiroku.preferences({ kind: 'set', language: 'zh-Hans' })
      await window.kiroku.preferences({ kind: 'set', appearance: 'dark' })
    }, panes)
    await app.close()
    app = await start()
    const next = await app.firstWindow()
    await next.getByRole('heading', { name: 'Kiroku' }).waitFor()
    assert.deepEqual(await app.evaluate(readBounds), saved)
    assert.deepEqual(await next.evaluate(() => window.kiroku.getLayout()), {
      status: 'ok',
      data: panes,
    })
    assert.equal(await next.locator('html').getAttribute('lang'), 'zh-Hans')
    assert.equal(await next.locator('html').getAttribute('data-theme'), 'dark')
  },
)

registerSettingsCopy(launchApp, false)
