import { createHash, randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { readFile, lstat, readdir, unlink } from 'node:fs/promises'
import type { Account } from '../../shared/accounts'
import writeFileAtomic from 'write-file-atomic'
import * as z from 'zod/mini'
import {
  localReview,
  reviewAction,
  type ReviewLocal,
  type ReviewState,
  type ReviewTarget,
} from '../../shared/review'
import type { GitHubSession } from '../github-session'
import { protect, unlock } from '../token-storage'
import { checkSession, ReviewError } from './read'

const data = z.strictObject({
  key: z.string(),
  generation: z.uuidv4(),
  local: localReview,
  uncertain: z.optional(reviewAction),
})
const limit = 4 * 1024 * 1024
const queues = new Map<string, Promise<void>>()

// Only failed edits survive closing an editor. Never put them on disk without
// encryption or reuse them in another frame or credential lifetime.
type Edit = { generation?: string; local: ReviewLocal }
const failedEdits = new WeakMap<AbortSignal, Map<string, Edit>>()

export function editsFor(session: GitHubSession) {
  let edits = failedEdits.get(session.lifetime)
  if (!edits) {
    edits = new Map()
    failedEdits.set(session.lifetime, edits)
  }
  return edits
}

function hasDraft(local: ReviewLocal) {
  return !!(local.lines.length || local.replies.length || local.comment || local.summary)
}

type Owner = Pick<Account, 'host' | 'id'>
const hash = (...values: (string | number)[]) =>
  createHash('sha256').update(JSON.stringify(values)).digest('hex')
const partition = (account: Owner) => hash(account.host, account.id) + '-'
const prefixFor = (account: Owner, repo: string, number: number) =>
  partition(account) + hash(repo.toLowerCase(), number) + '-'

export function keyFor(session: GitHubSession, target: ReviewTarget) {
  return prefixFor(session.account, target.repo, target.number) + hash(target.id)
}

async function keys(directory: string, prefix: string) {
  // Complete any in-flight save or receipt before checking or removing its file.
  await Promise.all([...queues].filter(([key]) => key.startsWith(prefix)).map(([, done]) => done))
  const matches = []
  for (const file of await readdir(directory)) {
    const key = /^review-([a-f0-9]{64}-[a-f0-9]{64}-[a-f0-9]{64})\.drafts$/.exec(file)?.[1]
    if (key?.startsWith(prefix)) matches.push(key)
  }
  return matches
}

// Inbox may know only the repository and issue number. Protect all matching
// local drafts, including a previous PR identity at the same name and number.
export async function hasReviewDraft(
  session: GitHubSession,
  repo: string,
  number: number,
): Promise<boolean | undefined> {
  try {
    checkSession(session)
    const prefix = prefixFor(session.account, repo, number)
    for (const key of await keys(session.directory, prefix)) {
      const state = await serialized(key, () => loadState(session, key))
      if (!state) return undefined
      if (state.uncertain || hasDraft(state.local)) return true
    }
    checkSession(session)
    // A failed first save leaves no file for keys() to discover.
    for (const [key, edit] of failedEdits.get(session.lifetime) ?? [])
      if (key.startsWith(prefix) && hasDraft(edit.local)) return true
    return false
  } catch {
    return undefined
  }
}

// Only after an explicit opt-in and cancellation of the account's sessions.
export async function clearReviewDrafts(directory: string, account: Owner) {
  for (const key of await keys(directory, partition(account))) {
    await serialized(key, () => unlink(join(directory, 'review-' + key + '.drafts')))
  }
}

// All windows and credential generations use the same per-account PR queue. A local
// update compares its generation with the latest encrypted copy inside that queue.
export async function serialized<T>(key: string, operation: () => Promise<T>) {
  const prior = queues.get(key) ?? Promise.resolve()
  const result = prior.then(operation)
  const done = result.then(
    () => {},
    () => {},
  )
  queues.set(key, done)
  try {
    return await result
  } finally {
    if (queues.get(key) === done) queues.delete(key)
  }
}

function filename(session: GitHubSession, key: string) {
  return join(session.directory, 'review-' + key + '.drafts')
}

export async function loadState(session: GitHubSession, key: string): Promise<ReviewState | null> {
  try {
    const file = filename(session, key)
    const info = await lstat(file).catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') return null
      throw error
    })
    if (!info) return null
    if (!info.isFile() || info.size > limit * 2) throw new ReviewError('storage')
    const { token } = await unlock(session.storage, await readFile(file, 'utf8'))
    const { key: stored, ...state } = data.parse(JSON.parse(token))
    if (stored !== key) throw new ReviewError('storage')
    return state
  } catch {
    throw new ReviewError('storage')
  }
}

export async function persist(
  session: GitHubSession,
  key: string,
  previous: ReviewState,
  settle = false,
): Promise<ReviewState> {
  try {
    const state = { ...previous, generation: randomUUID() }
    const value = JSON.stringify({ key, ...state })
    if (Buffer.byteLength(value) > limit) throw new ReviewError('storage')
    const encrypted = await protect(session.storage, value)
    // If a dispatched operation finishes during sign-out, finish its private receipt
    // under the original identity. This cannot trigger another GitHub write.
    if (!settle) checkSession(session)
    await writeFileAtomic(filename(session, key), encrypted, { mode: 0o600 })
    return state
  } catch (error) {
    if (error instanceof ReviewError) throw error
    throw new ReviewError('storage')
  }
}
