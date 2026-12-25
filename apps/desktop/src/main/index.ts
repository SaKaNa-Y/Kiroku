import type { LanguageResult } from '../shared/bridge'
import { homedir } from 'node:os'
import { Calendar } from './calendar'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import process from 'node:process'
import { pathToFileURL } from 'node:url'
import '@kiroku/github-sync'
import { CollectionWatch } from './watch'
import { channels } from '../shared/bridge'
import { app, screen, powerMonitor, BrowserWindow, dialog, session, shell } from 'electron'
import { languageChannel } from '../shared/bridge'
import { resolveLanguage } from '../shared/language'
import { Diagnostics } from './diagnostics'
import { Connections } from './connections'
import { registerImports } from './ipc'
import { ParseCache } from './parse-cache'
import { ParserWorker } from './parser-worker'
import { fitWindow, minimum, LayoutStore } from './layout'
import { trackLayout } from './window-layout'
import { Preferences } from './preferences'
import { registerPreferences } from './preference-ipc'
import { profilePath } from './profile'
import workerEntry from './worker?modulePath'
import { Workspace } from './workspace'

const dev = !app.isPackaged && import.meta.env.DEV
// Only the unpackaged test build with its own profile can suppress native windows.
const hiddenTest =
  !app.isPackaged && !dev && !!process.env.KIROKU_DATA_DIR && process.env.KIROKU_E2E_HIDDEN === '1'
if (hiddenTest && process.platform === 'darwin') app.setActivationPolicy('accessory')
const profile = profilePath(
  app.getPath('appData'),
  app.isPackaged,
  dev,
  process.env.KIROKU_DATA_DIR,
)
mkdirSync(profile, { recursive: true })
app.setPath('userData', profile)
app.setPath('sessionData', profile)
app.setPath('crashDumps', join(profile, 'Crashpad'))
app.setAppLogsPath(join(profile, 'Logs'))

const layout = new LayoutStore(profile)
let saveWindow: (() => void) | undefined
const preferences = new Preferences(profile)
const diagnostics = new Diagnostics(app.getVersion())
preferences.subscribe(({ problem }) => {
  if (problem)
    diagnostics.record(
      (
        {
          damaged: 'DAMAGED_PREFERENCES',
          denied: 'PREFERENCES_DENIED',
          newer: 'NEWER_PREFERENCES',
          write: 'SAVE_FAILED',
        } as const
      )[problem],
    )
})
const connections = new Connections(profile)
const entry = dev
  ? new URL(process.env.ELECTRON_RENDERER_URL ?? '')
  : pathToFileURL(join(import.meta.dirname, '../renderer/index.html'))

if (dev && (entry.protocol !== 'http:' || entry.hostname !== '127.0.0.1'))
  throw new Error('Expected a local renderer server')

const readers = new WeakSet<Electron.WebContents>()

async function hasActivation(contents: Electron.WebContents) {
  if (!readers.has(contents) || contents.isDestroyed() || !contents.isFocused()) return false
  const frame = contents.mainFrame
  if (frame.detached || frame.url !== entry.href) return false
  // Read Chromium's transient activation without using the page's JS globals.
  const active = await contents.executeJavaScriptInIsolatedWorld(1001, [
    { code: 'navigator.userActivation.isActive' },
  ])
  return (
    active === true &&
    !contents.isDestroyed() &&
    contents.isFocused() &&
    !frame.detached &&
    contents.mainFrame === frame &&
    frame.url === entry.href
  )
}

