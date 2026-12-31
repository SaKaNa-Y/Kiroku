import * as z from 'zod/mini'

const oid = z.string().check(z.regex(/^[a-f0-9]{40}$/))
const id = z.string().check(z.regex(/^[\w+/=-]{1,256}$/))
const path = z.string().check(z.minLength(1), z.maxLength(4096))
const line = z.int().check(z.positive(), z.maximum(2147483647))
const side = z.enum(['LEFT', 'RIGHT'])
const text = z.string().check(z.maxLength(60000))
const revision = z.strictObject({ base: oid, head: oid })
const message = { body: text, revision }
const lineDraft = z.strictObject({
  id: z.uuidv4(),
  ...message,
  path,
  side,
  line,
  start: line,
})
const target = {
  repo: z.string().check(z.regex(/^[a-z0-9][a-z0-9_-]{0,38}\/(?!\.{1,2}$)[a-z0-9_.-]{1,100}$/i)),
  number: line,
  id,
}
const selected = z.array(z.uuidv4()).check(z.maxLength(100))
export const reviewAction = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('comment') }),
  z.strictObject({ kind: z.literal('reply'), thread: id }),
  z.strictObject({ kind: z.literal('resolve'), thread: id, resolved: z.boolean() }),
  z.strictObject({ kind: z.literal('pending'), selected }),
  z.strictObject({
    kind: z.literal('submit'),
    selected,
    verdict: z.enum(['COMMENT', 'APPROVE', 'REQUEST_CHANGES']),
  }),
])
export const localReview = z.strictObject({
  summary: z.optional(z.strictObject(message)),
  comment: z.optional(z.strictObject(message)),
  replies: z.array(z.strictObject({ ...message, thread: id })).check(z.maxLength(200)),
  lines: z.array(lineDraft).check(z.maxLength(200)),
  viewed: z
    .array(z.strictObject({ path, version: z.string().check(z.regex(/^[a-f0-9]{64}$/)) }))
    .check(z.maxLength(3000)),
})
const snapshot = z.uuidv4()
const generation = z.uuidv4()
export const reviewInput = z.strictObject({
  version: z.uuidv4(),
  request: z.discriminatedUnion('kind', [
    z.strictObject({ kind: z.literal('open'), ...target }),
    z.strictObject({ kind: z.literal('compare'), snapshot, from: oid }),
    z.strictObject({ kind: z.literal('save'), snapshot, generation, local: localReview }),
    z.strictObject({ kind: z.literal('preview'), snapshot, generation, action: reviewAction }),
    z.strictObject({
      kind: z.literal('confirm'),
      snapshot,
      ticket: z.uuidv4(),
      confirmed: z.literal(true),
    }),
    z.strictObject({
      kind: z.literal('checked'),
      snapshot,
      generation,
      confirmed: z.literal(true),
    }),
  ]),
})
export type ReviewInput = z.infer<typeof reviewInput>
export type ReviewRequest = ReviewInput['request']
export type ReviewTarget = Omit<Extract<ReviewRequest, { kind: 'open' }>, 'kind'>
export type ReviewAction = z.infer<typeof reviewAction>
export type ReviewLocal = z.infer<typeof localReview>
export type LineDraft = ReviewLocal['lines'][number]
export type Revision = LineDraft['revision']
export type Side = LineDraft['side']

export interface PatchHunk {
  oldStart: number
  newStart: number
  header: string
  lines: string[]
}
export interface ReviewFile {
  path: string
  previous?: string
  status: string
  additions: number
  deletions: number
  version: string
  hunks: PatchHunk[]
}
export interface Discussion {
  id: string
  path: string
  line: number | null
  startLine: number | null
  originalCommit: string | null
  originalLine: number | null
  originalStartLine: number | null
  diffSide: Side
  startDiffSide: Side | null
  isOutdated: boolean
  isResolved: boolean
  viewerCanReply: boolean
  viewerCanResolve: boolean
  viewerCanUnresolve: boolean
  excerpt: string
  comments: { id: string; author: string; body: string }[]
}
interface PendingReview {
  id: string
  body: string
  head: string | null
  comments: {
    id: string
    body: string
    path: string
    line: number | null
    startLine: number | null
    outdated: boolean
    subjectType: 'LINE' | 'FILE'
    diffSide?: Side
    startDiffSide?: Side
  }[]
}
export interface ReviewRemote extends Revision {
  baseName: string
  canComment: boolean
  write: boolean
  mine: boolean
  open: boolean
  partial: boolean
  changedFiles: number
  last: string | null
  commits: { oid: string; messageHeadline: string }[]
  pending: PendingReview | null
  threads: Discussion[]
}
export type Interval =
  | { kind: 'changes'; from: string; files: ReviewFile[] }
  | { kind: 'fallback'; reason: 'history' | 'incomplete' | 'unavailable' | 'unchanged' }
export interface ReviewState {
  local: ReviewLocal
  generation: string
  uncertain?: ReviewAction
}
export interface ReviewData extends ReviewRemote, ReviewState {
  unsaved?: boolean
  conflictingEdit?: ReviewLocal
  snapshot: string
  files: ReviewFile[]
  interval?: Interval
  storage: boolean
}
export type ReviewFailure =
  | 'stale'
  | 'denied'
  | 'unavailable'
  | 'storage'
  | 'invalid'
  | 'uncertain'
  | 'incomplete'
  | 'partial'
export type ReviewOutput =
  | { kind: 'opened'; data: ReviewData }
  | { kind: 'compared'; interval: Interval }
  | { kind: 'saved'; generation: string }
  | { kind: 'preview'; ticket: string }
  | { kind: 'sent'; completed: number }
  | { kind: 'error'; reason: ReviewFailure; completed?: number; revoked?: true }

export function sameRevision(a: Revision, b: Revision) {
  return a.head === b.head && a.base === b.base
}

// Use the same file-side coordinates while editing and just before publishing.
export function validRange(hunk: PatchHunk, draft: Pick<LineDraft, 'start' | 'line' | 'side'>) {
  if (draft.start > draft.line || !Number.isInteger(draft.start) || !(draft.start > 0)) return false
  let position = draft.side === 'RIGHT' ? hunk.newStart : hunk.oldStart
  let found = false
  for (const line of hunk.lines) {
    if (line.startsWith('\\') || line.startsWith(draft.side === 'RIGHT' ? '-' : '+')) continue
    // GitHub puts context lines on the right.
    const allowed = draft.side === 'RIGHT' || line.startsWith('-')
    if (position === draft.start) found = allowed
    if (position === draft.line) return found && allowed
    position++
  }
  return false
}
