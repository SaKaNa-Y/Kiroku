import type { WorkRequest, WorkResult } from '@kiroku/github-sync/work'
import * as z from 'zod/mini'

export type WorkInput = {
  version: string
  started?: number
  request: WorkRequest | { kind: 'browser'; url: string }
}
export type WorkOutput = WorkResult | { kind: 'opened' }

export const workInput: z.ZodMiniType<WorkInput> = z.strictObject({
  version: z.uuidv4(),
  started: z.optional(z.int().check(z.positive())),
  request: z.discriminatedUnion('kind', [
    z.strictObject({ kind: z.literal('overview') }),
    z.strictObject({
      kind: z.literal('resume'),
      id: z.string().check(z.regex(/^[\w+/=-]{1,256}$/)),
    }),
    z.strictObject({
      kind: z.literal('more'),
      role: z.enum(['authored', 'reviews', 'assigned']),
      cursor: z.string().check(z.minLength(1), z.maxLength(1024)),
    }),
    z.strictObject({
      kind: z.literal('read'),
      target: z.string().check(z.minLength(1), z.maxLength(2048)),
    }),
    z.strictObject({
      kind: z.literal('browser'),
      url: z.string().check(z.minLength(1), z.maxLength(2048)),
    }),
  ]),
})