function createWindow() {
  const saved = layout.window
  const bounds = saved
    ? fitWindow(saved.bounds, screen.getDisplayMatching(saved.bounds).workArea)
    : { width: 920, height: 590 }
  const window = new BrowserWindow({
    title: 'Kiroku',
    ...bounds,
    ...minimum,
    show: false,
    webPreferences: {
      backgroundThrottling: !hiddenTest,
      preload: join(import.meta.dirname, '../preload/index.cjs'),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
    },
  })

  const contents = window.webContents
  saveWindow = trackLayout(window, entry.href, layout)
  readers.add(contents)
  diagnostics.register(contents, entry.href)
  registerPreferences(contents, entry.href, preferences)
  const parser = new ParserWorker(workerEntry)
  const cache = new ParseCache(profile, parser, connections, () => {
    diagnostics.record('CACHE_REBUILT')
    if (contents.isDestroyed()) return
    const frame = contents.mainFrame
    if (!frame.detached && frame.url === entry.href) frame.send(channels.cacheRebuilt)
  })
  void cache.cleanup()
  const workspace = new Workspace(
    (batch) => parser.parse(batch),
    (text, fragment) => parser.locate(text, fragment),
    connections,
    cache,
    (text, preview) => parser.links(text, preview),
    { reveal: (path) => shell.showItemInFolder(path), open: (url) => shell.openExternal(url) },
  )
  const choose = async () => {
    const result = await dialog.showOpenDialog(window, { properties: ['openDirectory'] })
    return result.canceled ? undefined : result.filePaths[0]
  }
  registerImports(
    contents,
    entry.href,
    workspace,
    choose,
    async (previous, next, language) => {
      const chinese = language === 'zh-Hans'
      const result = await dialog.showMessageBox(window, {
        type: 'question',
        message: chinese
          ? '将集合连接到所选文件夹？'
          : 'Connect this collection to the selected folder?',
        detail: chinese
          ? `原位置：${previous}\n所选位置：${next}`
          : `Previous folder: ${previous}\nSelected folder: ${next}`,
        buttons: chinese ? ['取消', '使用此文件夹'] : ['Cancel', 'Use this folder'],
        defaultId: 0,
        cancelId: 0,
      })
      return result.response === 1
    },
    diagnostics,
    new Calendar(workspace, connections, homedir(), choose, (path) => shell.showItemInFolder(path)),
    () => hasActivation(contents),
  )
  workspace.watch = new CollectionWatch((viewId, failed) => {
    if (failed) diagnostics.record('WATCH_FAILED')
    if (contents.isDestroyed()) return
    const frame = contents.mainFrame
    if (frame.detached || frame.url !== entry.href) return
    if (failed === undefined) frame.send(channels.changed, { viewId })
    else frame.send(channels.watchStatus, { viewId, failed })
  })
  const resume = () => workspace.watch?.changed()
  powerMonitor.on('resume', resume)
  contents.once('destroyed', () => {
    powerMonitor.off('resume', resume)
  })
  contents.once('destroyed', () => {
    void workspace.watch?.close().then(() => parser.close())
  })
  contents.setWindowOpenHandler(() => ({ action: 'deny' }))
  contents.on('will-navigate', (event) => event.preventDefault())
  contents.on('will-redirect', (event) => event.preventDefault())
  contents.ipc.handle(languageChannel, (event, ...args): LanguageResult => {
    if (
      event.senderFrame !== contents.mainFrame ||
      event.senderFrame.url !== entry.href ||
      args.length !== 0
    )
      return { ok: false, error: 'invalid-request' }

    return { ok: true, data: resolveLanguage(app.getPreferredSystemLanguages(), app.getLocale()) }
  })

  window.once('ready-to-show', () => {
    if (hiddenTest) return
    window.show()
    if (saved?.fullScreen) window.setFullScreen(true)
  })
  void window.loadURL(entry.href)
}

if (!app.requestSingleInstanceLock()) app.quit()
else
  app.whenReady().then(async () => {
    await layout.load()
    app.once('before-quit', (event) => {
      event.preventDefault()
      saveWindow?.()
      void Promise.all([connections.drain(), preferences.drain(), layout.drain()]).then(() =>
        app.quit(),
      )
    })
    const browser = session.defaultSession
    browser.setPermissionCheckHandler(() => false)
    browser.setPermissionRequestHandler((contents, permission, callback, details) => {
      if (
        permission !== 'clipboard-sanitized-write' ||
        !details.isMainFrame ||
        details.requestingUrl !== entry.href
      ) {
        callback(false)
        return
      }
      void hasActivation(contents).then(callback, () => callback(false))
    })
    const assets = new URL('.', entry).href
    // A module worker has its own script policy. Only its entry needs WASM.
    browser.webRequest.onHeadersReceived(({ url, responseHeaders }, callback) => {
      const path = url.slice(assets.length).split('?')[0]
      if (url.startsWith(assets) && /^(.+\/)?highlight\.worker(-[\w-]+)?\.(js|ts)$/.test(path)) {
        callback({
          responseHeaders: {
            ...responseHeaders,
            'Content-Security-Policy': ["default-src 'none'; script-src 'self' 'wasm-unsafe-eval'"],
          },
        })
      } else callback({})
    })
    browser.webRequest.onBeforeRequest(({ url }, callback) => {
      const allowed =
        url.startsWith(assets) ||
        url.startsWith('data:') ||
        (dev && url.startsWith(`ws://${entry.host}/`))
      callback({ cancel: !allowed })
    })

    createWindow()
    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow()
    })
  })

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})
