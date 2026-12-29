import { recordLinks } from './record-links'
import type { ParseCache } from './parse-cache'
import type { CollectionView, WebLink, EvidenceCitation, Progress } from '../shared/bridge'
import type { ParseBatch, resolveInventory } from '@kiroku/records'
import { readCollection } from '@kiroku/records'
import type { SourceRoot } from './source'
import { randomUUID } from 'node:crypto'
import { basename } from 'node:path'
import { directoryChain, listDirectory, readSourceFile } from './source'

export type { ParseBatch }

export interface ActiveCollection {
  publishCache?: (live: () => boolean) => Promise<void>
  root: SourceRoot
  manifestDigest: string
  view: CollectionView
  inventory: ReturnType<typeof resolveInventory>
  files: Map<
    string,
    {
      path: string
      digest: string
      size: number
      citations?: EvidenceCitation[]
      webLinks?: WebLink[]
      attachmentLinks?: Map<string, Set<string>>
    }
  >
}

export async function importCollection(
  root: SourceRoot,
  parse: ParseBatch,
  signal: AbortSignal,
  send: (progress: Progress) => void,
  expectedSourceId?: string,
  cache?: ParseCache,
): Promise<ActiveCollection> {
  let publishCache: ActiveCollection['publishCache']
  const result = await readCollection(
    {
      label: basename(root.path),
      directoryChain: (path) => directoryChain(root, path),
      listDirectory: (path) => listDirectory(root, path),
      readSourceFile: (file, signal) => readSourceFile(root, file, signal),
    },
    {
      signal,
      send,
      expectedSourceId,
      begin: async (sourceId) => {
        const reuse = await cache?.begin(root, sourceId)
        publishCache = reuse?.publish
        return reuse?.parse ?? parse
      },
    },
  )
  const { sourceId, projects, report, manifestDigest, inventory, files } = result
  return {
    root,
    manifestDigest,
    inventory,
    files,
    publishCache,
    view: {
      viewId: randomUUID(),
      recordLinks: recordLinks(inventory),
      collection: { sourceId, label: report.root },
      projects,
      report,
    },
  }
}
