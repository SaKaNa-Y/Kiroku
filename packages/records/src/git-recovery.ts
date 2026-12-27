import { createHash } from 'node:crypto'
import { validProjectPath } from '#src/declaration'
import { lstat } from 'node:fs/promises'
import { join } from 'node:path'
import { readCollection } from '#src/collection'
import { readBlobs } from '#src/git-blobs'
import { gitSource } from '#src/git-source'
import { recordsGit, repository } from '#src/git-transaction'
import type { SnapshotChange } from '#src/sync'

function conflict(): never {
  throw new Error('conflict')
}

function entries(buffer: Buffer) {
  const lines = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })
    .decode(buffer)
    .split('\0')
  if (lines.pop() !== '') conflict()
  return lines
}

// Recovery never owns a leftover lock. Even a matching lock may belong to
// another process, so only accept an already published index.
async function checkIndex(root: string) {
  const index = join(root, '.git', 'index')
  if (!(await lstat(index)).isFile()) conflict()
  try {
    await lstat(index + '.lock')
    conflict()
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
  }
}

export async function inspectSnapshotBatch(
  root: string,
  sourceId: string,
  {
    head,
    commit,
    changes,
    branch,
  }: { head: string; branch: string; commit?: string; changes: readonly SnapshotChange[] },
) {
  const git = recordsGit(root)
  const live = await repository(root)
  if (commit !== undefined && (!/^[a-f0-9]+$/.test(commit) || commit.length !== live.head.length))
    conflict()
  if (branch !== live.branch || !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(head)) conflict()
  const committed = commit !== undefined && live.head === commit
  if (commit === head || !changes.length) conflict()
  const advanced = !committed && live.head !== head
  if (advanced) await git(['merge-base', '--is-ancestor', head, live.head])
  const source = await gitSource(git, head, 'Records')
  const collection = await readCollection(source, { expectedSourceId: sourceId })
  const inputs = new Map([['records.json', collection.manifestDigest]])
  for (const file of collection.files.values()) inputs.set(file.path, file.digest)
  const projects = new Map(collection.projects.map((project) => [project.projectId, project.path]))
  if (committed) {
    const parents = await git(['rev-list', '--parents', '-1', commit])
    if (parents.toString().trim() !== commit + ' ' + head) conflict()
    const paths = entries(
      await git(['diff-tree', '-r', '--no-renames', '--name-only', '-z', head, commit]),
    )
    if (
      paths.length !== changes.length ||
      paths.some((path) => !changes.some((change) => change.path === path))
    )
      conflict()
  }

  const expected = new Map<string, string | null>()
  for (const { path, projectId, before, after } of changes) {
    const folder = projects.get(projectId)
    if (
      path === 'README.md'
        ? projectId !== ''
        : !folder || (path !== folder + '/README.md' && path !== folder + '/github-status.json')
    )
      conflict()
    if (
      expected.has(path) ||
      (before !== null && typeof before !== 'string') ||
      (after !== null && typeof after !== 'string')
    )
      conflict()
    for (const revision of committed ? [head, live.head] : [head]) {
      const text = revision === head ? before : after
      const oid =
        text === null ? null : (await git(['hash-object', '--stdin'], text)).toString().trim()
      const tree = await git(['ls-tree', '-z', revision, '--', path])
      if (!tree.equals(Buffer.from(oid === null ? '' : '100644 blob ' + oid + '\t' + path + '\0')))
        conflict()
      expected.set(path, oid)
    }
  }

  if (advanced) {
    // A later edit and revert can hide a completed save. Check the intervening history.
    const touched = await git([
      'rev-list',
      '-1',
      '--full-history',
      head + '..' + live.head,
      '--',
      ...inputs.keys(),
      ...expected.keys(),
    ])
    if (touched.length) conflict()
  }

  async function verify() {
    await checkIndex(root)
    const remaining = new Map(expected)
    const fold = (path: string) => path.normalize('NFD').toLowerCase().toUpperCase()
    const outputs = [...expected.keys()].map(fold)
    for (const entry of entries(await git(['ls-files', '--stage', '-z']))) {
      const tab = entry.indexOf('\t')
      const path = entry.slice(tab + 1)
      if (!entry.slice(0, tab).endsWith(' 0')) conflict()
      if (remaining.has(path)) {
        if (entry.slice(0, tab) !== '100644 ' + remaining.get(path) + ' 0') conflict()
        remaining.delete(path)
      } else {
        const key = fold(path)
        if (
          outputs.some(
            (out) => key === out || key.startsWith(out + '/') || out.startsWith(key + '/'),
          )
        )
          conflict()
      }
    }
    if ([...remaining.values()].some((oid) => oid !== null)) conflict()
    const current = await repository(root)
    if (current.head !== live.head || current.branch !== live.branch) conflict()
    await checkIndex(root)
  }
  await verify()
  return { committed, advanced, inputs, verify }
}

export async function inspectArchive(
  root: string,
  plan: import('#src/archive-plan').ArchivePlan,
  commit: string,
  branch: string,
  check: (files: ReadonlyMap<string, string>, applied: boolean) => Promise<void>,
) {
  const git = recordsGit(root)
  const live = await repository(root)
  const applied = live.head === commit
  if (
    live.branch !== branch ||
    commit === plan.revision ||
    (!applied && live.head !== plan.revision)
  )
    conflict()
  if (
    applied &&
    (await git(['rev-list', '--parents', '-1', live.head])).toString().trim() !==
      commit + ' ' + plan.revision
  )
    conflict()
  async function verify() {
    await checkIndex(root)
    const current = await repository(root)
    if (current.head !== live.head || current.branch !== branch) conflict()
    for (const move of plan.moves) {
      if (
        (await git(['diff-index', '--cached', '--raw', '-z', live.head, '--', move.from, move.to]))
          .length
      )
        conflict()
    }
    for (const edit of plan.changes) {
      if ((await git(['diff-index', '--cached', '--raw', '-z', live.head, '--', edit.path])).length)
        conflict()
    }
    await checkIndex(root)
  }
  await verify()
  const objects: { path: string; oid: string }[] = []
  for (const row of entries(await git(['ls-tree', '-rz', live.head]))) {
    const [info, path] = row.split('\t')
    if (
      !/\.(md|markdown)$/i.test(path) &&
      path !== 'records.json' &&
      !path.endsWith('/github-status.json') &&
      !plan.moves.some((move) => path.startsWith((applied ? move.to : move.from) + '/'))
    )
      continue
    if (!info.startsWith('100644 blob ') || !validProjectPath(path)) conflict()
    objects.push({ path, oid: info.split(' ')[2] })
  }
  // Updated overviews can take a completed archive past the preparation limit.
  const hashes = new Map<string, string>()
  for await (const [{ path }, data] of readBlobs(git, objects)) {
    hashes.set(path, createHash('sha256').update(data).digest('hex'))
  }
  await check(hashes, applied)
  await verify()
  return applied
}
