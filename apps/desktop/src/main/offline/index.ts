import type { WorkActivity } from '@kiroku/github-sync/work'
import { randomUUID } from 'node:crypto'
import {
  checkInterval,
  isOfflineLocal,
  type Change,
  type OfflineCard,
  type OfflineList,
  type OfflineOutput,
  type OfflineRequest,
  type OfflineTarget,
} from '../../shared/offline'
import { GitHubFailure, type GitHubSession } from '../github-session'
import { AccessDenied, withAccess } from '../work-access'
import { readWork, WrongIdentity } from './read'
import {
  decode,
  denyOffline,
  encode,
  generation,
  OfflineError,
  transaction,
  type Binding,
  type Entry,
  type Library,
} from './storage'

export { denyOffline, offlineSignOut, removeLostOfflineAccess } from './storage'

type Session = GitHubSession
type NetworkRequest = Extract<
  OfflineRequest,
  { kind: 'check' | 'follow' | 'save' | 'refresh' | 'revalidate' }
>

interface Visit {
  id: string
  verified: Set<string>
  attempted: Map<string, number>
}
const visits = new WeakMap<AbortSignal, Visit>()
function visit(session: Session) {
  let value = visits.get(session.lifetime)
  if (!value) {
    value = { id: randomUUID(), verified: new Set(), attempted: new Map() }
    visits.set(session.lifetime, value)
  }
  return value
}

function trusted(session: Session) {
  const { account } = session
  return (
    account.state === 'connected' &&
    account.status !== 'rejected' &&
    account.status !== 'permission' &&
    account.status !== 'locked' &&
    account.status !== 'cli-missing' &&
    account.status !== 'failed' &&
    !!session.storage &&
    (!(account.sessionOnly || account.method === 'cli') || !!session.offlineCredential) &&
    session.offlineVerified?.() === true
  )
}

function binding(session: Session): Binding {
  const { method, version, sessionOnly } = session.account
  // The same public account version can survive rotation of the named CLI
  // token. Only a fresh read in this credential lifetime may rebind its data.
  return {
    method,
    version,
    lifetime: method === 'cli' || sessionOnly ? session.offlineCredential : undefined,
  }
}

function matches(session: Session, saved?: Binding) {
  const current = binding(session)
  return (
    trusted(session) &&
    saved?.version === current.version &&
    saved.method === current.method &&
    saved.lifetime === current.lifetime
  )
}

function changes(read: WorkActivity, latest: WorkActivity): Change[] {
  const result: Change[] = []
  if (read.state !== latest.state) result.push('state')
  if (read.head !== latest.head) result.push('head')
  if (
    read.review !== latest.review ||
    read.reviews !== latest.reviews ||
    read.threads !== latest.threads
  )
    result.push('review')
  if (read.comments !== latest.comments) result.push('comments')
  if (
    !result.length &&
    (Date.parse(read.updatedAt) !== Date.parse(latest.updatedAt) ||
      read.title !== latest.title ||
      read.base !== latest.base)
  )
    result.push('updated')
  return result
}

function liveFollow(session: Session, item: Entry) {
  const follow = item.follow
  const current = visit(session)
  return (
    follow &&
    !session.offlineOnly &&
    session.account.status !== 'offline' &&
    matches(session, follow.binding) &&
    follow.session === current.id &&
    current.verified.has(item.key)
  )
}

function list(session: Session, db: Library): OfflineList {
  const cards: OfflineCard[] = []
  let copies = 0,
    follows = 0,
    attention = 0
  for (const item of db.entries) {
    const card: OfflineCard = { key: item.key }
    if (item.copy) {
      const { revision, syncedAt, diff, missingPatches, header } = item.copy
      const bytes = db.copies[revision].length
      card.copy = matches(session, item.copy.binding)
        ? { locked: false, bytes, revision, header, syncedAt, diff, missingPatches }
        : { locked: true, bytes, revision }
      copies++
    }
    if (item.follow !== undefined) {
      if (item.follow && liveFollow(session, item)) {
        const { header, checkedAt, lastRead, read } = item.follow
        const delta = lastRead === undefined || item.follow.ahead ? [] : changes(read, header)
        card.follow = { locked: false, header, checkedAt, lastRead, changes: delta }
        if (delta.length) attention++
      } else card.follow = { locked: true }
      follows++
    }
    cards.push(card)
  }
  return { cards, bytes: db.bytes, copies, follows, attention }
}

