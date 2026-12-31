import type { SyncRequest, SyncState } from './sync'
import type {
  Progress,
  ImportReport,
  ImportDiagnostic,
  ProjectDeclaration,
} from '@kiroku/records/report'
import type { AccountRequest, AccountResult } from './accounts'
import type { ChecksInput, ChecksOutput } from './checks'
import type { ReviewInput, ReviewOutput } from './review'
import type { InboxInput, InboxOutput } from './inbox'
import type { ActionsInput, ActionsOutput } from './actions'
import type { OfflineInput, OfflineOutput, OfflineScope } from './offline'
import type { RelatedInput, RelatedOutput } from './related'
import type { WorkInput, WorkOutput } from './github-work'
import type { DiagnosticsBridge } from './diagnostics'
import type { PreferenceBridge } from './preferences'
import type { Outline } from './records/outline'
import type { Assessment, RecordKind, ArchiveOutcome } from '@kiroku/records'
import type { Language } from './language'

export const layoutChannel = 'kiroku:layout'
export interface ReaderLayout {
  sidebar: number
  results: number
  collapsed: boolean
}
export const languageChannel = 'kiroku:system-language'

export type LanguageResult = { ok: true; data: Language } | { ok: false; error: 'invalid-request' }

export type GitHubCliHint =
  | { kind: 'configured'; host: 'github.com'; login: string }
  | { kind: 'unconfigured' }
  | { kind: 'unavailable' }

export type WorkScope = { repo: string; number?: number }

export interface GitHubApi {
  onLibraryDenied(listener: (version: string, scopes: OfflineScope[]) => void): () => void
  onGitHubAccessDenied(
    listener: (version: string, denied: WorkScope, started?: number) => void,
  ): () => void
  openTokenForm(input: { type: 'classic' | 'fine-grained' }): Promise<Result<null, CommonError>>
  githubAccounts(input: AccountRequest): Promise<Result<AccountResult, CommonError>>
  githubChecks(input: ChecksInput): Promise<Result<ChecksOutput, CommonError>>
  githubReview(input: ReviewInput): Promise<Result<ReviewOutput, CommonError>>
  githubInbox(input: InboxInput): Promise<Result<InboxOutput, CommonError>>
  githubActions(input: ActionsInput): Promise<Result<ActionsOutput, CommonError>>
  githubOffline(input: OfflineInput): Promise<Result<OfflineOutput, CommonError>>
  githubRelated(input: RelatedInput): Promise<Result<RelatedOutput, CommonError>>
  githubWork(input: WorkInput): Promise<Result<WorkOutput, CommonError>>
  onGitHubSessionEnded(listener: (version: string) => void): () => void
  getGitHubCliHint(): Promise<Result<GitHubCliHint, CommonError>>
}

export interface DesktopBridge
  extends ImportApi, ReaderApi, GitHubApi, PreferenceBridge, DiagnosticsBridge {
  sync(input: SyncRequest): Promise<Result<SyncState, CommonError>>
  getLayout: () => Promise<Result<ReaderLayout, CommonError>>
  saveLayout: (layout: ReaderLayout) => Promise<Result<ReaderLayout, CommonError>>
  getSystemLanguage: () => Promise<LanguageResult>
}

export type Result<T, E> = { status: 'ok'; data: T } | { status: 'error'; error: E }
export type CommonError = { code: 'INVALID_REQUEST' | 'ACCESS_DENIED' | 'INTERNAL' | 'IPC_FAILURE' }

export type { Progress, ImportReport, ImportDiagnostic }
export { isReferenceReason } from '@kiroku/records/report'
export type ImportProgress = Progress & { importId: string }

export type ExampleAction = 'open' | 'change' | 'create' | 'reconnect' | 'fresh' | 'reveal' | 'back'
export type ExamplePrompt =
  | { kind: 'existing'; path: string; count: number; edited?: number; added?: number }
  | { kind: 'occupied' | 'denied' | 'taken'; path: string; destination?: string; fresh?: boolean }
export type ExampleResult = OpenResult | { status: 'prompt'; data: ExamplePrompt }

export interface ConnectionList {
  firstUse?: boolean
  items: { id: string; label: string; path: string; inboxScope: string }[]
  last?: string
  cleanupPending: boolean
}

export type ResumeRequest = { connectionId: string; locate: boolean; language: Language }

export interface RecordLink {
  uuid?: string
  projectId: string
  recordRef: string
  number: string
  title?: string
  archived: boolean
  repo: string
  target: number
  url: string
  pull: boolean
  roles: { role: string; line: number }[]
}

