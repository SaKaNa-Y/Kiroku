import {
  evaluate,
  maintainer,
  recommended,
  type Facts,
  type Rule,
} from '@kiroku/notification-rules'
import * as z from 'zod/mini'

const item = {
  activity: z.optional(z.uuidv4()),
  id: z.string().check(z.regex(/^[1-9]\d{0,29}$/)),
  updatedAt: z.iso.datetime({ offset: true }),
}

export const safeguards = [
  'mention',
  'review',
  'assignment',
  'reply',
  'bookmark',
  'failure',
  'security',
  'major',
] as const
const category = z.enum(maintainer)
const ruleId = z.union([category, z.uuidv4()])
const customRule = z
  .strictObject({
    id: z.uuidv4(),
    enabled: z.boolean(),
    effect: z.enum(['label', 'review', 'fold']),
    category: z.optional(category),
    repo: z.optional(z.string().check(z.regex(/^[\w-]+\/[\w.-]+$/), z.maxLength(200))),
    type: z.optional(z.string().check(z.regex(/^[a-zA-Z0-9_]{1,100}$/))),
    reason: z.optional(z.string().check(z.regex(/^[a-zA-Z0-9_]{1,100}$/))),
    author: z.optional(z.string().check(z.regex(/^[a-zA-Z0-9_-]{1,100}(?:\[bot\])?$/))),
    workflow: z.optional(z.int().check(z.positive())),
    olderThanDays: z.optional(z.int().check(z.positive(), z.maximum(3650))),
  })
  .check(
    z.refine(
      (rule) =>
        !!(
          rule.category ||
          rule.repo ||
          rule.type ||
          rule.reason ||
          rule.author ||
          rule.workflow ||
          rule.olderThanDays
        ),
    ),
  )

const nodeId = z.string().check(z.regex(/^[a-zA-Z0-9_+=/-]{1,256}$/))
export const sender = z.strictObject({
  repo: z.string().check(z.regex(/^[\w-]+\/[\w.-]+$/), z.maxLength(200)),
  repositoryId: nodeId,
  actorId: nodeId,
  login: z.string().check(z.regex(/^[a-zA-Z0-9_-]{1,100}(?:\[bot\])?$/)),
  type: z.enum(['User', 'Bot']),
  role: z.enum(['updater', 'reporter']),
})
export type Sender = z.infer<typeof sender>
export function sameSender(a: Sender, b: Sender) {
  return (
    a.repositoryId === b.repositoryId &&
    a.actorId === b.actorId &&
    a.type === b.type &&
    a.role === b.role
  )
}

export const ruleSettings = z.strictObject({
  enabled: z.boolean(),
  preset: z.enum(['recommended', 'maintainer']),
  disabled: z.array(category).check(z.maxLength(maintainer.length)),
  protect: z.array(z.enum(safeguards)).check(z.maxLength(safeguards.length)),
  inspectReports: z.optional(z.boolean()),
  senders: z.optional(z.array(sender).check(z.maxLength(100))),
  custom: z.array(customRule).check(
    z.maxLength(100),
    z.refine((rules) => new Set(rules.map((r) => r.id)).size === rules.length),
  ),
})
export type RuleSettings = z.infer<typeof ruleSettings>
export type CustomRule = z.infer<typeof customRule>
export const defaults: RuleSettings = {
  enabled: false,
  preset: 'recommended',
  disabled: [],
  protect: [...safeguards],
  custom: [],
}

