import { savedStatus } from './saved-status'
import type { ParseCache } from './parse-cache'
import { inboxScope, type Connections, type ExampleCopy } from './connections'
import type { ImportApi, ResumeRequest } from '../shared/bridge'
import { workSummary } from '../shared/records/work'
import { projectOutline } from '../shared/records/outline'
import type { CollectionWatch } from './watch'
import { setTimeout as delay } from 'node:timers/promises'
import type {
  ImportProgress,
  EvidenceTarget,
  EvidenceCitation,
  EvidenceError,
  Result,
  OpenResult,
  RefreshResult,
  Progress,
  ReaderApi,
  RecordSummary,
} from '../shared/bridge'
import { webDirectory } from './web-links'
import type { Citation, RecordFacts } from '@kiroku/records'
import { projectReading, hasReviewHold, hasConflict } from '../shared/records/reading'
import type { ActiveCollection, ParseBatch } from './collection'
import type { Locate } from './evidence'
import { evidenceDirectory, previewEvidence, selectCitation } from './evidence'
import { createHash, randomUUID } from 'node:crypto'
import { basename, join } from 'node:path'
import { importCollection } from './collection'
import { declaration, ImportFailure, SourceMismatch } from '@kiroku/records'
import { authorizeRoot, readBoundedFile, readSourceFile, verifyRoot } from './source'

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
    duplicateUuid: record.diagnostics.find((d) => d.code === 'duplicate-id')?.value,
    type: archived ? (archive?.kind ?? 'unknown') : kinds[directory],
    lifecycle: archived ? 'archived' : 'active',
    ...(archived && { archiveOutcome: archive?.outcome ?? 'unknown' }),
    assessment: record.assessment?.status ?? 'unknown',
    ...(hasConflict(record) && { conflict: true }),
    reviewHold: hasReviewHold(record),
    decisionPending: record.decisionPending ?? false,
  }
}

// A stable directory can contain a different collection after a branch switch.
async function verifySource(active: ActiveCollection) {
  const { text, digest } = await readSourceFile(active.root, 'records.json')
  if (digest === active.manifestDigest) return active.view.projects
  return declaration(
    text,
    { root: active.view.report.root, ignored: [], diagnostics: [] },
    active.view.collection.sourceId,
  ).projects
}

// A workspace belongs to one window. Navigation revokes the document's grant.
export class Workspace {
  current?: ActiveCollection
  watch?: CollectionWatch
  private disconnecting = false
  private task?: { id: string; controller: AbortController; scanning: boolean }

  constructor(
    private readonly parse: ParseBatch,
    private readonly locate: Locate = async (text, fragment) =>
      (await import('../shared/records/heading')).findHeading(text, fragment),
    readonly connections?: Connections,
    private readonly cache?: ParseCache,
    private readonly links: (text: string, preview: boolean) => Promise<Citation[] | null> = async (
      text,
      preview,
    ) => (await import('@kiroku/records')).displayLinks(text, preview),
    private readonly external?: { reveal(path: string): void; open(url: string): Promise<void> },
  ) {}

  async disconnect(
    id: string,
    suspend?: () => void,
  ): ReturnType<ImportApi['disconnectCollection']> {
    if (this.task || this.disconnecting) return { status: 'error', error: { code: 'IMPORT_BUSY' } }
    if (!this.connections) return invalid
    this.disconnecting = true
    if (this.current?.view.connectionId === id) this.reset()
    try {
      suspend?.()
      const removed = await this.connections.disconnect(id)
      if (removed) await this.cache?.cleanup()
      return removed ? { status: 'ok', data: true } : invalid
    } catch {
      return { status: 'error', error: { code: 'SAVE_FAILED' } }
    } finally {
      this.disconnecting = false
    }
  }

  async open(
    id: string,
    choose: () => Promise<string | undefined>,
    notify: (progress: ImportProgress) => void,
    resume?: ResumeRequest & { confirm: (previous: string, next: string) => Promise<boolean> },
  ): Promise<OpenResult> {
    return this.run(id, choose, notify, resume)
  }

