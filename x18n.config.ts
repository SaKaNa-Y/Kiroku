import { defineConfig } from '@x18n/cli'

export default defineConfig({
  sourceLocale: 'en',
  presets: ['react-i18next'],
  resources: [{ pattern: 'apps/desktop/src/renderer/src/locales/{locale}.json' }],
  usage: { include: ['apps/desktop/src/**/*.{ts,tsx}'] },
  checks: {
    'x18n:required-locales': ['error', { locales: ['en', 'zh-Hans'] }],
    'missing-translation': 'error',
    'empty-translation': 'error',
    'param-mismatch': 'error',
  },
})
