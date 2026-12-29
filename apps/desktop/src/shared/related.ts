import * as z from 'zod/mini'

export const relatedInput = z.strictObject({
  version: z.uuidv4(),
  request: z.strictObject({
    id: z.string().check(z.regex(/^[\w+/=-]{1,256}$/)),
    repo: z.string().check(z.maxLength(256), z.regex(/^[\w-]+\/(?!\.{1,2}$)[\w.-]+$/)),
    number: z.int().check(z.positive(), z.maximum(2147483647)),
    pull: z.boolean(),
  }),
})
export type RelatedInput = z.infer<typeof relatedInput>
export type RelatedLink = RelatedInput['request'] & {
  title: string
  state: 'OPEN' | 'CLOSED' | 'MERGED'
  closing?: true
  incoming?: true
  outgoing?: { comment?: string }
}
export interface RelatedGroup {
  kind: 'links'
  links: RelatedLink[]
  stack?: { base: string; position: number; entries: RelatedLink[] }
  partial: boolean
}
export type RelatedOutput =
  | RelatedGroup
  | { kind: 'error'; reason: 'inaccessible' | 'limited' | 'unavailable' }
