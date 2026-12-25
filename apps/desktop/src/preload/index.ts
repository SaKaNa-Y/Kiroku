import type { DesktopBridge } from '../shared/bridge'
import { contextBridge, ipcRenderer } from 'electron'
import { languageChannel, layoutChannel } from '../shared/bridge'
import { preferenceBridge } from './preferences'
import { importBridge } from './imports'

async function layout(...args: unknown[]) {
  try {
    return await ipcRenderer.invoke(layoutChannel, ...args)
  } catch {
    return { status: 'error', error: { code: 'IPC_FAILURE' } }
  }
}

const bridge: DesktopBridge = {
  getSystemLanguage: (...args) => ipcRenderer.invoke(languageChannel, ...args),
  getLayout: (...args) => layout({ kind: 'read' }, ...args),
  saveLayout: (panes, ...extra) => layout({ kind: 'save', panes }, ...extra),
  ...importBridge(ipcRenderer),
  ...preferenceBridge(ipcRenderer),
}

contextBridge.exposeInMainWorld('kiroku', bridge)
