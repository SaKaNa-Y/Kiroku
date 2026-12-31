import { createHash, randomUUID } from 'node:crypto'
import {
  affectedUses,
  archiveGap,
  archivedUses,
  compareArchive,
} from '@kiroku/records/archive-evidence'
import type { GitHost } from '@kiroku/records/git'
import { readSnapshot } from '@kiroku/records/sync'
import * as z from 'zod/mini'
import type { ArchiveCorrection } from '../shared/sync'
import type { ActiveCollection } from './collection'
import type { GitHubSession } from './github-session'
import type { SavedSession } from './sync-queue'

const sha = z.string().check(z.regex(/^[a-f0-9]{40}$/))
export const correction = z.strictObject({
  id: z.uuidv4(),
  projectId: z.string(),
  uuid: z.string(),
  url: z.string().check(z.regex(/^https:\/\/github\.com\/[\w-]+\/[\w.-]+\/pull\/[1-9]\d*$/)),
  at: z.int().check(z.nonnegative()),
  previous: sha,
  original: sha,
  corrected: sha,
  visibility: z.enum(['public', 'private', 'internal']),
  evidence: z.string(),
  gap: z.boolean(),
  tested: z.array(sha),
  trees: z.record(sha, z.enum(['same', 'changed'])),
})
type Correction = z.infer<typeof correction>
type Inventory = ActiveCollection['inventory']
// Match the proven uses of this delivery, independent of Markdown offsets,
// formatting, case order and whether all supporting criteria still resolve.
function fingerprint(record: Parameters<typeof archivedUses>[0], url: string) {
  const uses = (archivedUses(record) ?? [])
    .filter((row) => row.merge?.delivery === url)
    .map(({ decisionId, caseId, phase, from, tested, target, merge }) =>
      JSON.stringify([decisionId, caseId, phase, from, tested, target, merge?.mergeCommit]),
    )
    .sort()
  return createHash('sha256').update(JSON.stringify(uses)).digest('hex')
}

// Stage the references with the existing journal. A cancelled preview or a blocked
// write cannot publish an event. Only a new provider observation counts as a correction.
export function stageCorrections(
  history: Correction[] = [],
  changes: Parameters<GitHost['apply']>[2],
  verified: Parameters<GitHost['apply']>[4],
  inventory?: Inventory,
) {
  const pending: Correction[] = []
  for (const change of changes) {
    if (!change.targets.length || !change.before || !change.after) continue
    const project = inventory?.projects.find((p) => p.projectId === change.projectId)
    if (!project) continue
    const before = readSnapshot(change.before)
    const after = readSnapshot(change.after)
    if (before.kind !== 'valid' || after.kind !== 'valid') continue
    for (const url of change.targets) {
      const update = verified.get(url)
      const previous = before.targets.get(url)?.mergeCommit
      const corrected = update?.entry.mergeCommit
      if (
        !previous ||
        !corrected ||
        !update ||
        previous === corrected ||
        after.targets.get(url)?.mergeCommit !== corrected
      )
        continue
      const repo = url.slice('https://github.com/'.length).split('/pull/')[0]
      for (const record of project.records) {
        const { uuid } = record
        if (
          !uuid ||
          record.directory !== 'archive' ||
          !record.reuses.length ||
          record.diagnostics.length
        )
          continue
        const evidence = fingerprint(record, url)
        const last = history.find(
          (c) =>
            c.projectId === project.projectId &&
            c.uuid === uuid &&
            c.url === url &&
            c.evidence === evidence,
        )
        // A later correction can change the corrected value again. Never treat a
        // manually restored snapshot as a second transition in the same chain.
        if (last && last.corrected !== previous) continue
        const original = last?.original ?? previous
        const uses = affectedUses(record, url, original)
        const gap = !uses.length && archiveGap(record, url, original)
        if (!gap && !uses.length) continue
        const prefix = 'commit:' + repo + '@'
        const tested = uses.flatMap((r) =>
          r.pinned && r.tested.startsWith(prefix) ? [r.tested.slice(prefix.length)] : [],
        )
        pending.push({
          id: randomUUID(),
          projectId: project.projectId,
          uuid,
          url,
          previous,
          original,
          corrected,
          at: Date.now(),
          visibility: update.visibility,
          evidence,
          gap,
          tested: [...new Set(tested)],
          trees: {},
        })
      }
    }
  }
  return pending.length ? pending : undefined
}

