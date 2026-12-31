import { randomUUID } from 'node:crypto'
import { lstat, readFile, unlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import writeFileAtomic from 'write-file-atomic'
import * as z from 'zod/mini'
import type { Account } from '../../shared/accounts'
import {
  activity,
  affected,
  type OfflineScope,
  copyLimit,
  entryLimit,
  offlineTarget,
  storageLimit,
  submittedStates,
  type OfflineConversation,
  type OfflineOutput,
} from '../../shared/offline'
import { protect, unlock, type TokenStorage } from '../token-storage'

export class OfflineError extends Error {
  constructor(readonly reason: OfflineOutput['outcome']) {
    super('Local GitHub work unavailable.')
  }
}

const id = z.string().check(z.regex(/^[\w+/=-]{1,256}$/))
const integer = z.int().check(z.nonnegative())
const time = z.iso.datetime({ offset: true })
const header = z.extend(offlineTarget, {
  ...activity.shape,
  author: z.nullable(z.string()),
  files: z.optional(integer),
})
const binding = z.strictObject({
  version: z.uuidv4(),
  method: z.enum(['cli', 'classic', 'fine-grained']),
  lifetime: z.optional(z.uuidv4()),
})
const entry = z.strictObject({
  key: z.uuidv4(),
  generation: z.uuidv4(),
  target: offlineTarget,
  repositoryId: id,
  // null retains only the explicit follow selection after a denial or sign-out.
  follow: z.optional(
    z.nullable(
      z.strictObject({
        binding,
        session: z.uuidv4(),
        checkedAt: integer,
        lastRead: z.optional(integer),
        candidate: z.optional(z.strictObject({ activity, at: integer })),
        ahead: z.optional(z.literal(true)),
        header,
        read: header,
      }),
    ),
  ),
  copy: z.optional(
    z.strictObject({
      binding: z.optional(binding),
      revision: z.uuidv4(),
      syncedAt: integer,
      header,
      diff: z.boolean(),
      missingPatches: integer,
    }),
  ),
})
const metadata = z.strictObject({
  accountId: integer,
  host: z.literal('github.com'),
  entries: z.array(entry).check(z.maxLength(entryLimit)),
})
const envelope = z.strictObject({
  format: z.literal(1),
  metadata: z.string(),
  copies: z.record(z.uuidv4(), z.string().check(z.maxLength(copyLimit))),
})
const comment = z.strictObject({
  id,
  author: z.nullable(z.string()),
  createdAt: time,
  body: z.string(),
})
const payload = z.strictObject({
  accountId: integer,
  key: z.uuidv4(),
  revision: z.uuidv4(),
  targetId: id,
  conversation: z.strictObject({
    body: z.string(),
    comments: z.array(comment),
    reviews: z.array(z.extend(comment, { state: z.enum(submittedStates) })),
    threads: z.array(
      z.strictObject({
        id,
        path: z.string(),
        line: z.nullable(integer),
        originalLine: z.nullable(integer),
        isResolved: z.boolean(),
        isOutdated: z.boolean(),
        comments: z.array(comment),
      }),
    ),
    files: z.optional(
      z.array(
        z.strictObject({
          path: z.string(),
          previous: z.optional(z.string()),
          status: z.string(),
          additions: integer,
          deletions: integer,
          version: z.string(),
          hunks: z.array(
            z.strictObject({
              oldStart: integer,
              newStart: integer,
              header: z.string(),
              lines: z.array(z.string()),
            }),
          ),
        }),
      ),
    ),
  }),
})

export type Entry = z.infer<typeof entry>
export type Binding = z.infer<typeof binding>
export type Owner = Pick<Account, 'host' | 'id'> & { version?: string }
export type Source = { account: Owner; storage?: TokenStorage; directory: string }
export interface Library {
  entries: Entry[]
  copies: Record<string, string>
  bytes: number
}

interface Queue {
  directory: string
  unmarked?: Source
  epoch: number
  tail: Promise<void>
  unsafe: boolean
}
const queues = new Map<string, Queue>()

function partition(source: Source) {
  const { account, directory } = source
  if (account.host !== 'github.com' || !Number.isSafeInteger(account.id) || account.id <= 0)
    throw new OfflineError('locked')
  const path = join(directory, 'offline-' + account.id + '.json')
  let queue = queues.get(path)
  if (!queue) {
    queue = { directory, epoch: 0, tail: Promise.resolve(), unsafe: false }
    queues.set(path, queue)
  }
  return { path, queue, marker: path + '.lock' }
}

export function generation(source: Source) {
  const { queue } = partition(source)
  const epoch = queue.epoch
  return () => queue.epoch === epoch
}

async function serial<T>(queue: Queue, work: () => Promise<T>) {
  const result = queue.tail.then(work)
  queue.tail = result.then(
    () => {},
    () => {},
  )
  return result
}

async function stat(path: string) {
  return lstat(path).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'ENOENT') throw error
  })
}

