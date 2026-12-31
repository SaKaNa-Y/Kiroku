import { codeLanguages } from './code-languages'
import { resolve } from 'node:path'
import react from '@vitejs/plugin-react'
import { defineConfig } from 'electron-vite'
import UnoCSS from 'unocss/vite'

export default defineConfig({
  main: {
    build: {
      externalizeDeps: {
        exclude: ['@kiroku/github-sync', '@kiroku/notification-rules', '@kiroku/records'],
      },
    },
  },
  preload: {
    build: {
      externalizeDeps: false,
      rolldownOptions: {
        output: { format: 'cjs', entryFileNames: 'index.cjs' },
      },
    },
  },
  renderer: {
    define: codeLanguages,
    worker: { format: 'es' },
    server: { host: '127.0.0.1' },
    plugins: [
      react(),
      UnoCSS({ configFile: resolve(import.meta.dirname, 'uno.config.ts') }),
      {
        name: 'kiroku-react-refresh',
        apply: 'serve',
        // Vite injects the React refresh preamble as an inline module in development.
        transformIndexHtml: (html) =>
          html.replace(
            "script-src 'self'",
            "script-src 'self' 'unsafe-inline'; connect-src 'self' ws://127.0.0.1:*",
          ),
      },
    ],
  },
})
