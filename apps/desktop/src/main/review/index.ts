import { randomUUID } from 'node:crypto'
import { revokeWork, withAccess } from '../work-access'
import { GitHubFailure, type GitHubSession } from '../github-session'
import {
  sameRevision,
  type ReviewAction,
  type ReviewInput,
  type ReviewLocal,
  type ReviewOutput,
  type ReviewState,
  type ReviewTarget,
} from '../../shared/review'
import { compare, loadFiles, validAnchor } from './files'
import { checkRevision, checkSession, readRemote, ReviewError, VisibilityError } from './read'
import { publish, validate, type ReviewSource } from './publish'
import { keyFor, loadState, persist, serialized } from './store'
export { hasReviewDraft, clearReviewDrafts } from './store'

interface View extends ReviewSource {
  openedAt: number
  state: ReviewState
  stored: boolean
  rewritten: boolean
  storage: boolean
  snapshot: string
  ticket?: { id: string; action: ReviewAction; expires: number }
}

// A handle only works in the frame and credential lifetime that read this PR.
const views = new WeakMap<AbortSignal, Map<string, View>>()
// Only failed edits survive closing an editor. Never put them on disk without
// encryption or reuse them in another frame or credential lifetime.
type Edit = { generation?: string; local: ReviewLocal }
const failedEdits = new WeakMap<AbortSignal, Map<string, Edit>>()

function editsFor(session: GitHubSession) {
  let edits = failedEdits.get(session.lifetime)
  if (!edits) {
    edits = new Map()
    failedEdits.set(session.lifetime, edits)
  }
  return edits
}

function empty(): ReviewState {
  return { generation: randomUUID(), local: { lines: [], replies: [], viewed: [] } }
}

async function open(
  session: GitHubSession,
  target: ReviewTarget,
  key: string,
  active: Map<string, View>,
): Promise<ReviewOutput> {
  const { remote, rewritten } = await readRemote(session, target)
  const { files, partial } = await loadFiles(session, target, remote.changedFiles)
  remote.partial ||= partial
  const interval = rewritten
    ? { kind: 'fallback' as const, reason: 'history' as const }
    : remote.last
      ? await compare(session, target, remote, remote.last)
      : undefined
  await checkRevision(session, target, remote)
  let state = empty()
  let storage = false
  let stored = false
  let unsaved = false
  let conflictingEdit: ReviewLocal | undefined
  const edits = editsFor(session)
  try {
    if (await session.storage?.isAsyncEncryptionAvailable()) {
      const saved = await loadState(session, key)
      stored = !!saved
      state = saved ?? state
      storage = true
      const edit = edits.get(key)
      if (edit && (state.uncertain || edit.generation !== saved?.generation)) {
        // A different window saved newer work. Offer the previous text for
        // copying without mixing it into the current review or its receipt.
        conflictingEdit = edit.local
      } else if (edit) {
        // The original editor already validated the anchors. Keep their old
        // revisions and retry only after GitHub confirms access to this PR.
        checkSession(session)
        state.local = edit.local
        unsaved = true
        state = await persist(session, key, state)
        stored = true
        edits.delete(key)
        unsaved = false
      }
    }
  } catch {
    /* Keep the diff available without writing unprotected drafts. */
  }
  checkSession(session)
  for (const [id, view] of active) if (view.key === key) active.delete(id)
  while (active.size >= 4) active.delete(active.keys().next().value!)
  const snapshot = randomUUID()
  active.set(snapshot, {
    openedAt: session.readOrder ?? 0,
    key,
    target,
    snapshot,
    remote,
    files,
    state,
    stored,
    rewritten,
    storage,
  })
  return {
    kind: 'opened',
    data: { ...remote, ...state, files, snapshot, interval, storage, unsaved, conflictingEdit },
  }
}

function validateLocal(view: View, state: ReviewState, local: ReviewLocal) {
  const unique = (ids: string[]) => new Set(ids).size === ids.length
  if (
    !unique(local.lines.map((item) => item.id)) ||
    !unique(local.replies.map((item) => item.thread)) ||
    !unique(local.viewed.map((item) => item.path))
  )
    throw new ReviewError('invalid')
  for (const line of local.lines) {
    if (sameRevision(line.revision, view.remote) && validAnchor(view.files, line)) continue
    const old = state.local.lines.find((item) => item.id === line.id)
    if (
      !old ||
      old.path !== line.path ||
      old.side !== line.side ||
      old.start !== line.start ||
      old.line !== line.line ||
      !sameRevision(old.revision, line.revision)
    )
      throw new ReviewError('invalid')
  }
  if (
    local.replies.some(
      (item) =>
        !view.remote.threads.some((thread) => thread.id === item.thread) &&
        !state.local.replies.some((old) => old.thread === item.thread),
    )
  )
    throw new ReviewError('invalid')
}

