import type { TargetRef } from '@kiroku/github-sync'
import type { Location } from '#src/facts'
import type { resolveInventory } from '#src/inventory'

interface Origin {
  projectId: string
  recordRef: string
  at: Location
}

interface Target {
  ref: TargetRef
  deliveries: (Origin & { role: string })[]
  waits: Origin[]
}

function key(ref: TargetRef) {
  return [ref.instance, ref.repo.owner, ref.repo.name, ref.kind, ref.number].join('/')
}

// A thread resolver also accepts links to individual commits and comments.
// Keep the record's object identity before applying the connection's host filter.
function threadLink(value: string, condition = false) {
  const url = URL.parse(value)
  if (!url || !['http:', 'https:'].includes(url.protocol) || url.username || url.password) return
  const match =
    /^\/([a-z0-9_-]+)\/([a-z0-9_.-]+)\/(pull|issues)\/([1-9][0-9]*)(?:\/(files|changes|checks|commits))?\/?$/i.exec(
      url.pathname,
    )
  if (!match) return
  const [, owner, repo, kind, number, tab] = match
  const pull = kind.toLowerCase() === 'pull'
  if ((!pull && tab) || (condition && (!pull || url.hash))) return
  // Records v1 accepts HTTP links. Resolve only the HTTPS form offline.
  url.protocol = 'https:'
  const id = [url.host, owner.toLowerCase(), repo.toLowerCase(), number].join('/')
  return { id, pull, url: url.href }
}

/**
 * Call once per authorized access scope. Supply the offline targetResolver
 * and only confirmed GitHub merges saved for this same scope.
 * A manual round uses all targets. Background checks use those with waits.
 */
export function selectGitHubTargets(
  inventory: ReturnType<typeof resolveInventory>,
  resolve: (url: string) => TargetRef | null,
  confirmedMerges: readonly TargetRef[] = [],
) {
  return collectTargets(inventory, resolve, false, confirmedMerges)
}

export function collectTargets(
  inventory: ReturnType<typeof resolveInventory>,
  resolve: (url: string) => TargetRef | null,
  includeArchives: boolean,
  confirmedMerges: readonly TargetRef[] = [],
) {
  const merged = new Set(confirmedMerges.filter((ref) => ref.kind === 'pull_request').map(key))
  const targets = new Map<string, Target>()
  const unresolved: (Origin & {
    reason: 'missing-fix' | 'ambiguous-fixes' | 'unavailable-target'
  })[] = []
  function include(ref: TargetRef) {
    const id = key(ref)
    if (merged.has(id)) return
    let target = targets.get(id)
    if (!target) {
      target = { ref, deliveries: [], waits: [] }
      targets.set(id, target)
    }
    return target
  }

  for (const { projectId, records } of inventory.projects) {
    for (const record of records) {
      if (!includeArchives && record.directory === 'archive') continue
      const origin = { projectId, recordRef: record.recordRef }
      const fixes = new Map<string, TargetRef | null>()
      for (const { target, role, at } of record.deliveries) {
        if (!target || !role) continue
        const link = threadLink(target.url)
        if (!link) continue
        const ref = resolve(link.url)
        if (role === 'fix' && link.pull) fixes.set(link.id, ref)
        if (ref) include(ref)?.deliveries.push({ ...origin, at, role })
        else if (includeArchives) unresolved.push({ ...origin, at, reason: 'unavailable-target' })
      }
      for (const action of record.nextActions) {
        if (action.when !== 'after-merge') continue
        const wait = { ...origin, at: action.at }
        const required = new Map<string, TargetRef | null>()
        for (const citation of action.links) {
          const link = threadLink(citation.url, true)
          if (link) required.set(link.id, resolve(link.url))
        }
        if (fixes.size === 1) {
          for (const [id, ref] of fixes) required.set(id, ref)
        } else if (!required.size) {
          unresolved.push({ ...wait, reason: fixes.size ? 'ambiguous-fixes' : 'missing-fix' })
        }
        if ([...required.values()].includes(null))
          unresolved.push({ ...wait, reason: 'unavailable-target' })
        for (const ref of required.values()) {
          if (ref?.kind === 'pull_request') include(ref)?.waits.push(wait)
        }
      }
    }
  }
  return { targets: [...targets.values()], unresolved }
}