export interface CollectionView {
  recordLinks?: RecordLink[]
  unresolvedTargets?: {
    recordRef: string
    line: number
    reason: 'missing-fix' | 'ambiguous-fixes' | 'unavailable-target'
  }[]
  example?: true
  initialRecord?: RecordSummary
  connectionId?: string
  inboxScope?: string
  viewId: string
  collection: { sourceId: string; label: string }
  projects: (ProjectDeclaration & {
    recordCount: number
    introduction?: string
    introductionLinks?: EvidenceCitation[]
  })[]
  report: ImportReport
}

type ImportError =
  | { code: 'IMPORT_FAILED'; report: ImportReport }
  | { code: 'IMPORT_CANCELED' | 'IMPORT_BUSY' | 'SAVE_FAILED' | 'BINDING_CHANGED' }

export type OpenResult = Result<CollectionView, CommonError | ImportError> | { status: 'canceled' }
export type RefreshResult = Result<CollectionView, ViewError | ImportError>
export type ImportRequest = { importId: string }
type CancelResult = Result<{ accepted: boolean }, CommonError>

export const channels = {
  sync: 'kiroku:sync',
  githubAccounts: 'kiroku:github-accounts',
  githubChecks: 'kiroku:github-checks',
  githubReview: 'kiroku:github-review',
  githubInbox: 'kiroku:github-inbox',
  githubActions: 'kiroku:github-actions',
  githubOffline: 'kiroku:github-offline',
  githubRelated: 'kiroku:github-related',
  githubWork: 'kiroku:github-work',
  libraryDenied: 'kiroku:library-denied',
  githubAccessDenied: 'kiroku:github-access-denied',
  githubSessionEnded: 'kiroku:github-session-ended',
  openTokenForm: 'kiroku:open-token-form',
  getGitHubCliHint: 'kiroku:github-cli-hint',
  calendarExample: 'kiroku:calendar-example',
  listConnections: 'kiroku:list-connections',
  disconnectCollection: 'kiroku:disconnect-collection',
  resumeCollection: 'kiroku:resume-collection',
  openCollection: 'kiroku:open-collection',
  refreshCollection: 'kiroku:refresh-collection',
  cancelImport: 'kiroku:cancel-import',
  progress: 'kiroku:import-progress',
  changed: 'kiroku:collection-changed',
  syncChanged: 'kiroku:sync-changed',
  cacheRebuilt: 'kiroku:cache-rebuilt',
  githubPower: 'kiroku:github-power',
  watchStatus: 'kiroku:watch-status',
  listRecords: 'kiroku:list-records',
  getRecord: 'kiroku:get-record',
  openEvidence: 'kiroku:open-evidence',
  revealEvidence: 'kiroku:reveal-evidence',
  openWebLink: 'kiroku:open-web-link',
} as const

export interface ImportApi {
  calendarExample(input: { action: ExampleAction }): Promise<ExampleResult>
  listConnections(): Promise<Result<ConnectionList, CommonError>>
  resumeCollection(input: ResumeRequest): Promise<OpenResult>
  disconnectCollection(input: {
    connectionId: string
  }): Promise<Result<boolean, CommonError | { code: 'SAVE_FAILED' | 'IMPORT_BUSY' }>>
  openCollection(): Promise<OpenResult>
  refreshCollection(input: { viewId: string; retryWatch?: true }): Promise<RefreshResult>
  cancelImport(input: ImportRequest): Promise<CancelResult>
  onCacheRebuilt(listener: () => void): () => void
  onSyncChanged(listener: (notice: { viewId: string }) => void): () => void
  onCollectionChanged(listener: (notice: { viewId: string }) => void): () => void
  onGitHubPower(listener: (sleeping: boolean) => void): () => void
  onWatchStatus(
    listener: (notice: { viewId: string; failed: boolean | 'revoked' }) => void,
  ): () => void
  onImportProgress(listener: (update: ImportProgress) => void): () => void
}

export interface Requests extends ReaderApi {
  sync: DesktopBridge['sync']
  githubAccounts: GitHubApi['githubAccounts']
  githubChecks: GitHubApi['githubChecks']
  githubReview: GitHubApi['githubReview']
  githubInbox: GitHubApi['githubInbox']
  githubActions: GitHubApi['githubActions']
  githubOffline: GitHubApi['githubOffline']
  githubRelated: GitHubApi['githubRelated']
  githubWork: GitHubApi['githubWork']
  openTokenForm: GitHubApi['openTokenForm']
  getGitHubCliHint(input: Record<string, never>): ReturnType<GitHubApi['getGitHubCliHint']>
  calendarExample(input: ImportRequest & { action: ExampleAction }): Promise<ExampleResult>
  listConnections(input: Record<string, never>): Promise<Result<ConnectionList, CommonError>>
  resumeCollection(input: ResumeRequest & ImportRequest): Promise<OpenResult>
  disconnectCollection: ImportApi['disconnectCollection']
  openCollection(input: ImportRequest): Promise<OpenResult>
  refreshCollection(
    input: ImportRequest & { viewId: string; retryWatch?: true },
  ): Promise<RefreshResult>
  cancelImport: ImportApi['cancelImport']
}

