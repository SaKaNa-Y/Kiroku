import { spawnSync } from 'node:child_process'

function cell(value) {
  if (typeof value !== 'string' || !value || /[|`\r\n]/.test(value)) {
    throw new Error('Invalid name or version in pnpm output')
  }
  return `\`${value}\``
}

export function report(status, stdout) {
  if (!stdout?.trim()) throw new Error('pnpm outdated returned no report')
  const data = JSON.parse(stdout)
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    throw new Error('Expected a dependency map from pnpm')
  }

  // pnpm exits with 1 both for available updates and for registry errors.
  const updates = Object.entries(data)
  if (status !== (updates.length ? 1 : 0)) throw new Error('Could not check for updates')
  if (!updates.length) return 'pnpm reported no available updates.'

  const rows = updates.map(([name, { current, latest, dependencyType }]) => {
    const kind = dependencyType === 'githubAction' ? 'GitHub Action' : 'Package'
    return `| ${cell(name)} | ${kind} | ${cell(current)} | ${cell(latest)} |`
  })
  return [
    '### Available updates',
    '',
    'Review compatibility before upgrading. The dependencies job checks for known vulnerabilities.',
    '',
    '| Name | Kind | Current | Latest |',
    '| --- | --- | --- | --- |',
    ...rows,
  ].join('\n')
}

if (import.meta.main) {
  const args = ['--recursive', 'outdated', '--include-github-actions', '--format', 'json']
  const result = spawnSync('pnpm', args, { encoding: 'utf8' })
  try {
    if (result.error) throw result.error
    console.log(report(result.status, result.stdout))
  } catch {
    // Registry errors can include local paths and private registry URLs.
    const reason = result.stderr?.includes('ERR_PNPM_OUTDATED_REGISTRY_ERROR')
      ? 'The registry check failed.'
      : 'pnpm did not return a valid update report.'
    console.error(`${reason} Run pnpm ${args.join(' ')} locally for details.`)
    process.exitCode = 1
  }
}