export const inboxInput = z.strictObject({
  version: z.uuidv4(),
  request: z.discriminatedUnion('kind', [
    z.strictObject({ kind: z.literal('status') }),
    z.strictObject({ kind: z.literal('history'), ...item, cursor: z.optional(z.uuidv4()) }),
    z.strictObject({
      kind: z.literal('batch'),
      action: z.enum(['read', 'done', 'unsubscribe']),
      confirmed: z.literal(true),
      targets: z.array(z.strictObject(item)).check(z.minLength(1), z.maxLength(10000)),
    }),
    z.strictObject({ kind: z.literal('bookmarks'), id: z.optional(item.id) }),
    z.strictObject({ kind: z.literal('rules'), settings: ruleSettings }),
    z.strictObject({ kind: z.literal('dismissReturn') }),
    z.strictObject({ kind: z.literal('inspect'), id: z.optional(item.id) }),
    z.strictObject({ kind: z.literal('previewSender'), ...item, sender }),
    z.strictObject({ kind: z.literal('preview'), id: ruleId }),
    z.strictObject({
      kind: z.literal('authorize'),
      id: ruleId,
      preview: z.uuidv4(),
      remember: z.optional(z.boolean()),
      away: z.optional(z.boolean()),
      confirmed: z.literal(true),
    }),
    z.strictObject({ kind: z.literal('revoke'), id: ruleId }),
    z.strictObject({ kind: z.literal('pause'), paused: z.boolean() }),
    z.strictObject({ kind: z.literal('exception'), ...item, enabled: z.boolean() }),
    z.strictObject({ kind: z.literal('unavailable'), ...item }),
    z.strictObject({
      kind: z.literal('clearUnavailable'),
      id: item.id,
      until: z.int().check(z.positive()),
    }),
    z.strictObject({
      kind: z.literal('permission'),
      setting: z.enum(['read', 'manual', 'automatic']),
      enabled: z.boolean(),
    }),
    z.strictObject({ kind: z.literal('refresh'), automatic: z.optional(z.literal(true)) }),
    z.strictObject({ kind: z.literal('more'), done: z.boolean() }),
    z.strictObject({
      kind: z.literal('action'),
      ticket: z.optional(z.uuidv4()),
      ...item,
      action: z.enum(['read', 'done', 'save', 'unsave', 'displayed', 'clear', 'check']),
    }),
    z.strictObject({
      kind: z.literal('unsubscribe'),
      ...item,
      confirmed: z.literal(true),
      ticket: z.optional(z.uuidv4()),
    }),
    z.strictObject({
      kind: z.literal('snooze'),
      ...item,
      until: z.int().check(z.positive(), z.maximum(8640000000000000)),
      morning: z.optional(z.iso.date()),
    }),
  ]),
})

export type InboxInput = z.infer<typeof inboxInput>
export type ThreadWrite = 'read' | 'done' | 'unsubscribe'

export interface Signals {
  at: number
  facts: Partial<Facts>
  hasDraft?: boolean
  review?: boolean
  assigned?: boolean
  ownReply?: boolean
  identities?: Sender[]
  evidenceId?: string
  caution?:
    | 'dependencyUnknown'
    | 'activityUnknown'
    | 'reportUnknown'
    | 'reportChanged'
    | 'mixed'
    | 'missingRead'
  uncertain?: boolean
}
export interface InboxThread {
  activity?: string
  cached?: boolean
  id: string
  updatedAt: string
  repo: string
  kind: string
  reason: string
  title: string
  unread: boolean
  done: boolean
  number?: number
  target?: string
  commentUrl?: string
  otherComment?: string
  lastReadAt?: string
  saved?: boolean
  remindAt?: number
  morning?: string
  unknown?: ThreadWrite
  unsubscribed?: boolean
  detached?: boolean
  exception?: boolean
  ciDestination?: { kind: 'check-suites' | 'actions/runs'; id: number; attempt?: number }
  subject?: { kind: 'check-suites' | 'actions/runs' | 'releases'; id: number }
  signals?: Signals
  ruleAction?: { id: string; matches: string[]; outcome: InboxOutcome }
}

export interface InboxPermissions {
  read: boolean
  manual: boolean
  automatic: boolean
}

export interface InboxSnapshot {
  permissions: InboxPermissions
  receivedAt: number
  persistent: boolean
  unavailable?: boolean
  unavailableBookmarks?: string[]
  unavailableReminders?: { id: string; remindAt: number; morning?: string }[]
  cleanupPending?: boolean
  settings?: RuleSettings
  grants?: string[]
  canRemember?: boolean
  remembered?: string[]
  handleAway?: string[]
  reviewGrants?: { id: string; remember: boolean; away: boolean }[]
  returnReview?: string[]
  paused?: boolean
  canAuthorize?: boolean
  threads: InboxThread[]
  more: { active: boolean; done: boolean }
  partial: boolean
  donePartial: boolean
  lastComplete?: { count: number; at: number }
  nextPoll?: number
}

export type InboxOutcome =
  | 'ok'
  | 'denied'
  | 'stale'
  | 'failed'
  | 'unknown'
  | 'limited'
  | 'storage'
  | 'unavailable'
