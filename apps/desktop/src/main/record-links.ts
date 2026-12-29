import { targetResolver, targetUrl } from '@kiroku/github-sync'
import { collectTargets } from '@kiroku/records/targets'
import type { ActiveCollection } from './collection'
import type { RecordLink } from '../shared/bridge'

// Reuse explicit deliveries and merge conditions, including archived records
// and completed merges. A link in prose creates no relation.
export function recordLinks(inventory: ActiveCollection['inventory']) {
  const records = new Map(
    inventory.projects.flatMap((p) => p.records.map((r) => [r.recordRef, r] as const)),
  )
  const links: RecordLink[] = []
  const { targets, unresolved } = collectTargets(inventory, targetResolver(), true)
  for (const { ref, deliveries, waits } of targets) {
    const seen = new Map<string, RecordLink>()
    for (const { projectId, recordRef, at, role } of [
      ...deliveries,
      ...waits.map((wait) => ({ ...wait, role: 'wait' })),
    ]) {
      const record = records.get(recordRef)
      if (!record) continue
      let link = seen.get(recordRef)
      if (!link) {
        link = {
          projectId,
          recordRef,
          uuid: record.uuid,
          number: record.number,
          title: record.title,
          archived: record.directory === 'archive',
          repo: ref.repo.owner + '/' + ref.repo.name,
          target: Number(ref.number),
          url: targetUrl(ref),
          pull: ref.kind === 'pull_request',
          roles: [],
        }
        seen.set(recordRef, link)
        links.push(link)
      }
      link.roles.push({ role, line: at.line })
    }
  }
  return {
    recordLinks: links,
    unresolvedTargets: unresolved.map(({ recordRef, at, reason }) => ({
      recordRef,
      line: at.line,
      reason,
    })),
  }
}
