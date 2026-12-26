import { targetResolver } from '@kiroku/github-sync'
import { collectTargets } from '@kiroku/records/targets'
import { readSnapshot } from '@kiroku/records/sync'
import type { ActiveCollection } from './collection'
import { readBoundedFile } from './source'

const resolve = targetResolver()

export async function savedStatus(active: ActiveCollection, projectId: string, recordRef: string) {
  const path = active.view.projects.find((p) => p.projectId === projectId)?.path
  if (!path) return
  const source = await readBoundedFile(active.root, path + '/github-status.json', 8 * 1024 * 1024)
  if (!source?.bytes) return
  const snapshot = readSnapshot(new TextDecoder('utf-8', { fatal: true }).decode(source.bytes))
  if (snapshot.kind !== 'valid') return
  const { targets } = collectTargets(active.inventory, resolve, true)
  return targets.flatMap(({ ref, deliveries, waits }) => {
    if (
      ![...deliveries, ...waits].some(
        (item) => item.recordRef === recordRef && item.projectId === projectId,
      )
    )
      return []
    const repo = ref.repo.owner + '/' + ref.repo.name
    const url = (
      'https://' +
      ref.instance +
      '/' +
      repo +
      '/' +
      (ref.kind === 'issue' ? 'issues' : 'pull') +
      '/' +
      ref.number
    ).toLowerCase()
    const entry = snapshot.targets.get(url)
    return entry
      ? [
          {
            repo,
            number: ref.number,
            kind: ref.kind,
            state: entry.state,
            isDraft: entry.isDraft,
            observedAt: entry.observedAt,
          },
        ]
      : []
  })
}
