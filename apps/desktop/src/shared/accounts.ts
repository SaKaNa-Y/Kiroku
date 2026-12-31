import type { VerificationPlan } from './verification'
import * as z from 'zod/mini'

export const login = z.string().check(z.regex(/^[a-z0-9][a-z0-9_-]{0,38}$/i))
const version = z.uuidv4()

export const cleanupOptions = z.strictObject({
  bookmarks: z.boolean(),
  reminders: z.boolean(),
  copies: z.optional(z.boolean()),
  follows: z.optional(z.boolean()),
})
export type CleanupOptions = z.infer<typeof cleanupOptions>

export const accountRequest = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('list'), restore: z.optional(z.literal(true)) }),
  z.strictObject({ action: z.literal('open-profile'), version }),
  z.strictObject({
    action: z.literal('avatar'),
    version,
    mode: z.enum(['cached', 'refresh', 'manual']),
  }),
  z.strictObject({ action: z.literal('list-cli') }),
  z.strictObject({ action: z.literal('verify-cli'), login, replacing: z.optional(version) }),
  z.strictObject({
    action: z.literal('verify-token'),
    token: z.string().check(z.maxLength(512), z.regex(/^(ghp_|github_pat_)[A-Za-z0-9_]+$/)),
    remember: z.optional(z.boolean()),
    replacing: z.optional(version),
  }),
  z.strictObject({ action: z.literal('removal-info'), version }),
  z.strictObject({
    action: z.literal('remove'),
    version,
    confirmed: z.literal(true),
    cleanup: z.optional(cleanupOptions),
  }),
  z.strictObject({ action: z.literal('cancel') }),
  z.strictObject({ action: z.literal('confirm'), preview: version }),
  z.strictObject({ action: z.literal('recheck'), version, manual: z.optional(z.boolean()) }),
])
export type AccountRequest = z.infer<typeof accountRequest>

export const account = z.strictObject({
  host: z.literal('github.com'),
  id: z.int().check(z.positive()),
  login,
  version,
  name: z.optional(z.string().check(z.maxLength(128))),
  avatarUrl: z.optional(z.string().check(z.maxLength(2048))),
  method: z.enum(['cli', 'classic', 'fine-grained']),
  sessionOnly: z.optional(z.literal(true)),
  state: z.enum(['connected', 'paused', 'locked', 'removing']),
  status: z.optional(
    z.enum([
      'connected',
      'offline',
      'unreachable',
      'unavailable',
      'rate-limited',
      'permission',
      'failed',
      'rejected',
      'cli-missing',
      'locked',
    ]),
  ),
  verifiedAt: z.optional(z.int().check(z.nonnegative())),
  retryAt: z.optional(z.int().check(z.nonnegative())),
  notifications: z.enum(['eligible', 'unavailable', 'unknown']),
})
export type Account = z.infer<typeof account>

export type AccountResult =
  | { kind: 'rate-limited'; retryAt: number }
  | { kind: 'accounts'; accounts: Account[]; plan?: VerificationPlan; deactivationNotSaved?: true }
  | { kind: 'removal-info'; bookmarks: number; reminders: number; copies: number; follows: number }
  | { kind: 'opened' }
  | { kind: 'avatar'; image?: string }
  | { kind: 'choices'; choices: { login: string; active: boolean }[] }
  | {
      kind: 'preview'
      next: Account
      previous?: Account
      liveEvents: 'unavailable' | 'unknown'
      review: 'unknown'
      repositories: 'unknown'
    }
  | {
      kind:
        | 'cancelled'
        | 'stale'
        | 'rejected'
        | 'unavailable'
        | 'wrong-account'
        | 'save-failed'
        | 'storage-unavailable'
        // Warn before quit. The previous connection may return on restart.
        | 'deactivation-not-saved'
        | 'cleanup-incomplete'
    }
