import { join, posix } from 'node:path'
import { createHash, randomUUID } from 'node:crypto'
import { archiveVerified, inspectArchive } from '@kiroku/records/git'
import type { ArchivePlan } from '@kiroku/records/archive'
import {
  checkSyncEntry,
  createChild,
  directoryChain,
  editArchiveLink,
  listDirectory,
  moveToArchive,
  publishSyncEntry,
  type SourceRoot,
} from './source'
import { inspectSyncEntries } from './sync-files'
import type { SavedSession } from './sync-queue'

function conflict(): never {
  throw new Error('archive-blocked')
}

async function folder(root: SourceRoot, path: string) {
  if (path === '.') return root
  const identity = (await directoryChain(root, path)).at(-1)
  if (!identity) conflict()
  return { path: join(root.path, path), identity }
}

async function check(
  root: SourceRoot,
  files: ReadonlyMap<string, string>,
  plan: ArchivePlan,
  applied: boolean,
) {
  const inspect = inspectSyncEntries(root)
  for (const [path, digest] of files) await inspect(path, digest)
  if (!applied) {
    for (const change of plan.changes) if (change.before === null) await inspect(change.path, null)
  }
  async function contents(path: string) {
    for (const item of await listDirectory(root, path)) {
      const child = path + '/' + item.name
      if (item.kind === 'directory') await contents(child)
      else if (item.kind !== 'file' || !files.has(child)) conflict()
    }
  }
  for (const move of plan.moves) {
    const path = applied ? move.to : move.from
    await contents(path)
    const absent = applied ? move.from : move.to
    try {
      if (
        (await listDirectory(root, posix.dirname(absent))).some(
          (e) =>
            e.name.normalize('NFD').toLowerCase() ===
            posix.basename(absent).normalize('NFD').toLowerCase(),
        )
      )
        conflict()
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    }
  }
}

export async function archiveAfterSave(
  session: SavedSession,
  revision: string,
  branch: string,
  targets: string[],
  authorize: () => Promise<void>,
  journal: () => void,
  sameTree?: (url: string, tested: string, merged: string) => Promise<boolean>,
) {
  // A grant change can invalidate the cache while the status commit is still due.
  const unverified = new Set(targets.filter((url) => !session.observations[url]))
  const observed = new Map(
    targets.flatMap((url) => {
      const item = session.observations[url]
      return item?.visibility === 'public' ? [[url, item.entry] as const] : []
    }),
  )
  if (!observed.size && !unverified.size) return
  const guard = async () => {
    await authorize()
    const grants = session.state.grants
    if (!grants.managed || !grants.write || !grants.commit || !grants.archive) conflict()
  }
  const notes: NonNullable<SavedSession['state']['archiveNotes']> = []
  const result = await archiveVerified({
    skipped: (path, reason, cases) => notes.push({ path, reason, cases }),
    root: session.path,
    sourceId: session.sourceId,
    observed,
    unverified,
    sameTree,
    revision,
    branch,
    on: new Date().toISOString().slice(0, 10),
    authorize: guard,
    check: (files, plan, applied) => check(session, files, plan, applied),
    async apply(plan, commit, branch) {
      session.archivePlan = { id: randomUUID(), plan, commit, branch }
      journal()
      for (const { from } of plan.moves) {
        const category = posix.dirname(from)
        const project = await folder(session, posix.dirname(category))
        const record = await folder(session, from)
        const archive = (await listDirectory(project, '')).find((e) => e.name === 'archive')
        await guard()
        if (archive && archive.kind !== 'directory') conflict()
        const destination = archive?.identity ?? (await createChild(project, 'archive')).identity
        await guard()
        await moveToArchive(
          project,
          posix.basename(category),
          posix.basename(from),
          record.identity,
          destination,
        )
      }
      for (const { path, before, after } of plan.changes) {
        const parent = await folder(session, posix.dirname(path))
        const name = posix.basename(path)
        const original = (await listDirectory(parent, '')).find((e) => e.name === name)?.identity
        await guard()
        if (before === null) {
          if (original || name !== 'README.md') conflict()
          await publishSyncEntry(parent, name, '', null, after)
        } else {
          if (!original || !/\.(?:md|markdown)$/i.test(name)) conflict()
          await checkSyncEntry(
            parent,
            name,
            original,
            createHash('sha256').update(before).digest('hex'),
          )
          await guard()
          await editArchiveLink(parent, name, original, before, after)
        }
      }
    },
  })
  await guard()
  session.state.archiveNotes = notes
  return result
}

export async function checkArchive(session: SavedSession, authorize: () => Promise<void>) {
  const pending = session.archivePlan
  if (!pending || pending.plan.sourceId !== session.sourceId) conflict()
  await authorize()
  const applied = await inspectArchive(
    session.path,
    pending.plan,
    pending.commit,
    pending.branch,
    (files, done) => check(session, files, pending.plan, done),
  )
  await authorize()
  return applied
}
