export type Progress =
  | { stage: 'scanning' | 'checking' }
  | { stage: 'parsing'; processed: number; total: number }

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
