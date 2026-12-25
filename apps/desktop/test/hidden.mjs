// Electron loads this entry only for the quiet suite. Intercept presentation
// before importing the built main process so no window can steal focus.
import { app } from 'electron'

if (process.platform === 'darwin') app.setActivationPolicy('accessory')
app.on('browser-window-created', (_event, window) => {
  window.show = () => {}
  window.webContents.setBackgroundThrottling(false)
})

await import('../out/main/index.js')
