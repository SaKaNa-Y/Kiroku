import * as z from 'zod/mini'

export const login = z.string().check(z.regex(/^[a-z0-9][a-z0-9_-]{0,38}$/i))
const version = z.uuidv4()

export const accountRequest = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('list') }),
  z.strictObject({ action: z.literal('list-cli') }),
  z.strictObject({ action: z.literal('verify-cli'), login, replacing: z.optional(version) }),
  z.strictObject({ action: z.literal('cancel') }),
  z.strictObject({ action: z.literal('confirm'), preview: version }),
  z.strictObject({ action: z.literal('recheck'), version }),
])
export type AccountRequest = z.infer<typeof accountRequest>

export const account = z.strictObject({
  host: z.literal('github.com'),
  id: z.int().check(z.positive()),
  login,
  version,
  method: z.literal('cli'),
  state: z.enum(['connected', 'paused']),
  notifications: z.enum(['eligible', 'unavailable', 'unknown']),
})
export type Account = z.infer<typeof account>

export type AccountResult =
  | { kind: 'accounts'; accounts: Account[] }
  | { kind: 'choices'; choices: { login: string; active: boolean }[] }
  | {
      kind: 'preview'
      next: Account
      previous?: Account
      review: 'unknown'
      repositories: 'unknown'
    }
  | { kind: 'cancelled' | 'stale' | 'rejected' | 'unavailable' | 'wrong-account' | 'save-failed' }
