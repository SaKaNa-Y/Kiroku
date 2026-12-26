import type { CollectionSource } from '#src/collection'
import type { ProjectDeclaration } from '#src/report'
import { validProjectPath } from '#src/declaration'
import type { SnapshotChange } from '#src/sync'

export const snapshotName = 'github-status.json'

/** Use the same root capability and stable identities as readCollection.
 * Missing map entries are blocked. Only a verified absence can create a file. */
export async function readSnapshotFiles(
  root: CollectionSource,
  projects: readonly ProjectDeclaration[],
  signal: AbortSignal = new AbortController().signal,
) {
  const files = new Map<string, string | null>()
  for (const { projectId, path } of projects) {
    signal.throwIfAborted()
    if (!validProjectPath(path)) continue
    try {
      const matches = (await root.listDirectory(path)).filter(
        (item) => item.name.toLowerCase() === snapshotName,
      )
      if (!matches.length) {
        files.set(projectId, null)
        continue
      }
      const [file] = matches
      if (matches.length !== 1 || file.name !== snapshotName || file.kind !== 'file') continue
      const data = await root.readSourceFile(path + '/' + snapshotName, signal)
      if (data.identity === file.identity) files.set(projectId, data.text)
    } catch {
      signal.throwIfAborted()
    }
  }
  return files
}

/** The host supplies a private staging transaction. It must reject links, aliasing
 * and paths outside the authorized root, and discard all staged writes on error. */
export interface SnapshotTransaction {
  read(path: string): Promise<string | null>
  write(path: string, text: string): Promise<void>
  remove(path: string): Promise<void>
}

export async function stageSnapshots(
  transaction: SnapshotTransaction,
  changes: readonly SnapshotChange[],
) {
  for (const { path, before } of changes) {
    if (
      !validProjectPath(path) ||
      !path.endsWith('/' + snapshotName) ||
      (await transaction.read(path)) !== before
    )
      throw new Error('Snapshot changed before staging.')
  }
  for (const { path, after } of changes) {
    if (after === null) await transaction.remove(path)
    else await transaction.write(path, after)
    if ((await transaction.read(path)) !== after) throw new Error('Snapshot staging failed.')
  }
}
