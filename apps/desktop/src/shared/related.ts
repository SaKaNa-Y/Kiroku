import type { WorkScope } from './bridge'
import * as z from 'zod/mini'
import type { PullFacts } from '@kiroku/github-sync/work'

export const relatedInput = z.strictObject({
  version: z.uuidv4(),
  started: z.int().check(z.positive()),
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
  checks?: PullFacts['checks']
  closing?: true
  incoming?: true
  outgoing?: { comment?: string; digest?: string }
}

export interface RelatedGroup {
  kind: 'links'
  links: RelatedLink[]
  stack?: { base: string; position: number; entries: RelatedLink[] }
  partial: boolean
}
export function within(scope: WorkScope, item: Pick<RelatedLink, 'repo' | 'number'>) {
  return (
    scope.repo.toLowerCase() === item.repo.toLowerCase() &&
    (scope.number === undefined || scope.number === item.number)
  )
}

// Removing a layer would make all remaining positions untrustworthy.
export function omitDenied(group: RelatedGroup, scope: WorkScope): RelatedGroup {
  const links = group.links.filter((entry) => !within(scope, entry))
  const omitStack = group.stack?.entries.some((entry) => within(scope, entry))
  if (!omitStack && links.length === group.links.length) return group
  return { kind: 'links', links, stack: omitStack ? undefined : group.stack, partial: true }
}

export type RelatedOutput =
  | RelatedGroup
  | { kind: 'error'; reason: 'inaccessible' | 'limited' | 'unavailable' }