// GitHub timestamps can tie. A larger published count is evidence that
// the conversation includes a change the previous status did not see.
function newer(activity: WorkActivity, old: WorkActivity) {
  const delta = Date.parse(activity.updatedAt) - Date.parse(old.updatedAt)
  return (
    delta > 0 ||
    (delta === 0 &&
      (activity.comments > old.comments ||
        (activity.reviews ?? 0) > (old.reviews ?? 0) ||
        (activity.threads ?? 0) > (old.threads ?? 0)))
  )
}

function markRead(item: Entry, ahead?: WorkActivity) {
  if (!item.follow) return
  // Store a comparison baseline only. It neither unlocks a title nor
  // supplies content to the library. A verified read owns the preview.
  item.follow.read = ahead ? { ...item.follow.header, ...ahead } : item.follow.header
  item.follow.ahead = ahead ? true : undefined
  item.follow.candidate = undefined
  // Progress does not supersede an in-flight check. The check reads this
  // updated baseline in its final transaction before comparing versions.
  item.follow.lastRead = Date.now()
}

function byKey(db: Library, key: string) {
  const found = db.entries.find((entry) => entry.key === key)
  if (!found) throw new OfflineError('stale')
  return found
}

async function local(
  session: Session,
  request: OfflineRequest,
  valid: () => boolean,
): Promise<OfflineOutput> {
  const { db, result } = await transaction<OfflineOutput['opened']>(session, valid, async (db) => {
    if (request.kind === 'list') return { result: undefined }
    if (request.kind === 'seen') {
      const { activity } = request
      const entry = db.entries.find((item) => item.target.id === activity.id)
      if (
        !entry?.follow ||
        session.offlineOnly ||
        session.account.status === 'offline' ||
        !matches(session, entry.follow.binding) ||
        !!activity.head !== entry.target.pull
      )
        return { result: undefined }
      const { header, read, ahead } = entry.follow
      if (ahead && newer(read, activity)) return { result: undefined }
      if (changes(activity, header).length) {
        if (newer(activity, header)) markRead(entry, activity)
        else if (Date.parse(activity.updatedAt) === Date.parse(header.updatedAt)) {
          // A different head or state in the same second has no intrinsic
          // order. Only an exact later observation can confirm this read.
          entry.follow.candidate = { activity, at: Date.now() }
        } else return { result: undefined }
      } else markRead(entry)
      return { dirty: 'lastRead', result: undefined }
    }
    if (request.kind !== 'open' && request.kind !== 'unfollow' && request.kind !== 'delete')
      throw new OfflineError('stale')
    const entry = byKey(db, request.key)
    if (request.kind === 'unfollow') {
      delete entry.follow
      entry.generation = randomUUID()
      return { dirty: true, result: undefined }
    }
    const { copy } = entry
    if (!copy) throw new OfflineError('stale')
    if (request.kind === 'delete') {
      if (request.revision !== copy.revision || !request.confirmed)
        throw new OfflineError('changed')
      delete entry.copy
      entry.generation = randomUUID()
      return { dirty: true, result: undefined }
    }
    if (!matches(session, copy.binding)) throw new OfflineError('locked')
    const conversation = await decode(session, entry, db)
    if (!matches(session, copy.binding)) throw new OfflineError('locked')
    const read =
      !!entry.follow &&
      !entry.follow.ahead &&
      matches(session, entry.follow.binding) &&
      !changes(copy.header, entry.follow.header).length &&
      copy.header.updatedAt === entry.follow.header.updatedAt
    if (read) markRead(entry)
    return {
      dirty: read && 'lastRead',
      result: { key: entry.key, revision: copy.revision, conversation },
    }
  })
  if (result) {
    const copy = byKey(db, result.key).copy
    if (copy?.revision !== result.revision || !matches(session, copy.binding))
      throw new OfflineError('locked')
  }
  if (request.kind === 'unfollow') {
    visit(session).verified.delete(request.key)
    visit(session).attempted.delete(request.key)
  }
  return { outcome: 'ok', list: list(session, db), opened: result }
}

function sourceEntry(db: Library, target: OfflineTarget) {
  const entry = db.entries.find((item) => item.target.id === target.id)
  if (
    entry &&
    (entry.target.repo.toLowerCase() !== target.repo.toLowerCase() ||
      entry.target.number !== target.number ||
      entry.target.pull !== target.pull)
  )
    throw new OfflineError('changed')
  return entry
}

