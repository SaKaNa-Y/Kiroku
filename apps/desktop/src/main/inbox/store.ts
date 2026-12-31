import { readPoint } from './activity'
import { join } from 'node:path'
import { lstat, readFile } from 'node:fs/promises'
import writeFileAtomic from 'write-file-atomic'
import * as z from 'zod/mini'
import { defaults, ruleSettings } from '../../shared/inbox'
import type { Account } from '../../shared/accounts'
import { protect, unlock, type TokenStorage } from '../token-storage'

const threadId = z.string().check(z.regex(/^[1-9]\d{0,29}$/))
const controls = z.strictObject({
  read: z.boolean(),
  manual: z.boolean(),
  automatic: z.boolean(),
})

const grant = z.strictObject({
  id: z.string().check(z.maxLength(100)),
  remember: z.boolean(),
  away: z.boolean(),
  since: z.int().check(z.nonnegative()),
})

// A change to rule semantics must never silently expand a remembered grant.
const ruleRevision = 2
const automation = z.strictObject({
  revision: z.int(),
  paused: z.boolean(),
  grants: z.array(grant).check(z.maxLength(128)),
  review: z.array(grant).check(z.maxLength(128)),
  quitAt: z.optional(z.int().check(z.positive())),
})
export function noGrants(paused = false): z.infer<typeof automation> {
  return { revision: ruleRevision, paused, grants: [], review: [] }
}

const file = z.strictObject({
  automation: z._default(automation, () => noGrants()),
  accountId: z.int().check(z.positive()),
  version: z.uuidv4(),
  permissions: controls,
  readPoints: z.optional(z.array(readPoint).check(z.maxLength(128))),
  rules: z._default(ruleSettings, defaults),
  exceptions: z._default(z.array(threadId), []),
  bookmarks: z.array(
    z.strictObject({
      id: threadId,
      repo: z.string().check(z.regex(/^[\w-]+\/[\w.-]+$/)),
      bound: z.optional(z.uuidv4()),
      kind: z.string().check(z.maxLength(100)),
      number: z.optional(z.int().check(z.positive())),
    }),
  ),
  reminders: z.array(
    z.strictObject({
      id: threadId,
      remindAt: z.int().check(z.positive()),
      morning: z.optional(z.iso.date()),
    }),
  ),
})

export type Local = z.infer<typeof file>
export const disabled = { read: false, manual: false, automatic: false }

// A cleanup and a pending change to this account's shortcuts must not overwrite
// one another. A different account never waits for this file.
const pending = new Map<string, Promise<void>>()
// Keep the previous selection for an in-process credential change. This
// reference can explain a choice but can never authorize a request.
const sessionChoices = new Map<string, Local['automation']['grants']>()
// A failed revocation stays effective across frames. Retry it on clean exit
// before stamping any absence. Never use this map to authorize a write.
const stops = new Map<
  string,
  { version: string; paused: boolean; ids: Set<string>; read: boolean }
>()
export async function serial<T>(
  directory: string,
  account: Account,
  work: (path: string) => Promise<T>,
) {
  const path = join(directory, 'inbox-' + account.id + '.json')
  const result = (pending.get(path) ?? Promise.resolve()).then(() => work(path))
  const finished = result.then(
    () => {},
    () => {},
  )
  pending.set(path, finished)
  try {
    return await result
  } finally {
    if (pending.get(path) === finished) pending.delete(path)
  }
}

async function stored(path: string, storage: TokenStorage | undefined, accountId: number) {
  const stat = await lstat(path).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'ENOENT') throw error
  })
  if (!stat) return
  if (!stat.isFile() || stat.size > 16 * 1024 * 1024) throw new Error('Invalid Inbox store')
  const plain = await unlock(storage, await readFile(path, 'utf8'))
  const local = file.parse(JSON.parse(plain.token))
  if (local.accountId !== accountId) throw new Error('Mismatched Inbox store')
  const stop = stops.get(path)
  if (stop?.version === local.version) {
    local.automation.grants = local.automation.grants.filter((grant) => stop.ids.has(grant.id))
    local.automation.paused ||= stop.paused
    if (!stop.read) local.permissions = disabled
    delete local.automation.quitAt
  }
  return local
}

