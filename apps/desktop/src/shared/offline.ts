import * as z from 'zod/mini'
import type { WorkActivity } from '@kiroku/github-sync/work'
import type { WorkScope } from './bridge'
import type { ReviewFile } from './review'

const key = z.uuidv4()
const id = z.string().check(z.regex(/^[\w+/=-]{1,256}$/))
export const offlineTarget = z.strictObject({
  id,
  repo: z.string().check(z.regex(/^[a-z0-9][a-z0-9_-]{0,38}\/(?!\.{1,2}$)[a-z0-9_.-]{1,100}$/i)),
  number: z.int().check(z.positive(), z.maximum(2147483647)),
  pull: z.boolean(),
})
const oid = z.string().check(z.regex(/^[a-f0-9]{40}$/))
const count = z.int().check(z.nonnegative())
export const activity = z.strictObject({
  id,
  title: z.string().check(z.maxLength(16384)),
  updatedAt: z.iso.datetime({ offset: true }),
  state: z.enum(['OPEN', 'CLOSED', 'MERGED']),
  comments: count,
  head: z.optional(oid),
  base: z.optional(oid),
  review: z.optional(z.nullable(z.enum(['APPROVED', 'CHANGES_REQUESTED', 'REVIEW_REQUIRED']))),
  reviews: z.optional(count),
  threads: z.optional(count),
}) satisfies z.ZodMiniType<WorkActivity>
export const offlineInput = z.strictObject({
  version: key,
  disconnected: z.optional(z.literal(true)),
  request: z.discriminatedUnion('kind', [
    z.strictObject({ kind: z.literal('list') }),
    z.strictObject({ kind: z.literal('open'), key }),
    z.strictObject({ kind: z.literal('seen'), activity }),
    z.strictObject({
      kind: z.literal('follow'),
      target: offlineTarget,
      activity: z.optional(activity),
    }),
    z.strictObject({ kind: z.literal('unfollow'), key }),
    z.strictObject({
      kind: z.literal('check'),
      key: z.optional(key),
      automatic: z.optional(z.literal(true)),
    }),
    z.strictObject({ kind: z.literal('save'), target: offlineTarget, diff: z.boolean() }),
    z.strictObject({ kind: z.literal('refresh'), key }),
    z.strictObject({ kind: z.literal('revalidate'), key, followOnly: z.optional(z.literal(true)) }),
    z.strictObject({ kind: z.literal('delete'), key, revision: key, confirmed: z.literal(true) }),
  ]),
})
export type OfflineInput = z.infer<typeof offlineInput>
export type OfflineRequest = OfflineInput['request']
export type OfflineTarget = z.infer<typeof offlineTarget>

export type OfflineScope = WorkScope | { id: string }
export function affected(target: OfflineTarget, scope: OfflineScope) {
  if ('id' in scope) return target.id === scope.id
  return (
    target.repo.toLowerCase() === scope.repo.toLowerCase() &&
    (scope.number === undefined || target.number === scope.number)
  )
}

const localKinds = ['list', 'open', 'seen', 'unfollow', 'delete'] as const
type LocalRequest = Extract<OfflineRequest, { kind: (typeof localKinds)[number] }>
export function isOfflineLocal(request: OfflineRequest): request is LocalRequest {
  return localKinds.some((kind) => kind === request.kind)
}

export const copyLimit = 8 * 1024 * 1024
export const storageLimit = 32 * 1024 * 1024
export const entryLimit = 250
export const checkInterval = 120_000

export interface SavedHeader extends OfflineTarget, WorkActivity {
  author: string | null
  files?: number
}

export function hidePreviews(list: OfflineList): OfflineList {
  return {
    ...list,
    attention: 0,
    cards: list.cards.map((card) => ({
      ...card,
      follow: card.follow && { locked: true as const },
    })),
  }
}

export interface PublishedComment {
  id: string
  author: string | null
  createdAt: string
  body: string
}
export const submittedStates = ['APPROVED', 'CHANGES_REQUESTED', 'COMMENTED', 'DISMISSED'] as const
export type SubmittedState = (typeof submittedStates)[number]
export interface OfflineConversation {
  body: string
  comments: PublishedComment[]
  reviews: (PublishedComment & { state: SubmittedState })[]
  threads: {
    id: string
    path: string
    line: number | null
    originalLine: number | null
    isResolved: boolean
    isOutdated: boolean
    comments: PublishedComment[]
  }[]
  files?: ReviewFile[]
}
export interface CopyDetails {
  header: SavedHeader
  syncedAt: number
  diff: boolean
  missingPatches: number
}
export type Change = 'state' | 'head' | 'review' | 'comments' | 'updated'
interface FollowDetails {
  header: SavedHeader
  checkedAt: number
  lastRead?: number
  changes: Change[]
}
type Visibility<T> = { locked: true } | ({ locked: false } & T)
export interface OfflineCard {
  key: string
  copy?: Visibility<CopyDetails> & { bytes: number; revision: string }
  follow?: Visibility<FollowDetails>
}

export interface OfflineCounts {
  copies: number
  follows: number
  attention: number
  bytes: number
}

export interface OfflineList extends OfflineCounts {
  cards: OfflineCard[]
}

export interface OfflineOutput {
  outcome:
    | 'ok'
    | 'locked'
    | 'unavailable'
    | 'denied'
    | 'limited'
    | 'storage'
    | 'capacity'
    | 'incomplete'
    | 'changed'
    | 'stale'
  list?: OfflineList
  opened?: { key: string; revision: string; conversation: OfflineConversation }
}

export function destination(header: OfflineTarget) {
  return (
    'https://github.com/' +
    header.repo +
    '/' +
    (header.pull ? 'pull' : 'issues') +
    '/' +
    header.number
  )
}