async function update(
  session: Session,
  request: NetworkRequest,
  target: OfflineTarget,
  previous: Entry | undefined,
  valid: () => boolean,
) {
  const displayed = request.kind === 'follow' ? request.activity : undefined
  if (displayed && (displayed.id !== target.id || !!displayed.head !== target.pull))
    throw new OfflineError('stale')
  const onlyFollow = request.kind === 'revalidate' && request.followOnly
  if (onlyFollow && previous?.follow === undefined) throw new OfflineError('stale')
  const save =
    request.kind === 'save'
      ? { diff: request.diff }
      : (request.kind === 'refresh' || (request.kind === 'revalidate' && !onlyFollow)) &&
          previous?.copy
        ? { diff: previous.copy.diff }
        : undefined
  if (save && previous?.copy?.diff && !save.diff) throw new OfflineError('incomplete')
  if (request.kind === 'refresh' && !previous?.copy) throw new OfflineError('stale')
  const secured = () =>
    valid() &&
    trusted(session) &&
    (request.kind !== 'check' || !request.automatic || session.foreground?.() === true)
  if (!secured()) throw new OfflineError('stale')
  const read = await withAccess({ ...session, current: secured }, target, (scoped) =>
    readWork(scoped, target, previous?.repositoryId, save),
  )
  if (!secured()) throw new OfflineError('stale')
  const current = visit(session)
  const result = await transaction(session, secured, async (db) => {
    const found = sourceEntry(db, target)
    if (previous?.generation !== found?.generation) throw new OfflineError('changed')
    const entry: Entry = found ?? {
      target,
      key: randomUUID(),
      generation: randomUUID(),
      repositoryId: read.repositoryId,
    }
    const header = read.header
    // A reused repository name or issue number cannot authorize an earlier
    // object. Keep the old copy available for explicit verification or removal.
    for (const other of db.entries) {
      if (other.target.repo.toLowerCase() !== target.repo.toLowerCase()) continue
      if (
        other.repositoryId !== read.repositoryId ||
        (other.target.number === target.number && other.target.id !== target.id)
      ) {
        if (other.copy) delete other.copy.binding
        if (other.follow) other.follow = null
        other.generation = randomUUID()
      }
    }
    for (const older of [entry.follow?.header, entry.copy?.header]) {
      if (older && Date.parse(header.updatedAt) < Date.parse(older.updatedAt))
        throw new OfflineError('changed')
    }
    if (read.conversation) {
      const missingPatches =
        read.conversation.files?.filter((file) => !file.hunks.length).length ?? 0
      if (entry.copy?.diff && missingPatches) {
        // A new binary can have no patch. Refuse the refresh only if a
        // previously readable file loses its patch, including on rename.
        const old = await decode(session, entry, db)
        const covered = new Set(
          old.files?.filter((file) => file.hunks.length).map((file) => file.path),
        )
        if (
          read.conversation.files?.some(
            (file) =>
              !file.hunks.length &&
              (covered.has(file.path) || (file.previous && covered.has(file.previous))),
          )
        )
          throw new OfflineError('incomplete')
      }
      const { revision, ciphertext } = await encode(session, entry, read.conversation)
      db.copies[revision] = ciphertext
      entry.copy = {
        revision,
        header,
        binding: binding(session),
        syncedAt: Date.now(),
        diff: !!save?.diff,
        missingPatches,
      }
    }
    if (entry.follow !== undefined || request.kind === 'follow') {
      // The server just confirmed the same repository and node. A CLI
      // restart allows comparison with the original baseline, never a
      // preview from the old credential or an implicit mark as read.
      // Following from an open conversation supplies its own read baseline,
      // even if the old binding rejected the page's earlier seen event.
      const prior =
        !displayed &&
        entry.follow?.binding.version === session.account.version &&
        entry.follow.binding.method === session.account.method
          ? entry.follow
          : undefined
      const candidate = prior?.candidate
      const confirmed =
        candidate && !changes(candidate.activity, header).length ? candidate : undefined
      if (displayed && Date.parse(displayed.updatedAt) > Date.parse(header.updatedAt))
        throw new OfflineError('changed')
      // The first check may already include activity added since the page
      // opened. Use that page only as a baseline, never as the live preview.
      const initial = displayed ? { ...header, ...displayed } : header
      entry.follow = {
        header,
        session: current.id,
        binding: binding(session),
        checkedAt: Date.now(),
        lastRead: confirmed?.at ?? prior?.lastRead ?? (displayed ? Date.now() : undefined),
        read: confirmed ? header : (prior?.read ?? initial),
        candidate:
          !confirmed &&
          candidate &&
          Date.parse(candidate.activity.updatedAt) === Date.parse(header.updatedAt)
            ? candidate
            : undefined,
        ahead: !confirmed && prior?.ahead && newer(prior.read, header) ? true : undefined,
      }
    }
    entry.generation = randomUUID()
    if (!found) db.entries.push(entry)
    return { dirty: true, result: entry.key }
  })
  const saved = byKey(result.db, result.result)
  if (saved.follow) current.verified.add(saved.key)
  if (request.kind !== 'check') current.attempted.set(result.result, Date.now())
  return result.db
}