export interface InboxOutput {
  senderPreview?: Signals
  history?: {
    comments: { id: string; author?: string; createdAt: string; body: string }[]
    cursor?: string
  }
  ticket?: string
  outcome: InboxOutcome
  snapshot?: InboxSnapshot
  preview?: { id: string; token: string; count: number }
}

// A morning follows the local calendar when the device changes time zone.
// Custom reminders and relative intervals keep their exact instant.
export function reminderTime(item: { morning?: string; remindAt?: number }) {
  return item.morning ? new Date(item.morning + 'T09:00:00').getTime() : item.remindAt
}

type Enabled = Rule & { effect: CustomRule['effect']; custom: boolean }
// Only categories with independently verifiable provider evidence may be
// authorized. A future integration must ask again when it adds new evidence.
export function supportsAutomatic(rule: Pick<Enabled, 'category' | 'effect'>) {
  return rule.effect === 'fold' && !!rule.category && maintainer.includes(rule.category)
}

export function enabledRules(settings: RuleSettings): Enabled[] {
  const preset = settings.preset === 'maintainer' ? maintainer : recommended
  return [
    ...preset
      .filter((category) => !settings.disabled.includes(category))
      .map((category): Enabled => ({ id: category, category, custom: false, effect: 'fold' })),
    ...settings.custom.filter((rule) => rule.enabled).map((rule) => ({ ...rule, custom: true })),
  ]
}

export type Protection =
  | (typeof safeguards)[number]
  | 'uncertain'
  | 'reminder'
  | 'draft'
  | 'exception'

function protections(item: InboxThread, settings: RuleSettings, now: number): Protection[] {
  const reasons: Protection[] = []
  if (item.exception) reasons.push('exception')
  if (item.remindAt) reasons.push('reminder')
  const { signals, reason } = item
  if (signals?.hasDraft) reasons.push('draft')
  const on = (id: (typeof safeguards)[number]) => settings.protect.includes(id)
  if (on('bookmark') && item.saved) reasons.push('bookmark')
  if (on('mention') && (reason === 'mention' || reason === 'team_mention')) reasons.push('mention')
  if (on('review') && (reason === 'review_requested' || signals?.review)) reasons.push('review')
  if (on('assignment') && (reason === 'assign' || signals?.assigned)) reasons.push('assignment')
  if (on('reply') && signals?.ownReply) reasons.push('reply')
  if (
    on('security') &&
    (reason.includes('security') ||
      reason === 'security_alert' ||
      signals?.facts.securityUpdate ||
      signals?.facts.dependency === 'security')
  )
    reasons.push('security')
  if (on('major') && (signals?.facts.majorUpgrade || signals?.facts.dependency === 'major'))
    reasons.push('major')
  const result = signals?.facts.conclusion
  if (
    on('failure') &&
    (reason === 'deployment' || (result && result !== 'success' && result !== 'cancelled'))
  )
    reasons.push('failure')
  if (
    item.unknown ||
    (item.ruleAction && item.ruleAction.outcome !== 'ok') ||
    !signals ||
    signals.hasDraft !== false ||
    signals.uncertain ||
    signals.at > now ||
    now - signals.at > 300_000
  )
    reasons.push('uncertain')
  return reasons
}

export function classify(item: InboxThread, settings: RuleSettings, now: number) {
  const facts: Facts = {
    ...item.signals?.facts,
    repo: item.repo,
    type: item.kind,
    reason: item.reason,
    unread: item.unread,
    activity: Date.parse(item.updatedAt),
  }
  const evaluations = enabledRules(settings).map((rule) => ({
    ...evaluate(rule, facts, now),
    rule,
  }))
  const matches = evaluations.filter(({ result }) => result === 'match')
  const custom = matches.filter(({ rule }) => rule.custom)
  const applicable = custom.length ? custom : matches
  const order = ['label', 'review', 'fold']
  const winner = applicable.sort(
    (a, b) => order.indexOf(a.rule.effect) - order.indexOf(b.rule.effect),
  )[0]
  const incomplete = evaluations.some(({ result }) => result === 'insufficient')
  const uncertain = evaluations.some(({ rule, result }) => rule.custom && result === 'insufficient')
  const reasons = protections(item, settings, now)
  if (uncertain && !reasons.includes('uncertain')) reasons.push('uncertain')
  return {
    matches,
    incomplete,
    blocked: reasons[0],
    reasons,
    caution: item.signals?.caution,
    winner: winner?.rule,
  }
}
