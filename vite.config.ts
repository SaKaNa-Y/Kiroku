import { codeLanguages } from './apps/desktop/code-languages'
import { builtinModules } from 'node:module'
import { defineConfig } from 'vite-plus'

const ignored = [
  'docs/**',
  'examples/records/**',
  'pnpm-lock.yaml',
  'skills-lock.json',
  '**/out/**',
  '.agents/**',
]
const nodeModules = [...builtinModules, 'node:*', 'electron', 'electron/*', '@kiroku/github-sync']
const views = ['react', 'react/*', 'react-dom', 'react-dom/*', '@base-ui/*', '**/renderer/**']
const host = ['**/main', '**/main/**', '**/preload', '**/preload/**']

function restrict(files: string[], patterns: string[]) {
  return {
    files,
    rules: {
      'no-restricted-imports': ['error', { patterns }] satisfies ['error', { patterns: string[] }],
    },
  }
}

export default defineConfig({
  define: codeLanguages,
  fmt: {
    ignorePatterns: ignored,
    singleQuote: true,
    semi: false,
  },
  lint: {
    ignorePatterns: ignored,
    options: { typeAware: false, typeCheck: false },
    plugins: ['typescript', 'react'],
    jsPlugins: [{ name: 'unocss', specifier: '@unocss/eslint-plugin' }],
    rules: { 'react/rules-of-hooks': 'error', 'unocss/order': 'error' },
    overrides: [
      restrict(['apps/desktop/src/renderer/**/*.{ts,tsx}'], [...nodeModules, ...host]),
      restrict(['apps/desktop/src/main/**/*.ts'], [...views, '**/preload/**']),
      restrict(
        ['apps/desktop/src/preload/**/*.ts'],
        [...views, '**/main/**', '@kiroku/github-sync'],
      ),
      restrict(['apps/desktop/src/shared/**/*.{ts,tsx}'], [...nodeModules, ...views, ...host]),
      restrict(
        ['packages/github-sync/src/**/*.{ts,tsx}'],
        [...views, 'electron', 'electron/*', '**/desktop/**'],
      ),
    ],
  },
  staged: {
    '*.{ts,tsx,mjs}': ['vp fmt --check', 'vp lint --deny-warnings'],
    // A commit can consist entirely of ignored Markdown fixtures or lockfiles.
    '*.{html,css,json,md,yaml,yml}': 'vp fmt --check --no-error-on-unmatched-pattern',
  },
})
