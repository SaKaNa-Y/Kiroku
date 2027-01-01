import * as z from 'zod/mini'
import type { RunRef } from './checks'

const positive = z.int().check(z.positive())
const oid = z.string().check(z.regex(/^(?!0{40}$)[a-f\d]{40}$/))
const pull = {
  repo: z.string().check(z.regex(/^[a-z\d][a-z\d_-]{0,38}\/(?!\.{1,2}$)[a-z\d_.-]{1,100}$/i)),
  number: positive,
  id: z.string().check(z.regex(/^[\w+/=-]{1,256}$/)),
  head: oid,
}
const method = z.enum(['MERGE', 'SQUASH', 'REBASE'])
export const actionsInput = z.strictObject({
  version: z.uuidv4(),
  started: positive,
  request: z.discriminatedUnion('kind', [
    z.strictObject({
      kind: z.literal('rerun'),
      reader: z.uuidv4(),
      run: positive,
      attempt: positive,
    }),
    z.strictObject({ kind: z.literal('merge'), ...pull }),
    z.strictObject({ kind: z.literal('cleanup'), ...pull }),
    z.strictObject({ kind: z.literal('cancel'), ticket: z.uuidv4() }),
    z.strictObject({
      kind: z.literal('confirm'),
      ticket: z.uuidv4(),
      confirmed: z.literal(true),
      method: z.optional(method),
    }),
  ]),
})
export type ActionsInput = z.infer<typeof actionsInput>
export type ActionRequest = ActionsInput['request']
export type ActionStart = Extract<ActionRequest, { kind: 'rerun' | 'merge' | 'cleanup' }>
export type MergeMethod = z.infer<typeof method>
export type ActionTarget = { repo: string; number: number }
interface Destination extends ActionTarget {
  id: string
  head: string
  source: string
  branch: string
}
export type ActionPlan = Destination &
  (
    | {
        kind: 'merge'
        base: string
        baseName: string
        methods: MergeMethod[]
        automaticDeletion: boolean
      }
    | { kind: 'cleanup'; mergedAt: string; mergeCommit: string }
    | { kind: 'rerun'; run: RunRef; failed: string[] }
  )
export type ActionFailure =
  | 'stale'
  | 'denied'
  | 'attemptDenied'
  | 'unavailable'
  | 'limited'
  | 'uncertain'
  | 'blocked'
  | 'automatic'
  | 'protected'
  | 'shared'
  | 'missing'
  | 'expired'
  | 'inProgress'
export type ActionsOutput =
  | { kind: 'preview'; ticket: string; plan: ActionPlan }
  | { kind: 'sent'; action: ActionPlan['kind'] }
  | { kind: 'cancelled' }
  | { kind: 'error'; reason: ActionFailure }
