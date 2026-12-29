import { execFileSync } from 'node:child_process'
import { matchesGlob, relative } from 'node:path'

const ubuntuOnly = [
  'README.md',
  'CONTRIBUTING.md',
  'TESTING.md',
  '.github/ISSUE_TEMPLATE/bug_report.yml',
  '.github/ISSUE_TEMPLATE/feature_request.yml',
  '.github/pull_request_template.md',
  'GLOSSARY.md',
  'LICENSE',
  'AGENTS.md',
  '.vscode/**',
  '.githooks/**',
  'packages/{github-sync,records}/test/*.test.ts',
  'packages/github-sync/test/types.ts',
  'apps/desktop/test/profile.test.mjs',
]

// Use the same Vitest project as test:portable. A deleted suite has no entry.
function portableSuites() {
  const files = execFileSync(
    'pnpm',
    [
      'exec',
      'vp',
      'test',
      'list',
      'apps/desktop/src',
      '--project',
      'portable',
      '--filesOnly',
      '--json',
    ],
    { encoding: 'utf8' },
  )
  return parseSuites(files)
}

export function parseSuites(files) {
  const portable = new Set(
    JSON.parse(files)
      .filter(({ projectName }) => projectName === 'portable')
      .map(({ file }) => relative(process.cwd(), file)),
  )
  if (!portable.size) throw new Error('No portable suites found')
  return portable
}

export function needsMacOS(paths, portable) {
  return paths.some(
    (path) => !ubuntuOnly.some((pattern) => matchesGlob(path, pattern)) && !portable.has(path),
  )
}

if (import.meta.main) {
  let macos
  try {
    // Include both sides of a rename, even when the destination runs on Ubuntu.
    const diff = execFileSync(
      'git',
      ['diff', '--no-renames', '--name-only', '-z', process.env.BASE, 'HEAD', '--'],
      { encoding: 'utf8' },
    )
    macos = needsMacOS(diff.split('\0').filter(Boolean), portableSuites())
  } catch {
    console.warn('Could not determine the changed paths or portable suites. Running macOS checks.')
  }
  console.log(`macos=${macos ?? true}`)
  console.log(`fallback=${macos === undefined}`)
}