export interface RecordSummary {
  work?: ReturnType<typeof import('./records/work').workSummary>

  recordRef: string
  uuid?: string
  duplicateUuid?: string
  number: string
  title?: string
  type: RecordKind | 'unknown'
  lifecycle: 'active' | 'archived'
  archiveOutcome?: ArchiveOutcome
  assessment: Assessment
  conflict?: boolean
  decisionPending: boolean
  reviewHold: boolean
}

export interface ReadingText {
  text: string
  line: number
}

export interface Build {
  id: string
  label: string
}

export interface Attempt extends ReadingText {
  conditions?: string
  resultId?: string
  checkTarget?: string
  citationIds?: string[]
  name?: string
  day: string
  phase: string
  status: string
  build?: string
  dispositions: (ReadingText & {
    citationIds?: string[]
    stage: string
    action: string
    reason: string
    by?: string
    on?: string
  })[]
  reviewHold: boolean
}

export interface VerificationCase extends ReadingText {
  decisionId?: string
  id: string
  attempts: Attempt[]
  reuseGaps?: { target: string; reason: 'identity' | 'scope' | 'comparison' }[]
  reuses: (ReadingText & {
    pending?: boolean
    target: string
    sourceLine: number
    sections: { fragment: string; label: string }[]
    citationIds: string[]
  })[]
  reviewHold: boolean
}

export interface Reading {
  assessment?: ReadingText
  nextActions: (ReadingText & { when?: string })[]
  implementation: (ReadingText & { role?: string; ownership?: string })[]
  cases: VerificationCase[]
  builds: Build[]
  previous?: { cases: VerificationCase[]; builds: Build[] }
  currentBuild?: string
}

export interface EvidenceCitation {
  recordRef?: string
  localPath?: string
  citationId: string
  fileId: string
  label: string
  name: string
  path: string
  fragment?: string
  line: number
  start: number
  end: number
}

export type EvidenceTarget =
  | { kind: 'citation'; citationId: string }
  | { kind: 'file'; fileId: string; atCitationId?: string }

export interface WebRequest {
  viewId: string
  recordRef: string
  fileId?: string
  linkId: string
}

export interface WebLink {
  start: number
  end: number
  href: string
  request: WebRequest
}

export type HeadingLocation = { title: string; start: number; end: number; line: number }
export type EvidencePreview = { fileId: string; name: string; size: number } & (
  | { kind: 'markdown'; webLinks?: WebLink[]; text: string; heading?: HeadingLocation }
  | { kind: 'source'; text: string }
  | {
      kind: 'image'
      mime: 'image/png' | 'image/jpeg' | 'image/webp'
      bytes: Uint8Array
      width: number
      height: number
    }
  | { kind: 'excerpt'; head: string; tail: string }
  | {
      kind: 'details'
      reason:
        | 'too-large'
        | 'invalid-encoding'
        | 'unsupported'
        | 'invalid-image'
        | 'animated'
        | 'dimensions'
    }
)
export type EvidenceError = RecordError | { code: 'EVIDENCE_MISSING' | 'PASSAGE_NOT_FOUND' }

export interface DuplicateRecord {
  projectId: string
  record: RecordSummary
  path: string
}

export interface RecordDetail {
  saved?: {
    repo: string
    number: string
    kind: 'issue' | 'pull_request'
    state: 'open' | 'merged' | 'closed'
    isDraft?: boolean
    observedAt: string
  }[]
  webLinks?: WebLink[]
  outline: Outline
  duplicates?: DuplicateRecord[]
  citations: EvidenceCitation[]
  reading: Reading
  recordRef: string
  text: string
  diagnostics: ImportDiagnostic[]
}

type ViewError = CommonError | { code: 'STALE_VIEW' }
type RecordError = ViewError | { code: 'RECORD_MISSING' }

export interface ReaderApi {
  revealEvidence(input: {
    viewId: string
    recordRef: string
    fileId: string
  }): Promise<Result<null, EvidenceError>>
  openWebLink(input: WebRequest): Promise<Result<null, EvidenceError>>
  openEvidence(input: {
    viewId: string
    recordRef: string
    target: EvidenceTarget
  }): Promise<Result<EvidencePreview, EvidenceError>>
  listRecords(input: {
    work?: boolean
    viewId: string
    projectId: string
  }): Promise<Result<RecordSummary[], ViewError>>
  getRecord(input: {
    viewId: string
    recordRef: string
  }): Promise<Result<RecordDetail, RecordError>>
}
