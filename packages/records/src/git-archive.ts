import { createHash } from 'node:crypto'
import { targetResolver, targetUrl } from '@kiroku/github-sync'
import { readCollection } from '#src/collection'
import { planArchive, type ArchiveInput, type ArchivePlan } from '#src/archive-plan'
import { integratedReuse } from '#src/archive-evidence'
import { evaluateRecord, type EligibilityEvidence } from '#src/eligibility'
import { readBlobs } from '#src/git-blobs'
import { gitSource } from '#src/git-source'
import { commitSnapshots, recordsGit, repository, SyncBaseChanged } from '#src/git-transaction'
import { validProjectPath } from '#src/declaration'
import { readSnapshot, type SnapshotEntry } from '#src/snapshot'

export interface ArchiveHost {
  /** The caller can stop waiting before mutation. Authorization remains mandatory throughout. */
  caller?: AbortSignal
  waitMs?: number
  root: string
  sourceId: string
  revision: string
  branch: string
  observed: ReadonlyMap<string, SnapshotEntry>
  unverified: ReadonlySet<string>
  sameTree?(url: string, tested: string, merged: string): Promise<boolean>
  on: string
  skipped(path: string, reason: 'revision' | 'cases' | 'snapshot', cases?: string[]): void
  authorize(): Promise<void>
  check(files: ReadonlyMap<string, string>, plan: ArchivePlan, applied: boolean): Promise<void>
  apply(plan: ArchivePlan, commit: string, branch: string): Promise<void>
}

function digest(bytes: Buffer | string) {
  return createHash('sha256').update(bytes).digest('hex')
}

// A single verified public fix identifies the integrated target. Only an explicit
// case mapping with a pinned pass can request a read-only tree comparison.
export async function archiveVerified(host: ArchiveHost) {
  for (let attempt = 1; ; attempt++) {
    host.caller?.throwIfAborted()
    const skipped: Parameters<ArchiveHost['skipped']>[] = []
    try {
      const result = await archiveAttempt(host, (...args) => skipped.push(args))
      for (const args of skipped) host.skipped(...args)
      return result
    } catch (error) {
      // Only the pre-write base check can restart a plan. Keep the original evidence revision.
      if (!(error instanceof SyncBaseChanged) || attempt >= 4) throw error
    }
  }
}

