import { mkdtemp, rm, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { it, expect, onTestFinished } from 'vitest'
import { LayoutStore, fitWindow } from './layout'

async function profile() {
  const dir = await mkdtemp(join(tmpdir(), 'kiroku-layout-'))
  onTestFinished(() => rm(dir, { recursive: true, force: true }))
  return dir
}
it('keeps the title bar reachable when the saved monitor is gone', () => {
  const work = { x: -1200, y: 28, width: 1200, height: 780 }
  expect(fitWindow({ x: 1400, y: -550, width: 920, height: 900 }, work)).toEqual({
    x: -920,
    y: 28,
    width: 920,
    height: 780,
  })
  expect(fitWindow({ x: -1080, y: 50, width: 880, height: 540 }, work)).toEqual({
    x: -1080,
    y: 50,
    width: 880,
    height: 540,
  })
})
it('keeps explicit pane sizes through simultaneous window updates and rejects unknown fields', async () => {
  const dir = await profile()
  const store = new LayoutStore(dir)
  await store.load()
  const bounds = { x: 42, y: 80, width: 600, height: 520 }
  const panes = { sidebar: 202, results: 300, collapsed: true }
  await Promise.all([store.savePanes(panes), store.saveWindow(bounds, true)])
  expect(() => store.savePanes({ ...panes, sidebar: 0 })).toThrow()
  const extra = { ...panes, selection: 'private' }
  expect(() => store.savePanes(extra)).toThrow()
  const restored = new LayoutStore(dir)
  await restored.load()
  expect(restored.panes).toEqual(panes)
  expect(restored.window).toEqual({ bounds, fullScreen: true })
})
it.each(['{', '{"version":2}'])(
  'starts with defaults and preserves unrecognized layout %s',
  async (text) => {
    const dir = await profile()
    const path = join(dir, 'layout.json')
    await writeFile(path, text)
    const store = new LayoutStore(dir)
    await store.load()
    expect(store.window).toBeUndefined()
    expect(store.panes).toEqual({ sidebar: 160, results: 250, collapsed: false })
    await store.saveWindow({ x: 50, y: 50, width: 900, height: 550 }, false)
    expect(await readFile(path, 'utf8')).toBe(text)
  },
)

it('returns bounded layout errors for invalid requests and failed writes', async () => {
  const store = new LayoutStore(join(await profile(), 'missing'))
  expect(await store.handle({ kind: 'save', panes: { ...store.panes, sidebar: 0 } })).toEqual({
    status: 'error',
    error: { code: 'INVALID_REQUEST' },
  })
  expect(await store.handle({ kind: 'read' }, 'extra')).toMatchObject({
    error: { code: 'INVALID_REQUEST' },
  })
  expect(await store.handle({ kind: 'save', panes: { ...store.panes, sidebar: 200 } })).toEqual({
    status: 'error',
    error: { code: 'INTERNAL' },
  })
  expect(await store.handle({ kind: 'read' })).toMatchObject({
    status: 'ok',
    data: { sidebar: 160 },
  })
})