  async inspectExample(
    copy: ExampleCopy,
    signal: AbortSignal,
    notify: (progress: Progress) => void,
  ) {
    if (!this.connections || !(await this.connections.allows(copy))) return
    await verifyRoot(copy)
    return importCollection(copy, this.parse, signal, notify, copy.sourceId)
  }

  openExample(id: string, copy: ExampleCopy, notify: (progress: ImportProgress) => void) {
    return this.run(id, async () => copy.path, notify, undefined, copy)
  }

  async refresh(
    id: string,
    viewId: string,
    notify: (progress: ImportProgress) => void,
    retryWatch = false,
  ): Promise<RefreshResult> {
    const active = this.current
    if (!active || active.view.viewId !== viewId) return stale
    const result = await this.run(id, active, notify)
    if (retryWatch && result.status === 'ok' && this.current?.view === result.data)
      this.watch?.retry()
    return result.status === 'canceled' ? stopped : result
  }

  private async run(
    id: string,
    source: ActiveCollection | (() => Promise<string | undefined>),
    notify: (progress: ImportProgress) => void,
    resume?: ResumeRequest & { confirm: (previous: string, next: string) => Promise<boolean> },
    example?: ExampleCopy,
  ): Promise<OpenResult> {
    if (this.task || this.disconnecting) return { status: 'error', error: { code: 'IMPORT_BUSY' } }
    const task = { id, controller: new AbortController(), scanning: false }
    this.task = task
    const { signal } = task.controller
    const refreshing = typeof source !== 'function'
    let revision = this.watch?.begin(refreshing)
    try {
      const saved = resume ? await this.connections?.find(resume.connectionId) : undefined
      if (resume && !saved) return invalid
      if (signal.aborted) return stopped
      const path =
        typeof source === 'function'
          ? saved && !resume?.locate
            ? saved.path
            : await source()
          : source.root.path
      if (signal.aborted) return stopped
      if (!path) return { status: 'canceled' }
      task.scanning = true
      const send = (update: Progress) => {
        if (!signal.aborted) notify({ ...update, importId: id })
      }
      send({ stage: 'scanning' })
      const opening =
        typeof source === 'function'
          ? authorizeRoot(path)
          : verifyRoot(source.root).then(() => source.root)
      const root = await opening.catch((error: NodeJS.ErrnoException) => {
        const unavailable = error.code === 'MODULE_NOT_FOUND' || error.code === 'ERR_DLOPEN_FAILED'
        throw new ImportFailure(
          { root: basename(path), ignored: [], diagnostics: [] },
          { code: unavailable ? 'READER_UNAVAILABLE' : 'ROOT_UNAVAILABLE', file: '.' },
        )
      })
      const changed = { status: 'error', error: { code: 'BINDING_CHANGED' } } as const
      if (typeof source === 'function' && this.connections) {
        if (example && (example.identity !== root.identity || example.path !== root.path))
          return changed
        if (!(await this.connections.allows(root)))
          return { status: 'error', error: { code: 'ACCESS_DENIED' } }
        if (
          saved &&
          !resume?.locate &&
          (saved.identity !== root.identity || saved.path !== root.path)
        )
          return changed
        if (saved && resume?.locate && !(await resume.confirm(saved.path, root.path)))
          return { status: 'canceled' }
        if (signal.aborted) return stopped
      }
      const expected =
        typeof source === 'function'
          ? (example?.sourceId ?? saved?.sourceId)
          : source.view.collection.sourceId
      const scan = () => importCollection(root, this.parse, signal, send, expected, this.cache)
      let candidate: ActiveCollection
      for (let attempt = 0; ; attempt++) {
        try {
          candidate = await scan()
          await this.readIntroductions(candidate, signal)
          // Introduction reads can span a branch switch after the scan's final check.
          await verifySource(candidate)
          if (!refreshing || revision === undefined || !this.watch?.changedSince(revision)) break
          if (attempt)
            throw new ImportFailure(candidate.view.report, { code: 'SOURCE_CHANGED', file: '.' })
        } catch (error) {
          if (
            attempt ||
            !refreshing ||
            !this.watch ||
            !(error instanceof ImportFailure) ||
            error instanceof SourceMismatch
          )
            throw error
        }
        await delay(500, undefined, { signal })
        revision = this.watch?.consume()
        send({ stage: 'scanning' })
      }
      // Check cancellation before either the connection commit or view replacement.
      if (signal.aborted || this.task !== task) return stopped
      if (typeof source !== 'function' && this.current !== source)
        throw new SourceMismatch(
          { root: source.view.report.root, ignored: [], diagnostics: [] },
          { code: 'SOURCE_CHANGED', file: 'records.json', field: 'id' },
        )
      candidate.view.inboxScope = inboxScope(root.identity, candidate.view.collection.sourceId)
      if (typeof source === 'function' && this.connections) {
        // Once the durable replacement starts, a stop is too late.
        task.scanning = false
        try {
          const id = await this.connections.remember(
            root,
            candidate.view.collection.sourceId,
            resume?.locate ? saved : undefined,
          )
          if (!id) return changed
          candidate.view.connectionId = id
        } catch {
          return { status: 'error', error: { code: 'SAVE_FAILED' } }
        }
        if (signal.aborted || this.task !== task) return stopped
      } else if (typeof source !== 'function') {
        candidate.view.connectionId = source.view.connectionId
      }
      if (
        this.connections &&
        (await this.connections.examples()).some(
          (row) =>
            row.identity === root.identity && row.sourceId === candidate.view.collection.sourceId,
        )
      ) {
        candidate.view.example = true
        candidate.view.collection.label = 'Calendar Example'
        const calendar = candidate.inventory.projects.find(
          (p) => p.projectId === 'example-calendar',
        )
        const first = calendar?.records.find(
          (r) => r.uuid === 'a5a702cc-55ed-4476-8764-b583f466637c',
        )
        if (example && first) candidate.view.initialRecord = summary(first)
      }
      if (signal.aborted || this.task !== task) return stopped
      this.current = candidate
      void candidate.publishCache?.(() => this.current === candidate).catch(() => {})
      delete candidate.publishCache
      if (resume?.locate) void this.cache?.cleanup()
      this.watch?.publish(candidate, !refreshing)
      return { status: 'ok', data: candidate.view }
    } catch (error) {
      let failure = error instanceof ImportFailure ? error : undefined
      if (typeof source !== 'function' && this.current === source) {
        // Cancellation retains the screen, but must not retain a different source's grant.
        if (!(failure instanceof SourceMismatch) && failure?.message !== 'ROOT_UNAVAILABLE') {
          try {
            const projects = await verifySource(source)
            if (!signal.aborted && this.current === source)
              this.watch?.follow(projects.map((p) => p.path))
          } catch (check) {
            if (check instanceof SourceMismatch) failure = check
          }
        }
        // A folder may disappear during any pass. Even an unchanged path or
        // identical declaration cannot grant access to a replacement root.
        if (
          failure instanceof SourceMismatch ||
          failure?.message === 'ROOT_UNAVAILABLE' ||
          !(await verifyRoot(source.root).catch(() => undefined))
        ) {
          if (this.current === source) {
            this.current = undefined
            this.watch?.revoke()
          }
          if (!(failure instanceof SourceMismatch))
            failure = new ImportFailure(
              { root: source.view.report.root, ignored: [], diagnostics: [] },
              { code: 'ROOT_UNAVAILABLE', file: '.' },
            )
        }
      }
      if (signal.aborted) return stopped
      if (failure)
        return { status: 'error', error: { code: 'IMPORT_FAILED', report: failure.report } }
      return { status: 'error', error: { code: 'INTERNAL' } }
    } finally {
      if (this.task === task) {
        this.task = undefined
        if (!this.current) this.watch?.close()
        else this.watch?.finish()
      }
    }
  }

