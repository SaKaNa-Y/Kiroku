// Record completion before Playwright can miss the startup transition.
import { app } from 'electron'

app.on('browser-window-created', (_event, window) => {
  window.once('enter-full-screen', () => {
    window.completedFullScreenEntry = true
  })
})

await import('../out/main/index.js')