export function denyReview(
  lifetime: AbortSignal,
  scope: { repo: string; number?: number },
  order?: number,
) {
  revokeWork(lifetime, scope, order)
  const active = views.get(lifetime)
  for (const [id, view] of active ?? []) {
    if (
      view.target.repo.toLowerCase() !== scope.repo.toLowerCase() ||
      (scope.number !== undefined && view.target.number !== scope.number)
    )
      continue
    // A confirmation can still be waiting for user activation in IPC.
    // Even a newer read must obtain a fresh preview before it can write.
    view.ticket = undefined
    if (order === undefined || view.openedAt <= order) active?.delete(id)
  }
}

export async function runReview(
  session: GitHubSession,
  request: ReviewInput['request'],
): Promise<ReviewOutput> {
  try {
    checkSession(session)
    const active = views.get(session.lifetime) ?? new Map<string, View>()
    views.set(session.lifetime, active)
    if (request.kind === 'open') {
      const { id, repo, number } = request
      const target = { id, repo, number }
      const key = keyFor(session, target)
      return await withAccess(
        session,
        target,
        (scoped) => serialized(key, () => open(scoped, target, key, active)),
        { order: session.readOrder ?? 0 },
      )
    }
    const view = active.get(request.snapshot)
    if (!view || view.key !== keyFor(session, view.target)) throw new ReviewError('stale')
    const { key, target, remote } = view
    return await withAccess(
      session,
      target,
      (session) =>
        serialized(key, async (): Promise<ReviewOutput> => {
          checkSession(session)
          if (active.get(request.snapshot) !== view) throw new ReviewError('stale')
          const ticket = view.ticket
          view.ticket = undefined
          if (request.kind === 'compare') {
            if (
              request.from !== remote.last &&
              !remote.commits.some((commit) => commit.oid === request.from)
            )
              throw new ReviewError('invalid')
            const interval =
              request.from === remote.last && view.rewritten
                ? { kind: 'fallback' as const, reason: 'history' as const }
                : await compare(session, target, remote, request.from)
            await checkRevision(session, target, remote)
            return { kind: 'compared', interval }
          }
          if (!view.storage) throw new ReviewError('storage')
          const edits = editsFor(session)
          if ('generation' in request && request.generation !== view.state.generation)
            throw new ReviewError('stale')
          if (request.kind === 'save') {
            if (view.state.uncertain) throw new ReviewError('uncertain')
            validateLocal(view, view.state, request.local)
            // Keep the last validated edit even if reading or replacing the
            // encrypted file fails. Never replace a newer writer's generation.
            edits.set(key, {
              generation: view.stored ? view.state.generation : undefined,
              local: request.local,
            })
          }
          const stored = await loadState(session, key)
          if (view.stored && !stored) throw new ReviewError('stale')
          const state = stored ?? { ...empty(), generation: view.state.generation }
          if (state.generation !== view.state.generation) throw new ReviewError('stale')
          checkSession(session)
          if (request.kind === 'checked') {
            if (!state.uncertain || remote.partial) throw new ReviewError('invalid')
            // A fresh, complete read is required to acknowledge an uncertain result.
            const latest = await readRemote(session, target)
            if (latest.remote.partial || JSON.stringify(latest.remote) !== JSON.stringify(remote))
              throw new ReviewError('stale')
            state.uncertain = undefined
          } else if (state.uncertain) throw new ReviewError('uncertain')
          if (request.kind === 'save' || request.kind === 'checked') {
            if (request.kind === 'save') state.local = request.local
            const saved = await persist(session, key, state)
            if (request.kind === 'save') edits.delete(key)
            view.stored = true
            view.state = saved
            return { kind: 'saved', generation: saved.generation }
          }
          const edit = edits.get(key)
          if (edit && edit.generation === stored?.generation) throw new ReviewError('storage')
          if (request.kind === 'preview') {
            validate(view, state.local, request.action)
            const id = randomUUID()
            view.ticket = { id, action: request.action, expires: Date.now() + 120_000 }
            return { kind: 'preview', ticket: id }
          }
          if (!ticket || ticket.id !== request.ticket || ticket.expires < Date.now())
            throw new ReviewError('stale')
          active.delete(request.snapshot)
          return await publish(session, view, state, ticket.action)
        }),
      request.kind === 'compare' ? { order: view.openedAt } : undefined,
    )
  } catch (error) {
    if (error instanceof VisibilityError) {
      const { scope, completed } = error
      denyReview(session.lifetime, scope)
      if (session.current()) session.denied?.(scope)
      return { kind: 'error', reason: 'denied', revoked: true, ...(completed && { completed }) }
    }
    if (error instanceof ReviewError) return { kind: 'error', reason: error.reason }
    if (error instanceof GitHubFailure && [401, 403, 404].includes(error.status))
      return { kind: 'error', reason: 'denied' }
    return { kind: 'error', reason: 'unavailable' }
  }
}
