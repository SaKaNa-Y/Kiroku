import type { DesktopBridge } from '../shared/bridge'
import { contextBridge, ipcRenderer } from 'electron'
import { languageChannel, layoutChannel } from '../shared/bridge'
import { preferenceBridge } from './preferences'
import { importBridge } from './imports'

const bridge: DesktopBridge = {
  getSystemLanguage: (...args) => ipcRenderer.invoke(languageChannel, ...args),
  getLayout: () => ipcRenderer.invoke(layoutChannel, 'read'),
  saveLayout: (layout) => ipcRenderer.invoke(layoutChannel, 'save', layout),
  ...importBridge(ipcRenderer),
  ...preferenceBridge(ipcRenderer),
}

contextBridge.exposeInMainWorld('kiroku', bridge)