async function load(source: Source, path: string): Promise<Library> {
  const info = await stat(path)
  if (!info) return { entries: [], copies: {}, bytes: 0 }
  if (!info.isFile() || info.size > storageLimit) throw new OfflineError('storage')
  const raw = envelope.parse(JSON.parse(await readFile(path, 'utf8')))
  const data = metadata.parse(JSON.parse((await unlock(source.storage, raw.metadata)).token))
  if (data.accountId !== source.account.id || data.host !== source.account.host)
    throw new OfflineError('locked')
  const keys = new Set<string>()
  for (const item of data.entries) {
    if (keys.has(item.key) || (item.copy && !raw.copies[item.copy.revision]))
      throw new OfflineError('storage')
    keys.add(item.key)
  }
  return { entries: data.entries, copies: raw.copies, bytes: info.size }
}

async function persist(source: Source, path: string, db: Library, valid: () => boolean) {
  if (!valid()) throw new OfflineError('stale')
  db.entries = db.entries.filter((item) => item.copy || item.follow !== undefined)
  if (db.entries.length > entryLimit) throw new OfflineError('capacity')
  if (!db.entries.length) {
    if (db.bytes) await unlink(path)
    db.bytes = 0
    return
  }
  const meta = metadata.parse({
    accountId: source.account.id,
    host: source.account.host,
    entries: db.entries,
  })
  const encrypted = await protect(source.storage, JSON.stringify(meta))
  const copies: Record<string, string> = {}
  for (const item of db.entries)
    if (item.copy) copies[item.copy.revision] = db.copies[item.copy.revision]
  const value = JSON.stringify({ format: 1, metadata: encrypted, copies })
  db.bytes = Buffer.byteLength(value)
  if (db.bytes > storageLimit) throw new OfflineError('capacity')
  if (!valid()) throw new OfflineError('stale')
  await writeFileAtomic(path, value, { mode: 0o600 })
}

export async function encode(source: Source, item: Entry, conversation: OfflineConversation) {
  const revision = randomUUID()
  const raw = JSON.stringify(
    payload.parse({
      accountId: source.account.id,
      key: item.key,
      revision,
      targetId: item.target.id,
      conversation,
    }),
  )
  if (Buffer.byteLength(raw) > copyLimit) throw new OfflineError('capacity')
  const ciphertext = await protect(source.storage, raw)
  if (ciphertext.length > copyLimit) throw new OfflineError('capacity')
  return { revision, ciphertext }
}

export async function decode(source: Source, item: Entry, db: Library) {
  if (!item.copy) throw new OfflineError('stale')
  const revision = item.copy.revision
  const raw = await unlock(source.storage, db.copies[revision])
  const data = payload.parse(JSON.parse(raw.token))
  if (
    data.accountId !== source.account.id ||
    data.targetId !== item.target.id ||
    data.key !== item.key ||
    data.revision !== revision
  )
    throw new OfflineError('locked')
  return data.conversation
}

function lock(item: Entry) {
  if (item.copy) delete item.copy.binding
  if (item.follow) item.follow = null
}

// No network call holds this queue. An operation spanning a network read must
// compare the entry generation again inside its final transaction.
export async function transaction<T>(
  source: Source,
  valid: () => boolean,
  work: (db: Library) => Promise<{ dirty?: boolean | 'lastRead'; result: T }>,
) {
  const { path, queue, marker } = partition(source)
  return serial(queue, async () => {
    if (!valid()) throw new OfflineError('stale')
    const db = await load(source, path)
    if (queue.unsafe || (await stat(marker))) {
      // A previous denial was interrupted before the encrypted index was
      // rewritten. Fail closed without placing a repository name on disk.
      for (const item of db.entries) lock(item)
      await persist(source, path, db, valid)
      if (await stat(marker)) await unlink(marker)
      queue.unsafe = false
      queue.unmarked = undefined
    }
    if (!valid()) throw new OfflineError('stale')
    const { result, dirty } = await work(db)
    if (dirty) {
      try {
        await persist(source, path, db, valid)
      } catch (error) {
        // A read-only vault still permits an already verified copy. The
        // permission barrier above and all explicit edits remain mandatory.
        if (dirty !== 'lastRead' || !valid()) throw error
        const saved = await load(source, path)
        if (!valid()) throw new OfflineError('stale')
        return { db: saved, result }
      }
    }
    if (!valid()) throw new OfflineError('stale')
    return { db, result }
  })
}

