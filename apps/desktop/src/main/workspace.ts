import type {
  ImportProgress,
  OpenResult,
  Progress,
  ReaderApi,
  RecordSummary,
} from '../shared/bridge'
import type { RecordFacts } from '../shared/records/facts'
import { projectReading, hasReviewHold } from '../shared/records/reading'
import type { ActiveCollection, ParseBatch } from './collection'
import type { Locate } from './evidence'
import { evidenceDirectory, previewEvidence, selectCitation } from './evidence'
import { createHash } from 'node:crypto'
import { basename } from 'node:path'
import { importCollection } from './collection'
import { ImportFailure } from './declaration'
import { authorizeRoot, readBoundedFile, readSourceFile } from './source'

const stopped = { status: 'error', error: { code: 'IMPORT_CANCELED' } } as const

const stale = { status: 'error', error: { code: 'STALE_VIEW' } } as const
const invalid = { status: 'error', error: { code: 'INVALID_REQUEST' } } as const
const kinds = {
  findings: 'finding',
  improvements: 'improvement',
  explorations: 'exploration',
} as const
const byNumber = new Intl.Collator('en', { numeric: true })

function summary(record: RecordFacts): RecordSummary {
  const { recordRef, number, title, uuid, directory, archive } = record
  const archived = directory === 'archive'
  return {
    recordRef,
    number,
    title,
    ...(uuid && { uuid }),
    type: archived ? (archive?.kind ?? 'unknown') : kinds[directory],
    lifecycle: archived ? 'archived' : 'active',
    ...(archived && { archiveOutcome: archive?.outcome ?? 'unknown' }),
    assessment: record.assessment?.status ?? 'unknown',
    reviewHold: hasReviewHold(record),
    decisionPending: record.decisionPending ?? false,
  }
}

// A workspace belongs to one window. Navigation revokes the document's grant.
export class Workspace {
  current?: ActiveCollection
  private task?: { id: string; controller: AbortController; scanning: boolean }

  constructor(
    private readonly parse: ParseBatch,
    private readonly locate: Locate = async (text, fragment) =>
      (await import('../shared/records/heading')).findHeading(text, fragment),
  ) {}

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

  listRecords: ReaderApi['listRecords'] = async ({ viewId, projectId }) => {
    const active = this.current
    if (!active || active.view.viewId !== viewId) return stale
    const project = active.inventory.projects.find((project) => project.projectId === projectId)
    if (!project) return invalid
    const rows = project.records.map(summary)
    return { status: 'ok', data: rows.sort((a, b) => byNumber.compare(b.number, a.number)) }
  }

  getRecord: ReaderApi['getRecord'] = async ({ viewId, recordRef }) => {
    const active = this.current
    if (!active || active.view.viewId !== viewId) return stale
    const file = active.files.get(recordRef)
    if (!file) return invalid
    try {
      const { text, digest } = await readSourceFile(active.root, file.path)
      // Navigation or a new import can revoke this view while the read is pending.
      if (active !== this.current || file.digest !== digest) return stale
      const diagnostics = active.view.report.diagnostics.filter((item) => item.file === file.path)
      for (const project of active.inventory.projects) {
        const record = project.records.find((candidate) => candidate.recordRef === recordRef)
        if (record) {
          const citations = (file.citations ??= evidenceDirectory(file.path, record.links))
          const reading = projectReading(record, citations)
          return { status: 'ok', data: { recordRef, text, diagnostics, reading, citations } }
        }
      }
      return invalid
    } catch (error) {
      if (active !== this.current) return stale
      const { code } = error as NodeJS.ErrnoException
      if (code === 'ENOENT' || code === 'ENOTDIR')
        return { status: 'error', error: { code: 'RECORD_MISSING' } }
      if (code === 'EACCES') return { status: 'error', error: { code: 'ACCESS_DENIED' } }
      if (code === 'ERR_ENCODING_INVALID_ENCODED_DATA') return stale
      return { status: 'error', error: { code: 'INTERNAL' } }
    }
  }

  openEvidence: ReaderApi['openEvidence'] = async ({ viewId, recordRef, target }) => {
    const active = this.current
    if (!active || active.view.viewId !== viewId) return stale
    const file = active.files.get(recordRef)
    if (!file?.citations) return invalid
    const citation = selectCitation(file.citations, target)
    if (!citation) return invalid
    let missing: 'RECORD_MISSING' | 'EVIDENCE_MISSING' = 'RECORD_MISSING'
    try {
      const owner = await readBoundedFile(active.root, file.path, file.size)
      if (
        active !== this.current ||
        !owner?.bytes ||
        createHash('sha256').update(owner.bytes).digest('hex') !== file.digest
      )
        return stale
      missing = 'EVIDENCE_MISSING'
      const result = await previewEvidence(active.root, citation, target, this.locate)
      return active === this.current ? result : stale
    } catch (error) {
      if (active !== this.current) return stale
      const { code } = error as NodeJS.ErrnoException
      if (code === 'ENOENT' || code === 'ENOTDIR')
        return { status: 'error', error: { code: missing } }
      if (code === 'EACCES') return { status: 'error', error: { code: 'ACCESS_DENIED' } }
      return { status: 'error', error: { code: 'INTERNAL' } }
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
