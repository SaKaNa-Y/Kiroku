import type { ImportProgress, OpenResult, Progress } from '../shared/bridge'
import type { ActiveCollection, ParseBatch } from './collection'
import { basename } from 'node:path'
import { importCollection } from './collection'
import { ImportFailure } from './declaration'
import { authorizeRoot } from './source'

const stopped = { status: 'error', error: { code: 'IMPORT_CANCELED' } } as const

// A workspace belongs to one window. Navigation revokes the document's grant.
export class Workspace {
  current?: ActiveCollection
  private task?: { id: string; controller: AbortController; scanning: boolean }

  constructor(private readonly parse: ParseBatch) {}

  async open(
    id: string,
    choose: () => Promise<string | undefined>,
    notify: (progress: ImportProgress) => void,
  ): Promise<OpenResult> {
    if (this.task) return { status: 'error', error: { code: 'IMPORT_BUSY' } }
    const task = { id, controller: new AbortController(), scanning: false }
    this.task = task
    const { signal } = task.controller
    try {
      const path = await choose()
      if (signal.aborted) return stopped
      if (!path) return { status: 'canceled' }
      task.scanning = true
      const send = (update: Progress) => {
        if (!signal.aborted) notify({ ...update, importId: id })
      }
      send({ stage: 'scanning' })
      const root = await authorizeRoot(path).catch((error: NodeJS.ErrnoException) => {
        const unavailable = error.code === 'MODULE_NOT_FOUND' || error.code === 'ERR_DLOPEN_FAILED'
        throw new ImportFailure(
          { root: basename(path), ignored: [], diagnostics: [] },
          { code: unavailable ? 'READER_UNAVAILABLE' : 'ROOT_UNAVAILABLE', file: '.' },
        )
      })
      const candidate = await importCollection(root, this.parse, signal, send)
      // Cancellation and publication run in the same event loop. Do not await here.
      if (signal.aborted || this.task !== task) return stopped
      this.current = candidate
      return { status: 'ok', data: candidate.view }
    } catch (error) {
      if (signal.aborted) return stopped
      if (error instanceof ImportFailure)
        return { status: 'error', error: { code: 'IMPORT_FAILED', report: error.report } }
      return { status: 'error', error: { code: 'INTERNAL' } }
    } finally {
      if (this.task === task) this.task = undefined
    }
  }

  cancel(id: string) {
    if (!this.task?.scanning || this.task.id !== id || this.task.controller.signal.aborted)
      return false
    this.task.controller.abort()
    return true
  }

  reset() {
    this.task?.controller.abort()
    this.task = undefined
    this.current = undefined
  }
}
