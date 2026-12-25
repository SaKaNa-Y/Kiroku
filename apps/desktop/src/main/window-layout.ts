import type { BrowserWindow } from 'electron'
import type { LayoutStore } from './layout'
import { layoutChannel } from '../shared/bridge'

export function trackLayout(window: BrowserWindow, entry: string, store: LayoutStore) {
  const contents = window.webContents
  contents.ipc.handle(layoutChannel, (event, ...args) => {
    const frame = event.senderFrame
    if (frame && !frame.detached && frame === contents.mainFrame && frame.url === entry) {
      if (args.length === 1 && args[0] === 'read') return store.panes
      if (args.length === 2 && args[0] === 'save') return store.savePanes(args[1])
    }
    throw new Error('Invalid layout request')
  })
  let timer: ReturnType<typeof setTimeout> | undefined
  const save = () => {
    clearTimeout(timer)
    if (window.isDestroyed()) return
    void store.saveWindow(window.getNormalBounds(), window.isFullScreen()).catch(() => {})
  }
  const defer = () => {
    clearTimeout(timer)
    timer = setTimeout(save, 180)
  }
  window.on('move', defer)
  window.on('resize', defer)
  window.on('enter-full-screen', save)
  window.on('leave-full-screen', save)
  window.on('close', save)
  return save
}
