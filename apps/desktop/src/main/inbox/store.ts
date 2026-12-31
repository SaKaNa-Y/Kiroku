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

const file = z.strictObject({
  accountId: z.int().check(z.positive()),
  version: z.uuidv4(),
  permissions: controls,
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
      permissions: disabled,
      bookmarks: [],
      reminders: [],
      rules: defaults,
      exceptions: [],
    }
  if (version !== local.version || account.sessionOnly) {
    local.version = version
    local.permissions = disabled
    local.rules = defaults
    local.exceptions = []
  } else if (account.method === 'cli') {
    // A CLI token can rotate without changing the account's public version.
    local.permissions = { ...disabled, read: local.permissions.read }
  }
  return local
}

export async function save(path: string, storage: TokenStorage, next: Local, sessionOnly = false) {
  const data = file.parse(sessionOnly ? { ...next, permissions: disabled } : next)
  const ciphertext = await protect(storage, JSON.stringify(data))
  if (ciphertext.length > 16 * 1024 * 1024) throw new Error('Inbox store is full')
  await writeFileAtomic(path, ciphertext, { mode: 0o600 })
}

export function inboxSignOut(
  directory: string,
  storage: TokenStorage | undefined,
  account: Account,
  remove?: { bookmarks: boolean; reminders: boolean },
) {
  return serial(directory, account, async (path) => {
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
        data.exceptions.length ||
        JSON.stringify(data.rules) !== JSON.stringify(defaults))
    ) {
      await save(path, storage, {
        ...data,
        version: account.version,
        permissions: disabled,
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
