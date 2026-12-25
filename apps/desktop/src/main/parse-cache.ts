import type { CacheEntry, FileKey } from './sqlite-cache'
import type { ParserWorker } from './parser-worker'
import type { SourceRoot } from './source'
import type { RecordInput } from '../shared/records/facts'

interface Bindings {
  cacheKey(path: string, identity: string, sourceId: string): Promise<string | undefined>
  rotateCacheKey(key: string): Promise<string | undefined>
  cleanup(remove: (key: string) => Promise<void>): Promise<void>
}

export class ParseCache {
  constructor(
    private readonly profile: string,
    private readonly worker: Pick<ParserWorker, 'parseFiles' | 'save' | 'remove'>,
    private readonly bindings: Bindings,
    private readonly onRebuild?: () => void,
  ) {}

  async cleanup() {
    // A failed cleanup stays in the connection ledger for the next launch.
    await this.bindings
      .cleanup((key) => this.worker.remove({ profile: this.profile, key }))
      .catch(() => {})
  }

  async begin(root: SourceRoot, sourceId: string) {
    const { profile, worker, bindings } = this
    const keyForRoot = () => bindings.cacheKey(root.path, root.identity, sourceId)
    const readKey = await keyForRoot().catch(() => undefined)
    const rows: CacheEntry[] = []
    const complete: CacheEntry[] = []
    return {
      async parse(batch: RecordInput[], files: FileKey[]) {
        const { facts, hits } = await worker.parseFiles(
          batch,
          files,
          readKey ? { profile, key: readKey } : undefined,
        )
        // Send only changed facts back to the worker on a warm scan.
        for (const [i, file] of files.entries()) {
          const entry = { ...file, facts: facts[i] }
          rows.push(hits[i] ? file : entry)
          complete.push(entry)
        }
        return facts
      },
      // Called only after publishing a complete inventory. A new connection
      // obtains its durable key after the first successful scan.
      publish: async (live: () => boolean) => {
        const key = await keyForRoot()
        if (!key || !live() || (readKey && readKey !== key)) return
        const result = await worker.save({ location: { profile, key }, rows })
        if (result !== 'rebuild' || !live()) return
        const replacement = await bindings.rotateCacheKey(key)
        if (!replacement) return
        try {
          if (live()) {
            await worker.save({
              location: { profile, key: replacement },
              rows: complete,
            })
          }
        } finally {
          await this.cleanup()
          this.onRebuild?.()
        }
      },
    }
  }
}
