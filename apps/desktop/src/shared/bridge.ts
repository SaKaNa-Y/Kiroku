import type { Assessment, RecordKind, ArchiveOutcome } from './records/facts'
import type { Language } from './language'

export const languageChannel = 'kiroku:system-language'

export type LanguageResult = { ok: true; data: Language } | { ok: false; error: 'invalid-request' }

export interface DesktopBridge extends ImportApi, ReaderApi {
  getSystemLanguage: () => Promise<LanguageResult>
}

export type Result<T, E> = { status: 'ok'; data: T } | { status: 'error'; error: E }
export type CommonError = { code: 'INVALID_REQUEST' | 'ACCESS_DENIED' | 'INTERNAL' | 'IPC_FAILURE' }

export type Progress =
  | { stage: 'scanning' | 'checking' }
  | { stage: 'parsing'; processed: number; total: number }
export type ImportProgress = Progress & { importId: string }

// These inventory diagnostics carry validated local IDs. Other values can contain private text.
export function isReferenceReason(reason?: string) {
  return (
    reason === 'unknown-case' ||
    reason === 'unknown-decision' ||
    reason === 'unknown-predecessor' ||
    reason === 'missing-owner'
  )
}

export interface ImportDiagnostic {
  code:
    | 'ROOT_UNAVAILABLE'
    | 'READER_UNAVAILABLE'
    | 'MISSING_DECLARATION'
    | 'INVALID_DECLARATION'
    | 'DUPLICATE_KEY'
    | 'WRONG_TYPE'
    | 'UNSUPPORTED_VERSION'
    | 'INVALID_ID'
    | 'DUPLICATE_PROJECT'
    | 'INVALID_PATH'
    | 'OVERLAPPING_PROJECTS'
    | 'INVALID_NAME'
    | 'INVALID_REPOSITORY'
    | 'UNREADABLE'
    | 'UNSAFE_PATH'
    | 'MISSING_RECORD'
    | 'RECORD_FIELD'
    | 'INCONSISTENT_INVENTORY'
    | 'SOURCE_CHANGED'
    | 'WORKER_FAILED'
  file: string
  line?: number
  projectId?: string
  field?: string
  reason?: string
  reference?: string
  declaredVersion?: number
  supportedVersion?: number
}

export interface ImportReport {
  root: string
  type?: 'records'
  version?: number
  counts?: {
    projects: number
    findings: number
    improvements: number
    explorations: number
    archive: number
  }
  diagnostics: ImportDiagnostic[]
  ignored: { path: string; reason: 'not-primary' | 'unknown-item' }[]
}

export interface ProjectDeclaration {
  projectId: string
  label: string
  path: string
  repositoryUrl?: string
}

export interface CollectionView {
  viewId: string
  collection: { sourceId: string; label: string }
  projects: (ProjectDeclaration & { recordCount: number })[]
  report: ImportReport
}

type ImportError =
  | { code: 'IMPORT_FAILED'; report: ImportReport }
  | { code: 'IMPORT_CANCELED' | 'IMPORT_BUSY' }

export type OpenResult = Result<CollectionView, CommonError | ImportError> | { status: 'canceled' }
export type ImportRequest = { importId: string }
type CancelResult = Result<{ accepted: boolean }, CommonError>

export const channels = {
  openCollection: 'kiroku:open-collection',
  cancelImport: 'kiroku:cancel-import',
  progress: 'kiroku:import-progress',
  listRecords: 'kiroku:list-records',
  getRecord: 'kiroku:get-record',
} as const

export interface ImportApi {
  openCollection(): Promise<OpenResult>
  cancelImport(input: ImportRequest): Promise<CancelResult>
  onImportProgress(listener: (update: ImportProgress) => void): () => void
}

export interface Requests extends ReaderApi {
  openCollection(input: ImportRequest): Promise<OpenResult>
  cancelImport: ImportApi['cancelImport']
}

export interface RecordSummary {
  recordRef: string
  uuid?: string
  number: string
  title?: string
  type: RecordKind | 'unknown'
  lifecycle: 'active' | 'archived'
  archiveOutcome?: ArchiveOutcome
  assessment: Assessment
  decisionPending: boolean
}

interface RecordDetail {
  recordRef: string
  text: string
  diagnostics: ImportDiagnostic[]
}

type ViewError = CommonError | { code: 'STALE_VIEW' }
type RecordError = ViewError | { code: 'RECORD_MISSING' }

export interface ReaderApi {
  listRecords(input: {
    viewId: string
    projectId: string
  }): Promise<Result<RecordSummary[], ViewError>>
  getRecord(input: {
    viewId: string
    recordRef: string
  }): Promise<Result<RecordDetail, RecordError>>
}
