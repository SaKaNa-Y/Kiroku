import type { LanguageResult } from '../shared/bridge'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import process from 'node:process'
import { pathToFileURL } from 'node:url'
import '@kiroku/github-sync'
import { CollectionWatch } from './watch'
import { channels } from '../shared/bridge'
import { app, powerMonitor, BrowserWindow, dialog, session } from 'electron'
import { languageChannel } from '../shared/bridge'
import { resolveLanguage } from '../shared/language'
import { registerImports } from './ipc'
import { ParserWorker } from './parser-worker'
import { profilePath } from './profile'
import workerEntry from './worker?modulePath'
import { Workspace } from './workspace'

const dev = !app.isPackaged && import.meta.env.DEV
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

const entry = dev
  ? new URL(process.env.ELECTRON_RENDERER_URL ?? '')
  : pathToFileURL(join(import.meta.dirname, '../renderer/index.html'))

if (dev && (entry.protocol !== 'http:' || entry.hostname !== '127.0.0.1'))
  throw new Error('Expected a local renderer server')

function createWindow() {
  const window = new BrowserWindow({
    title: 'Kiroku',
    width: 920,
    height: 590,
    minWidth: 640,
    minHeight: 480,
    show: false,
    webPreferences: {
      preload: join(import.meta.dirname, '../preload/index.cjs'),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
    },
  })

  const contents = window.webContents
  const parser = new ParserWorker(workerEntry)
  const workspace = new Workspace(
    (batch) => parser.parse(batch),
    (text, fragment) => parser.locate(text, fragment),
  )
  workspace.watch = new CollectionWatch((viewId, failed) => {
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
  registerImports(contents, entry.href, workspace, async () => {
    const result = await dialog.showOpenDialog(window, { properties: ['openDirectory'] })
    return result.canceled ? undefined : result.filePaths[0]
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

  window.once('ready-to-show', () => window.show())
  void window.loadURL(entry.href)
}

app.whenReady().then(() => {
  const browser = session.defaultSession
  browser.setPermissionCheckHandler(() => false)
  browser.setPermissionRequestHandler((_contents, _permission, callback) => callback(false))
  const assets = new URL('.', entry).href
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
