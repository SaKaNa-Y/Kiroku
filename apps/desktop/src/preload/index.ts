import type { DesktopBridge } from '../shared/bridge'
import { contextBridge, ipcRenderer } from 'electron'
import { languageChannel } from '../shared/bridge'
import { importBridge } from './imports'

const bridge: DesktopBridge = {
  getSystemLanguage: (...args) => ipcRenderer.invoke(languageChannel, ...args),
  ...importBridge(ipcRenderer),
}

contextBridge.exposeInMainWorld('kiroku', bridge)
