import * as z from 'zod/mini'

const viewId = z.uuidv4()
const preview = z.uuidv4()
export const syncGrants = z
  .strictObject({
    managed: z.boolean(),
    read: z.boolean(),
    write: z.boolean(),
    commit: z.boolean(),
    archive: z.optional(z.boolean()),
    verifyRemote: z.optional(z.boolean()),
    frequency: z.enum(['off', 'auto', '5', '15', '30', '60']),
    privateSources: z
      .array(
        z
          .string()
          .check(
            z.regex(/^https:\/\/github\.com\/[A-Za-z0-9_-]+\/(?!\.{1,2}$)[A-Za-z0-9_.-]+$/),
            z.maxLength(256),
          ),
      )
      .check(z.maxLength(100)),
  })
  .check(
    z.refine(
      (grants) =>
        (!grants.write || grants.managed) &&
        (!grants.verifyRemote || (grants.read && grants.write)) &&
        (!grants.archive || (grants.commit && grants.read)) &&
        (!grants.commit || grants.write) &&
        (!grants.privateSources.length || grants.write) &&
        (grants.frequency === 'off' || (grants.managed && grants.read)),
    ),
  )
export type SyncGrants = z.infer<typeof syncGrants>
export const syncRequest = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('status'), viewId, previewId: z.optional(preview) }),
  z.strictObject({ action: z.literal('compare'), viewId, correction: z.uuidv4() }),
  z.strictObject({ action: z.literal('archive'), viewId }),
  z.strictObject({ action: z.literal('start'), viewId }),
  z.strictObject({ action: z.literal('retry'), viewId }),
  z.strictObject({ action: z.literal('dismiss'), viewId, plan: z.uuidv4() }),
  z.strictObject({ action: z.literal('configure'), viewId, grants: syncGrants }),
  z.strictObject({ action: z.literal('confirm'), viewId, preview }),
  z.strictObject({ action: z.literal('cancel'), viewId, preview }),
])
export type SyncRequest = z.infer<typeof syncRequest>

export interface SyncSummary {
  at: number
  checked: number
  changed: number
  commit?: string
  archiveCommit?: string
}

interface Criteria {
  status: 'review' | 'unknown' | 'match'
  checks: {
    rule: 'tree' | 'runtime' | 'dependencies' | 'inputs'
    result: 'same' | 'changed' | 'unknown'
  }[]
}

export interface ArchiveCorrection {
  id: string
  uuid: string
  at: number
  url: string
  previous: string
  corrected: string
  original: string
  cases: (Criteria & {
    decisionId: string
    caseId: string
    from: string
    tested: string
    line: number
    resultLine: number
    reason?: string
    check?: string
    missingRules: boolean
    retest: boolean
    current?: Criteria
  })[]
  gap: boolean
}

export interface SyncState {
  corrections?: ArchiveCorrection[]
  grants: SyncGrants
  folder: string
  stage: 'idle' | 'checking' | 'saving' | 'preview' | 'blocked' | 'failed' | 'waiting'
  pending: number
  dismissible?: string
  checked?: number
  retryAt?: number
  retryScheduled?: boolean
  latestManual?: SyncSummary
  latestChange?: SyncSummary
  canArchive?: boolean
  archiveResult?: 'noArchive' | 'needMerge'
  preview?: {
    id: string
    revised?: boolean
    changes: {
      projectId: string
      path: string
      before: string | null
      after: string | null
      targets: string[]
      revised?: boolean
    }[]
  }
  archiveNotes?: { path: string; reason: 'revision' | 'cases' | 'snapshot'; cases?: string[] }[]
  /** Only confirmed observations for current merge conditions in this authorized view. */
  waits?: {
    uuid: string
    line: number
    url: string
    state: 'open' | 'closed' | 'merged'
  }[]
  reminders?: {
    projectId: string
    uuid: string
    title: string
    line: number
    description?: string
    closed: boolean
  }[]
  problems?: { reason: string; url?: string; projectId?: string }[]
  exposure?: null | { files: number; history: number; paths: string[] }
  destination?: 'public' | 'private' | 'no-remote' | 'unknown'
}