function invalidate(source: Source, action: (item: Entry) => void, current = () => true) {
  const { path, queue, marker } = partition(source)
  queue.epoch++
  return serial(queue, async () => {
    const failed = queue.unsafe
    queue.unsafe = true
    queue.unmarked = source
    const existing = await stat(marker)
    const interrupted = failed || !!existing
    if (!(await stat(path))) {
      queue.unsafe = false
      queue.unmarked = undefined
      return { copies: 0, follows: 0, bytes: 0 }
    }
    // The sentinel's existence is sufficient. Never follow a pre-existing
    // link when marking an interrupted revocation.
    if (!existing) await writeFile(marker, 'locked', { flag: 'wx', mode: 0o600, flush: true })
    queue.unmarked = undefined
    const db = await load(source, path)
    const before = usage(db)
    for (const item of db.entries) {
      if (interrupted) lock(item)
      action(item)
    }
    await persist(source, path, db, current)
    await unlink(marker)
    queue.unsafe = false
    return before
  })
}

// Other readers can revoke access without opening the library. Flush their
// queued work too. Retry any marker the volume could not store, then let the
// quit dialog distinguish durable protection from a memory-only lock.
export async function drainOffline(directory: string) {
  const retried = new Set<Queue>()
  const active = () => Array.from(queues.values()).filter((queue) => queue.directory === directory)
  for (;;) {
    const before = active().map((queue) => queue.tail)
    await Promise.all(before)
    const current = active()
    if (current.some((queue, index) => queue.tail !== before[index])) continue
    const retry = current.find((queue) => queue.unmarked && !retried.has(queue))
    if (!retry?.unmarked) return current.every((queue) => !queue.unmarked)
    retried.add(retry)
    await invalidate(retry.unmarked, lock).catch(() => {})
  }
}

function usage(db: Library) {
  return {
    copies: db.entries.filter((item) => item.copy).length,
    follows: db.entries.filter((item) => item.follow !== undefined).length,
    bytes: db.bytes,
  }
}

export async function denyOffline(
  directory: string,
  storage: TokenStorage | undefined,
  account: Owner,
  scope?: OfflineScope | OfflineScope[],
) {
  const scopes = Array.isArray(scope) ? scope : scope ? [scope] : undefined
  await invalidate({ directory, storage, account }, (item) => {
    if (scopes && !scopes.some((part) => affected(item.target, part))) return
    if (item.copy && (!account.version || item.copy.binding?.version === account.version))
      delete item.copy.binding
    if (item.follow && (!account.version || item.follow.binding.version === account.version))
      item.follow = null
  })
}

export async function offlineSignOut(
  directory: string,
  storage: TokenStorage | undefined,
  account: Owner,
  remove?: { copies: boolean; follows: boolean },
) {
  const source = { directory, storage, account }
  if (!remove)
    return (
      await transaction(
        source,
        () => true,
        async (db) => ({ result: usage(db) }),
      )
    ).result
  return invalidate(source, (item) => {
    lock(item)
    if (remove.copies) delete item.copy
    if (remove.follows) delete item.follow
  })
}

// Main-only. A failed token read, even a repeated 404, cannot supply this
// evidence. No CLI/PAT self-check or renderer request can use this branch.
export async function removeLostOfflineAccess(
  directory: string,
  storage: TokenStorage | undefined,
  account: Owner,
  proof: {
    kind: 'confirmed-effective-loss'
    host: 'github.com'
    accountId: number
    repo: string
    repositoryId: string
    current: () => boolean
  },
) {
  if (
    proof.kind !== 'confirmed-effective-loss' ||
    proof.host !== account.host ||
    proof.accountId !== account.id ||
    !proof.repositoryId ||
    !proof.current()
  )
    throw new OfflineError('stale')
  await invalidate(
    { directory, storage, account },
    (item) => {
      if (
        item.repositoryId !== proof.repositoryId ||
        item.target.repo.toLowerCase() !== proof.repo.toLowerCase()
      )
        return
      lock(item)
      delete item.copy
    },
    proof.current,
  )
}