  private async readIntroductions(active: ActiveCollection, signal: AbortSignal) {
    for (const project of active.view.projects) {
      signal.throwIfAborted()
      const path = project.path + '/ABOUT.md'
      // A missing or unreadable optional document must not block the record list.
      const source = await readBoundedFile(active.root, path, 256 * 1024).catch(() => undefined)
      if (!source?.bytes?.length) continue
      const text = new TextDecoder('utf-8', { fatal: true })
      let markdown: string
      try {
        markdown = text.decode(source.bytes)
      } catch {
        continue
      }
      if (!markdown.trim()) continue
      project.introduction = markdown
      const links = await this.links(markdown, true).catch(() => null)
      if (!links?.length) continue
      const ref = randomUUID()
      const citations = evidenceDirectory(path, links)
      if (!citations.length) continue
      active.files.set(ref, {
        path,
        size: source.size,
        digest: createHash('sha256').update(source.bytes).digest('hex'),
        citations,
      })
      project.introductionLinks = citations.map((c) => ({ ...c, recordRef: ref }))
    }
  }

  private async canRead(active: ActiveCollection) {
    if (this.current !== active) return false
    try {
      await verifySource(active)
      return this.current === active
    } catch (error) {
      if (
        (error instanceof SourceMismatch ||
          !(await verifyRoot(active.root).catch(() => undefined))) &&
        this.current === active
      ) {
        this.current = undefined
        this.watch?.revoke()
      }
      return false
    }
  }