export async function load(
  path: string,
  storage: TokenStorage | undefined,
  account: Account,
): Promise<Local> {
  const { id: accountId, version } = account
  const local = await stored(path, storage, accountId)
  if (!local)
    return {
      accountId,
      version,
      automation: noGrants(),
      permissions: disabled,
      bookmarks: [],
      reminders: [],
      rules: defaults,
      exceptions: [],
    }
  const changed = version !== local.version || account.sessionOnly
  const saved = local.automation
  if (changed || account.method === 'cli' || saved.revision !== ruleRevision) {
    // CLI credentials stay in memory. A new credential lifetime cannot prove
    // continuity from the login, OAuth scopes or account version.
    local.automation = {
      ...noGrants(saved.paused),
      review: [...saved.review, ...saved.grants, ...(sessionChoices.get(path) ?? [])],
    }
  } else {
    saved.grants = saved.grants.filter((grant) => grant.remember)
  }
  if (changed) {
    local.version = version
    local.permissions = disabled
    delete local.readPoints
  } else if (account.method === 'cli') {
    // A CLI token can rotate without changing the account's public version.
    delete local.readPoints
    local.permissions = { ...disabled, read: local.permissions.read }
  }
  return local
}

export async function save(
  path: string,
  storage: TokenStorage,
  next: Local,
  sessionOnly = false,
  stopping = false,
) {
  if (stopping)
    stops.set(path, {
      version: next.version,
      read: next.permissions.read,
      paused: next.automation.paused,
      ids: new Set(next.automation.grants.map(({ id }) => id)),
    })
  const data = file.parse(sessionOnly ? { ...next, permissions: disabled } : next)
  const choices = data.automation.grants.filter((entry) => !entry.remember)
  data.automation.grants = data.automation.grants.filter((entry) => entry.remember && !sessionOnly)
  const ciphertext = await protect(storage, JSON.stringify(data))
  if (ciphertext.length > 16 * 1024 * 1024) throw new Error('Inbox store is full')
  await writeFileAtomic(path, ciphertext, { mode: 0o600 })
  stops.delete(path)
  if (choices.length) sessionChoices.set(path, choices)
  else sessionChoices.delete(path)
}

// Stamp the encrypted account state only on a clean exit. Without this
// boundary, a later start cannot distinguish an absence from an old backlog.
export function markInboxExit(directory: string, storage: TokenStorage, account: Account) {
  return serial(directory, account, async (path) => {
    try {
      const data = await stored(path, storage, account.id)
      if (data?.version !== account.version) return true
      if (stops.has(path)) await save(path, storage, data)
      else if (data.automation.grants.some((g) => g.remember)) {
        data.automation.quitAt = Date.now()
        await save(path, storage, data)
      }
      return true
    } catch {
      return !stops.has(path)
    }
  })
}

export function inboxSignOut(
  directory: string,
  storage: TokenStorage | undefined,
  account: Account,
  remove?: { bookmarks: boolean; reminders: boolean },
) {
  return serial(directory, account, async (path) => {
    if (remove) sessionChoices.delete(path)
    // Inspect the saved payload before applying the session's narrower defaults.
    const data = await stored(path, storage, account.id)
    if (!data) return { bookmarks: 0, reminders: 0 }
    const counts = { bookmarks: data.bookmarks.length, reminders: data.reminders.length }
    if (
      remove &&
      storage &&
      (counts.bookmarks ||
        counts.reminders ||
        data.permissions.read ||
        data.automation.paused ||
        data.automation.review.length ||
        data.automation.grants.length ||
        data.readPoints?.length ||
        data.exceptions.length ||
        JSON.stringify(data.rules) !== JSON.stringify(defaults))
    ) {
      await save(path, storage, {
        ...data,
        version: account.version,
        automation: noGrants(),
        permissions: disabled,
        readPoints: undefined,
        rules: defaults,
        exceptions: [],
        bookmarks: remove.bookmarks
          ? []
          : data.bookmarks.map((bookmark) => ({ ...bookmark, bound: undefined })),
        reminders: remove.reminders ? [] : data.reminders,
      })
    }
    return counts
  })
}
