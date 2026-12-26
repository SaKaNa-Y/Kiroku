import { createHash } from 'node:crypto'
import { join } from 'node:path'
import { validProjectPath } from '@kiroku/records'
import type { SnapshotChange } from '@kiroku/records/sync'
import {
  checkSyncEntry,
  listDirectory,
  publishSyncEntry,
  verifyRoot,
  type SourceRoot,
} from './source'

function conflict(): never {
  throw new Error('conflict')
}

function outputPath(change: SnapshotChange) {
  const { path, before, after } = change
  if (
    !validProjectPath(path) ||
    before === after ||
    !(/(?:^|\/)README\.md$/.test(path) || path.endsWith('/github-status.json'))
  )
    conflict()
  if (path.endsWith('README.md') && after === null) conflict()
  return path
}

// Check spelling in addition to identity. An absent name must also be
// unoccupied on volumes with case-insensitive or normalized lookups.
export function inspectSyncEntries(root: SourceRoot) {
  const directories = new Map<string, ReturnType<typeof listDirectory>>()
  const list = (parent: SourceRoot) => {
    const cached = directories.get(parent.identity)
    if (cached) return cached
    const entries = listDirectory(parent, '')
    directories.set(parent.identity, entries)
    return entries
  }
  const fold = (name: string) => name.normalize('NFD').toLowerCase().toUpperCase()
  return async (path: string, digest: string | null) => {
    if (!validProjectPath(path)) conflict()
    let parent = root
    const parts = path.split('/')
    const name = parts.pop()!
    for (const part of parts) {
      const match = (await list(parent)).find((e) => e.name === part)
      if (match?.kind !== 'directory') conflict()
      parent = { path: join(parent.path, part), identity: match.identity }
    }
    const matches = (await list(parent)).filter((entry) => fold(entry.name) === fold(name))
    const entry = matches[0]
    if (digest === null) {
      if (matches.length) conflict()
    } else {
      if (matches.length !== 1 || entry.name !== name || entry.kind !== 'file') conflict()
      await checkSyncEntry(parent, name, entry.identity, digest)
    }
    return { parent, name, original: entry?.identity ?? '' }
  }
}

function digest(text: string | null) {
  return text === null ? null : createHash('sha256').update(text).digest('hex')
}

async function checkBatch(
  root: SourceRoot,
  inputs: ReadonlyMap<string, string>,
  changes: readonly SnapshotChange[],
  applied: boolean,
) {
  await verifyRoot(root)
  const check = inspectSyncEntries(root)
  const outputs = []
  const seen = new Set<string>()
  for (const change of changes) {
    const path = outputPath(change)
    const output = await check(path, digest(applied ? change.after : change.before))
    const key = output.parent.identity + '/' + output.name
    if (seen.has(key)) conflict()
    seen.add(key)
    outputs.push(output)
  }
  for (const [path, hash] of inputs) await check(path, hash)
  return outputs
}

export async function checkSyncFiles(
  root: SourceRoot,
  inputs: ReadonlyMap<string, string>,
  changes: readonly SnapshotChange[],
  applied: boolean,
): Promise<void> {
  await checkBatch(root, inputs, changes, applied).catch(conflict)
}

export async function applySyncFiles(
  root: SourceRoot,
  changes: readonly SnapshotChange[],
  authorize: () => Promise<void>,
  signal?: AbortSignal,
): Promise<void> {
  const batch = structuredClone(changes)
  const outputs = await checkBatch(root, new Map(), batch, false).catch(conflict)
  for (const [index, { before, after, path }] of batch.entries()) {
    const { parent, name, original } = outputs[index]
    await authorize()
    const fresh = await inspectSyncEntries(root)(path, digest(before)).catch(conflict)
    if (fresh.parent.identity !== parent.identity || fresh.original !== original) conflict()
    signal?.throwIfAborted()
    await publishSyncEntry(parent, name, original, before, after).catch(conflict)
  }
  await checkSyncFiles(root, new Map(), batch, true)
}
