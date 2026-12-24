import type { DesktopBridge } from '../shared/bridge'
import { contextBridge, ipcRenderer } from 'electron'
import { languageChannel } from '../shared/bridge'

const bridge: DesktopBridge = {
  getSystemLanguage: (...args) => ipcRenderer.invoke(languageChannel, ...args),
}

contextBridge.exposeInMainWorld('kiroku', bridge)