  listRecords: ReaderApi['listRecords'] = async ({ viewId, projectId, work }) => {
    const active = this.current
    if (!active || active.view.viewId !== viewId) return stale
    if (!(await this.canRead(active))) return stale
    const project = active.inventory.projects.find((project) => project.projectId === projectId)
    if (!project) return invalid
    const rows = project.records.map((record) =>
      work
        ? {
            ...summary(record),
            work: workSummary(record, (text) => createHash('sha256').update(text).digest('hex')),
          }
        : summary(record),
    )
    return { status: 'ok', data: rows.sort((a, b) => byNumber.compare(b.number, a.number)) }
  }

  getRecord: ReaderApi['getRecord'] = async ({ viewId, recordRef }) => {
    const active = this.current
    if (!active || active.view.viewId !== viewId) return stale
    const file = active.files.get(recordRef)
    if (!file) return invalid
    try {
      if (!(await this.canRead(active))) return stale
      const { text, digest } = await readSourceFile(active.root, file.path)
      // Navigation or a new import can revoke this view while the read is pending.
      if (file.digest !== digest || !(await this.canRead(active))) return stale
      const diagnostics = active.view.report.diagnostics.filter((item) => item.file === file.path)
      for (const project of active.inventory.projects) {
        const record = project.records.find((candidate) => candidate.recordRef === recordRef)
        if (record) {
          if (!file.citations) {
            // Only issue actions for occurrences in the verified source, never cached paths.
            const links = await this.links(text, false)
            if (!links) return stale
            if (this.current !== active) return stale
            const primary = new Map(
              project.records.map((item) => [
                active.files.get(item.recordRef)?.path,
                item.recordRef,
              ]),
            )
            file.webLinks ??= webDirectory({ viewId, recordRef }, text, links)
            file.citations ??= evidenceDirectory(file.path, links).map((item) => ({
              ...item,
              recordRef: primary.get(item.path),
            }))
          }
          const citations = file.citations
          const outline = projectOutline(record, active.view.recordLinks)
          const reading = projectReading(record, citations)
          const duplicate = summary(record).duplicateUuid
          const duplicates = duplicate
            ? active.inventory.projects
                .flatMap(({ projectId, records }) =>
                  records
                    .filter((item) =>
                      item.diagnostics.some(
                        (d) => d.code === 'duplicate-id' && d.value === duplicate,
                      ),
                    )
                    .map((item) => ({
                      projectId,
                      record: summary(item),
                      path: active.files.get(item.recordRef)!.path,
                    })),
                )
                .sort(
                  (a, b) =>
                    Number(b.record.recordRef === recordRef) -
                    Number(a.record.recordRef === recordRef),
                )
            : undefined
          const saved = await savedStatus(active, project.projectId, recordRef).catch(
            () => undefined,
          )
          if (!(await this.canRead(active))) return stale
          return {
            status: 'ok',
            data: {
              ...(saved?.length && { saved }),
              recordRef,
              text,
              diagnostics,
              reading,
              citations,
              ...(file.webLinks?.length && { webLinks: file.webLinks }),
              outline,
              duplicates,
            },
          }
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

  private async withEvidence<T>(
    viewId: string,
    recordRef: string,
    target: EvidenceTarget,
    run: (
      active: ActiveCollection,
      citation: EvidenceCitation,
    ) => Promise<Result<T, EvidenceError>>,
  ): Promise<Result<T, EvidenceError>> {
    const active = this.current
    if (!active || active.view.viewId !== viewId) return stale
    const file = active.files.get(recordRef)
    if (!file?.citations) return invalid
    const citation = selectCitation(file.citations, target)
    if (!citation) return invalid
    let missing: 'RECORD_MISSING' | 'EVIDENCE_MISSING' = 'RECORD_MISSING'
    try {
      if (!(await this.canRead(active))) return stale
      const owner = await readBoundedFile(active.root, file.path, file.size)
      if (
        active !== this.current ||
        !owner?.bytes ||
        createHash('sha256').update(owner.bytes).digest('hex') !== file.digest
      )
        return stale
      missing = 'EVIDENCE_MISSING'
      return await run(active, citation)
    } catch (error) {
      if (active !== this.current) return stale
      const { code } = error as NodeJS.ErrnoException
      if (code === 'ENOENT' || code === 'ENOTDIR')
        return { status: 'error', error: { code: missing } }
      if (code === 'EACCES') return { status: 'error', error: { code: 'ACCESS_DENIED' } }
      return { status: 'error', error: { code: 'INTERNAL' } }
    }
  }

  openEvidence: ReaderApi['openEvidence'] = async ({ viewId, recordRef, target }) =>
    this.withEvidence(viewId, recordRef, target, async (active, citation) => {
      const file = active.files.get(recordRef)!
      const result = await previewEvidence(active.root, citation, target, this.locate)
      if (result.status === 'ok' && result.data.kind === 'markdown') {
        const { text, fileId } = result.data
        const links = await this.links(text, true)
        if (!links) {
          if (!(await this.canRead(active))) return stale
          const { name, size } = result.data
          return { status: 'ok', data: { kind: 'source', name, size, fileId, text } }
        }
        const webLinks = webDirectory({ viewId, recordRef, fileId }, text, links)
        if (webLinks.length) {
          result.data.webLinks = webLinks
          file.attachmentLinks ??= new Map()
          file.attachmentLinks.set(fileId, new Set(webLinks.map((link) => link.request.linkId)))
        }
      }
      return (await this.canRead(active)) ? result : stale
    })

  revealEvidence: ReaderApi['revealEvidence'] = async ({ viewId, recordRef, fileId }) =>
    this.withEvidence(viewId, recordRef, { kind: 'file', fileId }, async (active, item) => {
      if (!this.external) return invalid
      if (!(await readBoundedFile(active.root, item.path, 0)) || this.current !== active)
        return stale
      this.external.reveal(join(active.root.path, item.path))
      return { status: 'ok', data: null }
    })

  openWebLink: ReaderApi['openWebLink'] = async ({ viewId, recordRef, fileId, linkId }) => {
    const active = this.current
    if (!active || active.view.viewId !== viewId) return stale
    if (!this.external) return invalid
    const file = active.files.get(recordRef)
    const issued = fileId
      ? file?.attachmentLinks?.get(fileId)?.has(linkId)
      : file?.webLinks?.some((link) => link.request.linkId === linkId)
    if (!issued) return invalid
    const result = fileId
      ? await this.openEvidence({ viewId, recordRef, target: { kind: 'file', fileId } })
      : await this.getRecord({ viewId, recordRef })
    if (result.status === 'error') return result
    if (active !== this.current || !('webLinks' in result.data)) return stale
    const match = result.data.webLinks?.find((link) => link.request.linkId === linkId)
    if (!match) return stale
    await this.external.open(match.href)
    return { status: 'ok', data: null }
  }

  cancel(id: string) {
    if (!this.task?.scanning || this.task.id !== id || this.task.controller.signal.aborted)
      return false
    this.watch?.consume()
    this.task.controller.abort()
    return true
  }

  reset() {
    this.watch?.close()
    this.task?.controller.abort()
    this.task = undefined
    this.current = undefined
  }
}
