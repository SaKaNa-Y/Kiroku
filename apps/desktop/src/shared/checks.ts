import * as z from 'zod/mini'

const positive = z.int().check(z.positive())
const id = z.uuidv4()
const sha = z.string().check(z.regex(/^[a-f\d]{40}$/))
const repo = z.string().check(
  z.regex(/^[a-z\d][a-z\d_-]{0,38}\/[a-z\d_.-]{1,100}$/i),
  z.refine((value) => !['.', '..'].includes(value.split('/')[1])),
)
const step = { reader: id, view: id }
const run = { reader: id, run: positive, attempt: positive }

export const checksInput = z.strictObject({
  version: id,
  request: z.discriminatedUnion('kind', [
    z.strictObject({ kind: z.literal('preference'), memoryOnly: z.optional(z.boolean()) }),
    z.strictObject({ kind: z.literal('overview'), reader: id, repo, number: positive }),
    z.strictObject({ kind: z.literal('history'), reader: id, earlier: z.optional(z.boolean()) }),
    z.strictObject({ kind: z.literal('runs'), reader: id, sha }),
    z.strictObject({
      kind: z.literal('notification'),
      reader: id,
      thread: z.string().check(z.regex(/^[1-9]\d{0,29}$/)),
      activity: id,
    }),
    z.strictObject({ kind: z.literal('actionsPage'), reader: id }),
    z.strictObject({ kind: z.literal('revision'), reader: id, sha }),
    z.strictObject({ kind: z.literal('attempt'), ...run }),
    z.strictObject({ kind: z.literal('browser'), ...run }),
    z.strictObject({
      kind: z.literal('source'),
      reader: id,
      sha,
      check: z.string().check(z.minLength(1), z.maxLength(256)),
      index: z.int().check(z.nonnegative()),
      path: z.string().check(z.minLength(1), z.maxLength(1024)),
      line: positive,
      browse: z.optional(z.boolean()),
    }),
    z.strictObject({ kind: z.literal('open'), ...run, view: id, job: positive, step: positive }),
    z.strictObject({ kind: z.literal('verify'), ...step }),
    z.strictObject({ kind: z.literal('advance'), ...step, approve: z.optional(z.boolean()) }),
    z.strictObject({
      kind: z.literal('rows'),
      ...step,
      start: positive,
      count: positive.check(z.maximum(200)),
      focus: z.optional(positive),
    }),
    z.strictObject({
      kind: z.literal('find'),
      ...step,
      start: positive,
      query: z.string().check(z.minLength(1), z.maxLength(256), z.regex(/^[^\r\n]+$/)),
    }),
    z.strictObject({ kind: z.literal('retry'), ...step, fromStart: z.boolean() }),
    z.strictObject({ kind: z.literal('cancel'), ...step }),
    z.strictObject({ kind: z.literal('close'), ...step }),
    z.strictObject({ kind: z.literal('release'), reader: id }),
  ]),
})
export type ChecksInput = z.infer<typeof checksInput>
export type ChecksRequest = ChecksInput['request']
export type CheckState = 'failed' | 'running' | 'passed' | 'skipped' | 'cancelled' | 'unknown'
export interface RunRef {
  id: number
  number: number
  attempt: number
  name: string
  sha: string
}
export interface CommitHistory {
  kind: 'history'
  head: string
  commits: string[]
  total?: number
  earlier: boolean
  partial: boolean
  changed?: boolean
}
export interface RunList {
  kind: 'runs'
  sha: string
  runs: RunRef[]
  partial: boolean
}
export interface NotificationRuns {
  kind: 'notification'
  runs: RunRef[]
  partial: boolean
  pull?: number
  attempt?: number
  actionsPage: boolean
}
export interface Annotation {
  path: string
  line: number
  end: number
  message: string
  level: 'failure' | 'warning' | 'notice'
  source: boolean
}
export interface CheckRow {
  id: string
  name: string
  provider: string
  external?: { address?: { host: string; url: string } }
  state: CheckState
  description: string
  annotations: Annotation[]
  partial: boolean
  run?: RunRef
  job?: number
}
export interface ChecksOverview {
  kind: 'overview'
  sha: string
  state: CheckState | 'none'
  checks: CheckRow[]
  partial: boolean
}
export interface Step {
  number: number
  name: string
  state: CheckState
  completed: boolean
}
export interface Job {
  id: number
  name: string
  labels: string[]
  state: CheckState
  steps: Step[]
}
export interface Attempt {
  kind: 'attempt'
  run: RunRef
  jobs: Job[]
  state: CheckState
  partial: boolean
}

export interface Block {
  start: number
  end: number
}

export interface LogRow {
  number: number
  text: string
  truncated: boolean
}

export interface Progress {
  kind: 'progress'
  phase: 'reading' | 'approval' | 'complete' | 'limit' | 'interrupted' | 'changed' | 'cancelled'
  storage: 'buffer' | 'temporary' | 'memory' | 'fallback'
  bytes: number
  cumulative: number
  lines: number
  first: number
  errors: Block[]
  groups: (Block & { name: string })[]
  truncated: boolean
  verifying: boolean
}
export type ChecksOutput =
  | ChecksOverview
  | Attempt
  | Progress
  | { kind: 'source'; path: string; sha: string; line: number; end: number; rows: LogRow[] }
  | CommitHistory
  | RunList
  | NotificationRuns
  | { kind: 'preference'; memoryOnly: boolean }
  | { kind: 'rows'; rows: LogRow[]; first: number }
  | { kind: 'find'; hits: number[]; next: number; partial: boolean }
  | { kind: 'done' }
  | {
      kind: 'error'
      revokedJob?: number
      reason: 'account' | 'limited' | 'unavailable' | 'access' | 'busy' | 'source' | 'expired'
    }