function visible(session: SavedSession, event: Correction) {
  const current = session.observations[event.url]
  if (!session.state.grants.read || current?.visibility !== event.visibility) return false
  return (
    event.visibility === 'public' ||
    session.state.grants.privateSources.some((source) =>
      event.url.startsWith(source.toLowerCase() + '/pull/'),
    )
  )
}

export function presentCorrections(active: ActiveCollection, session: SavedSession) {
  const rows: ArchiveCorrection[] = []
  for (const event of session.corrections ?? []) {
    if (!visible(session, event)) continue
    const { id, projectId, uuid, url, previous, original, corrected, at, gap } = event
    const project = active.inventory.projects.find((p) => p.projectId === projectId)
    const record = project?.records.find((r) => r.uuid === uuid)
    if (!record || record.diagnostics.length || fingerprint(record, url) !== event.evidence)
      continue
    const uses = affectedUses(record, url, original)
    if (gap ? !archiveGap(record, url, original) : !uses.length) continue
    const repo = url.slice('https://github.com/'.length).split('/pull/')[0]
    const trees = new Map(
      Object.entries(event.trees).map(([oid, state]) => ['commit:' + repo + '@' + oid, state]),
    )
    const cases = compareArchive(record, uses, corrected, trees)
    rows.push({ id, uuid, url, previous, original, corrected, at, gap, cases })
  }
  return rows
}

// Read only tree IDs in the already authorized repository. No checkout, blobs,
// revision names, PR heads, redirects or caller-provided queries are involved.
const query = `query ArchiveTrees($owner: String!, $repo: String!, $tested: GitObjectID!, $corrected: GitObjectID!) {
  viewer { databaseId }
  repository(owner: $owner, name: $repo) {
    nameWithOwner visibility
    tested: object(oid: $tested) { ... on Commit { oid tree { oid } } }
    corrected: object(oid: $corrected) { ... on Commit { oid tree { oid } } }
  }
}`
const commit = z.object({ oid: sha, tree: z.object({ oid: sha }) })
const response = z.object({
  errors: z.optional(z.array(z.unknown()).check(z.maxLength(0))),
  data: z.object({
    viewer: z.object({ databaseId: z.int() }),
    repository: z.object({
      nameWithOwner: z.string(),
      visibility: z.string(),
      tested: commit,
      corrected: commit,
    }),
  }),
})

type VerifiedSession = Pick<GitHubSession, 'current' | 'account' | 'graphql'>

export async function comparePair(
  github: VerifiedSession,
  url: string,
  visibility: string,
  tested: string,
  corrected: string,
) {
  if (!github.current()) return
  const [, , , owner, repo] = url.split('/')
  const value = await github
    .graphql(query, { owner, repo, tested, corrected })
    .catch(() => undefined)
  const decoded = response.safeParse(value)
  if (!decoded.success || !github.current()) return
  const { viewer, repository } = decoded.data.data
  if (
    viewer.databaseId !== github.account.id ||
    repository.nameWithOwner.toLowerCase() !== owner + '/' + repo ||
    repository.visibility.toLowerCase() !== visibility ||
    repository.tested.oid !== tested ||
    repository.corrected.oid !== corrected
  )
    return
  return repository.tested.tree.oid === repository.corrected.tree.oid ? 'same' : 'changed'
}

export async function compareTrees(
  session: SavedSession,
  events: Correction[],
  github: VerifiedSession,
) {
  const results = new Map<string, 'same' | 'changed' | undefined>()
  for (const event of events) {
    if (!visible(session, event)) continue
    const [, , , owner, repo] = event.url.split('/')
    const { corrected } = event
    for (const tested of event.tested) {
      if (event.trees[tested]) continue
      if (!github.current()) return
      const key = [owner, repo, tested, corrected, event.visibility].join('/')
      if (!results.has(key))
        results.set(key, await comparePair(github, event.url, event.visibility, tested, corrected))
      const result = results.get(key)
      if (result && github.current() && visible(session, event)) event.trees[tested] = result
    }
  }
}