async function archiveAttempt(host: ArchiveHost, skipped: ArchiveHost['skipped']) {
  await host.authorize()
  const base = await repository(host.root)
  if (base.branch !== host.branch || !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(host.revision))
    throw new Error('archive-stale')
  const git = recordsGit(host.root)
  let original: Set<string> | undefined
  if (base.head !== host.revision) {
    await git(['merge-base', '--is-ancestor', host.revision, base.head])
    const prior = await readCollection(await gitSource(git, host.revision, 'Records'), {
      expectedSourceId: host.sourceId,
    })
    original = new Set([...prior.files.values()].map((file) => file.path + '\0' + file.digest))
  }
  const source = await gitSource(git, base.head, 'Records')
  const collection = await readCollection(source, { expectedSourceId: host.sourceId })
  const requests: ArchiveInput['requests'][number][] = []
  const resolve = targetResolver()
  for (const project of collection.inventory.projects) {
    for (const record of project.records) {
      const input = collection.files.get(record.recordRef)!
      if (original && !original.has(input.path + '\0' + input.digest)) continue
      const fixes = record.deliveries.filter((item) => item.role === 'fix')
      if (
        !record.uuid ||
        record.directory === 'archive' ||
        record.nextActions.length ||
        fixes.length !== 1 ||
        !fixes[0].target ||
        record.decisionPending ||
        (record.reuses.length && (!record.reuseEvidence || !host.sameTree)) ||
        record.checks.some((check) => check.results.some((result) => result.dispositions.length))
      )
        continue
      const ref = resolve(fixes[0].target.url)
      if (ref?.kind !== 'pull_request') continue
      const url = targetUrl(ref)
      // Only a still-active, unchanged candidate needs a fresh observation.
      if (host.unverified.has(url)) throw new Error('archive-unverified')
      const status = host.observed.get(url)
      if (status?.state !== 'merged') continue
      if (!status.mergeCommit) {
        skipped(input.path, 'revision')
        continue
      }
      const build =
        'commit:' +
        ref.repo.owner.toLowerCase() +
        '/' +
        ref.repo.name.toLowerCase() +
        '@' +
        status.mergeCommit
      const evidence: EligibilityEvidence = {
        verified: host.observed,
        target: { build, phase: 'integrated' },
      }
      const direct = evaluateRecord(record, evidence)
      const reuse =
        record.reuses.length && host.sameTree
          ? integratedReuse(record, direct, url, build, status.mergeCommit)
          : undefined
      if (record.reuses.length && !reuse) continue
      if (reuse) {
        evidence.reuseBasis = reuse.reuseBasis
        evidence.requirements = reuse.requirements
      }
      const assessment = reuse ? evaluateRecord(record, evidence) : direct
      if (!assessment.eligible) {
        if (
          assessment.blockers.some((reason) =>
            ['cases', 'decision', 'verification'].includes(reason),
          )
        ) {
          const missing = assessment.cases
            .filter((c) => c.status !== 'passed' && c.status !== 'reused')
            .map((c) => c.decisionId + '/' + c.caseId)
          skipped(input.path, 'cases', missing)
        }
        continue
      }
      const folder = collection.projects.find((p) => p.projectId === project.projectId)!.path
      const snapshot = readSnapshot(
        (await source.readSourceFile(folder + '/github-status.json', new AbortController().signal))
          .text,
      )
      const entry = snapshot.kind === 'valid' ? snapshot.targets.get(url) : undefined
      if (
        entry?.state !== 'merged' ||
        entry.mergeCommit !== status.mergeCommit ||
        entry.mergedAt !== status.mergedAt
      ) {
        skipped(input.path, 'snapshot')
        continue
      }
      if (reuse) {
        // Local passes cannot stand in for the integrated commit. Require the
        // precise reuse selected by the evaluator before accessing the provider.
        if (assessment.cases.filter((c) => c.reuse).length !== reuse.reuseBasis.size) continue
        let confirmed = true
        for (const tested of reuse.commits) {
          await host.authorize()
          if (!(await host.sameTree!(url, tested, status.mergeCommit))) {
            confirmed = false
            break
          }
        }
        await host.authorize()
        if (!confirmed) {
          skipped(
            input.path,
            'cases',
            reuse.requirements.map((r) => r.decisionId + '/' + r.caseId),
          )
          continue
        }
      }
      requests.push({
        uuid: record.uuid,
        digest: collection.files.get(record.recordRef)!.digest,
        evidence,
        reason: reuse
          ? 'The selected cases passed or qualified for reuse on the merged revision.'
          : 'All selected cases passed on the merged revision.',
      })
    }
  }
  if (!requests.length) return
  const paths = requests.map((request) => {
    const record = collection.inventory.projects
      .flatMap((project) => project.records)
      .find((row) => row.uuid === request.uuid)!
    return collection.files.get(record.recordRef)!.path.slice(0, -'record.md'.length)
  })
  const tree = await git(['ls-tree', '-rz', base.head])
  const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })
  const files = new Map<string, string | null>()
  const bytes = new Map<string, Buffer>()
  const inputs = new Map<string, string>()
  const objects: { path: string; oid: string; text: boolean }[] = []
  for (const line of decoder.decode(tree).split('\0').filter(Boolean)) {
    const [info, path] = line.split('\t')
    const text =
      /\.(md|markdown)$/i.test(path) ||
      path === 'records.json' ||
      path.endsWith('/github-status.json')
    files.set(path, null)
    if (!text && !paths.some((prefix) => path.startsWith(prefix))) continue
    if (
      !info.startsWith('100644 blob ') ||
      !validProjectPath(path) ||
      line.split('\t').length !== 2
    )
      throw new Error('conflict')
    objects.push({ path, oid: info.split(' ')[2], text })
  }
  let size = 0
  for await (const [{ path, text }, data] of readBlobs(git, objects)) {
    size += data.length
    if (size > 64 * 1024 * 1024) throw new Error('conflict')
    bytes.set(path, data)
    inputs.set(path, digest(data))
    if (text) files.set(path, decoder.decode(data))
  }
  const plan = await planArchive({
    sourceId: host.sourceId,
    revision: base.head,
    files,
    trigger: 'status-commit',
    authorized: true,
    on: host.on,
    requests,
  })
  const changes: { path: string; before: string | Buffer | null; after: string | Buffer | null }[] =
    []
  const final = new Map(inputs)
  const edits = new Map(plan.changes.map((c) => [c.path, c]))
  for (const [path, data] of bytes) {
    const move = plan.moves.find((m) => path.startsWith(m.from + '/'))
    if (!move) continue
    const output = move.to + path.slice(move.from.length)
    const after = edits.get(output)?.after ?? data
    edits.delete(output)
    changes.push({ path, before: data, after: null }, { path: output, before: null, after })
    final.delete(path)
    final.set(output, digest(after))
  }
  for (const change of edits.values()) {
    changes.push(change)
    final.set(change.path, digest(change.after))
  }
  const commit = await commitSnapshots({
    authorize: () => host.authorize(),
    waitMs: host.waitMs,
    caller: host.caller,
    root: host.root,
    base,
    changes,
    archive: plan.moves,
    async prepare(commit) {
      if (!commit) throw new Error('conflict')
      await host.authorize()
      await host.check(inputs, plan, false)
      await host.authorize()
      host.caller?.throwIfAborted()
      await host.apply(plan, commit, base.branch)
    },
    async verify() {
      await host.check(final, plan, true)
      await host.authorize()
    },
  })
  return { commit, count: plan.moves.length }
}
