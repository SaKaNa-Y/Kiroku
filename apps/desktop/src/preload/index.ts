import type { IpcRendererEvent } from 'electron'
import type { SessionHistory } from '../shared/diagnostics'
import { historyChannel, historyChanged } from '../shared/diagnostics'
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
  async sessionHistory(...args) {
    try {
      return await ipcRenderer.invoke(historyChannel, ...args)
    } catch {
      return { status: 'error', error: { code: 'IPC_FAILURE' } }
    }
  },
  onHistory(listener) {
    const forward = (_event: IpcRendererEvent, history: SessionHistory) => listener(history)
    ipcRenderer.on(historyChanged, forward)
    return () => {
      ipcRenderer.removeListener(historyChanged, forward)
    }
  },
}

contextBridge.exposeInMainWorld('kiroku', bridge)