async function network(
  session: Session,
  request: NetworkRequest,
  valid: () => boolean,
): Promise<OfflineOutput> {
  if (!trusted(session)) throw new OfflineError('locked')
  if (session.offlineOnly || session.account.status === 'offline')
    throw new OfflineError('unavailable')
  let { db } = await transaction(session, valid, async () => ({ result: undefined }))
  if (request.kind === 'check') {
    const { attempted } = visit(session)
    const now = Date.now()
    const due = (item: Entry) => attempted.get(item.key) ?? item.follow?.checkedAt ?? 0
    const candidates = db.entries
      .filter(
        (item) =>
          item.follow &&
          matches(session, item.follow.binding) &&
          (!request.key || item.key === request.key) &&
          (!request.automatic ||
            (!liveFollow(session, item) && !attempted.has(item.key)) ||
            now - due(item) >= checkInterval),
      )
      .sort((a, b) => due(a) - due(b))
    if (request.key && !candidates.length) throw new OfflineError('locked')
    for (const item of candidates.slice(0, 6)) {
      if (!valid() || (request.automatic && !session.foreground?.())) break
      if (
        request.automatic &&
        attempted.has(item.key) &&
        now - attempted.get(item.key)! < checkInterval
      )
        continue
      // A reader can stop another follow during the previous lookup.
      // The last commit read the current library again before returning it.
      if (
        !db.entries.some(
          (row) => row.key === item.key && row.follow && row.generation === item.generation,
        )
      )
        continue
      attempted.set(item.key, now)
      db = await update(session, request, item.target, item, valid)
    }
  } else {
    const existing = 'target' in request ? sourceEntry(db, request.target) : byKey(db, request.key)
    const target = 'target' in request ? request.target : existing!.target
    db = await update(session, request, target, existing, valid)
  }
  return { outcome: 'ok', list: list(session, db) }
}

export async function runOffline(
  session: Session,
  request: OfflineRequest,
): Promise<OfflineOutput> {
  const { account, directory, storage } = session
  const { id, version, method, login } = account
  const active = generation(session)
  const currentCredential = () =>
    session.current() &&
    !session.lifetime.aborted &&
    !session.signal.aborted &&
    session.account.id === id &&
    session.account.version === version &&
    session.account.method === method &&
    session.account.host === 'github.com' &&
    session.account.login === login &&
    session.account.state !== 'removing'
  const valid = () => active() && currentCredential()
  if (!valid()) return { outcome: 'stale' }
  if (session.offlineOnly || session.account.status === 'offline' || !trusted(session))
    visit(session).verified.clear()
  try {
    const result = isOfflineLocal(request)
      ? await local(session, request, valid)
      : await network(session, request, valid)
    if (!valid()) return { outcome: 'stale' }
    if (
      !trusted(session) &&
      (result.opened ||
        result.list?.cards.some(
          ({ copy, follow }) => (copy && !copy.locked) || (follow && !follow.locked),
        ))
    )
      return { outcome: 'locked' }
    return result
  } catch (error) {
    // Another refusal invalidates pending successes, but a second refusal
    // from the same active credential still has to lock its own target.
    if (!currentCredential()) return { outcome: 'stale' }
    if (error instanceof AccessDenied || error instanceof WrongIdentity) {
      const scope = error instanceof AccessDenied ? error.scope : undefined
      const lock = denyOffline(directory, storage, account, scope).catch(() => {})
      if (scope) session.denied?.(scope)
      else session.identityMismatch?.()
      await lock
      return { outcome: 'denied' }
    }
    if (!active()) return { outcome: 'stale' }
    if (error instanceof OfflineError) return { outcome: error.reason }
    if (error instanceof GitHubFailure) {
      if (error.status !== 429) visit(session).verified.clear()
      return { outcome: error.status === 429 ? 'limited' : 'unavailable' }
    }
    return { outcome: 'storage' }
  }
}
