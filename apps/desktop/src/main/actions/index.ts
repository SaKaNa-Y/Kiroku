import { randomUUID } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import type { ActionRequest, ActionStart, ActionTarget, ActionsOutput } from '../../shared/actions'
import type { WorkScope } from '../../shared/bridge'
import { GitHubFailure, type GitHubSession } from '../github-session'
import { AccessDenied, revokeWork, withAccess } from '../work-access'
import { ActionError, readPull, type Evidence } from './evidence'
import { inspectMerge, inspectCleanup } from './pull'
import { currentAttempt, inspectRerun } from './rerun'
import { applyAction } from './apply'

interface Ticket {
  target: ActionTarget
  start: ActionStart
  version: string
  account: number
  expires: number
  phase: 'reading' | 'ready' | 'checking'
  source?: string
  deniedSources?: Set<string>
  evidence?: Evidence
}
interface Scope {
  tickets: Map<string, Ticket>
  // Stop a second action against the same snapshot while GitHub may still
  // return the old run, merged PR or branch. There is no automatic replay.
  receipts: Map<string, 'uncertain' | 'stale'>
}
const scopes = new WeakMap<AbortSignal, Scope>()
const busy = new Set<string>()

export function revokeActions(lifetime: AbortSignal, scope: WorkScope, order?: number) {
  revokeWork(lifetime, scope, order)
  const active = scopes.get(lifetime)
  if (!active) return
  const repo = scope.repo.toLowerCase()
  for (const [id, ticket] of active.tickets) {
    if (!ticket.source && scope.number === undefined) {
      ticket.deniedSources ??= new Set()
      ticket.deniedSources.add(repo)
    }
    if (
      (ticket.target.repo.toLowerCase() === repo &&
        (scope.number === undefined || scope.number === ticket.target.number)) ||
      (scope.number === undefined && ticket.source?.toLowerCase() === repo)
    )
      active.tickets.delete(id)
  }
}

function live(session: GitHubSession) {
  return (
    session.current() &&
    !session.signal.aborted &&
    !session.lifetime.aborted &&
    session.account.state === 'connected'
  )
}
function bound(session: GitHubSession, ticket: Ticket) {
  if (
    !live(session) ||
    ticket.account !== session.account.id ||
    ticket.version !== session.account.version ||
    Date.now() >= ticket.expires
  )
    return false
  if (ticket.start.kind !== 'rerun') return true
  const current = currentAttempt(session, ticket.start)
  return (
    !!current &&
    current.repo === ticket.target.repo &&
    current.number === ticket.target.number &&
    (!ticket.evidence ||
      (ticket.evidence.plan.kind === 'rerun' &&
        isDeepStrictEqual(current.run, ticket.evidence.plan.run) &&
        isDeepStrictEqual(current.jobs, ticket.evidence.rerunJobs) &&
        Date.now() < ticket.evidence.runExpiry!))
  )
}

function targetFor(session: GitHubSession, start: ActionStart): ActionTarget {
  const data = start.kind === 'rerun' ? currentAttempt(session, start) : start
  if (!data) throw new ActionError('stale')
  return { repo: data.repo, number: data.number }
}

async function inspect(session: GitHubSession, ticket: Ticket) {
  const { target, start } = ticket
  const pull = await readPull(session, target, start)
  if (ticket.source && ticket.source !== pull.destination.source) throw new ActionError('stale')
  ticket.source = pull.destination.source
  if (ticket.deniedSources?.has(ticket.source.toLowerCase())) throw new ActionError('stale')
  if (start.kind === 'merge') return inspectMerge(session, pull)
  if (start.kind === 'cleanup') return inspectCleanup(session, pull)
  return inspectRerun(session, pull, start)
}

function keyFor({ plan, sourceId }: Evidence) {
  if (plan.kind === 'rerun') return 'run/' + plan.run.id + '/' + plan.run.attempt
  if (plan.kind === 'merge') return 'merge/' + plan.id + '/' + plan.head
  return 'cleanup/' + sourceId + '/' + plan.branch + '/' + plan.head
}

async function preview(
  session: GitHubSession,
  scope: Scope,
  start: ActionStart,
): Promise<ActionsOutput> {
  const target = targetFor(session, start)
  for (const [id, existing] of scope.tickets) {
    if (
      existing.phase !== 'checking' &&
      (Date.now() >= existing.expires || isDeepStrictEqual(existing.start, start))
    )
      scope.tickets.delete(id)
  }
  if (scope.tickets.size >= 16) throw new ActionError('inProgress')
  const id = randomUUID()
  const ticket: Ticket = {
    start,
    target,
    version: session.account.version,
    account: session.account.id,
    phase: 'reading',
    expires: Date.now() + 120_000,
  }
  scope.tickets.set(id, ticket)
  try {
    return await withAccess(session, target, async (scoped) => {
      const evidence = await inspect(scoped, ticket)
      ticket.evidence = evidence
      if (scope.tickets.get(id) !== ticket || !bound(scoped, ticket)) throw new ActionError('stale')
      const key = keyFor(evidence)
      const previous = scope.receipts.get(key)
      if (previous) throw new ActionError(previous)
      if (busy.has(key)) throw new ActionError('inProgress')
      ticket.phase = 'ready'
      return { kind: 'preview' as const, ticket: id, plan: evidence.plan }
    })
  } finally {
    if (ticket.phase !== 'ready') scope.tickets.delete(id)
  }
}

async function confirm(
  session: GitHubSession,
  scope: Scope,
  request: Extract<ActionRequest, { kind: 'confirm' }>,
): Promise<ActionsOutput> {
  const { ticket: id, method } = request
  const ticket = scope.tickets.get(id)
  if (!ticket?.evidence || ticket.phase !== 'ready') throw new ActionError('stale')
  // Consume the confirmation before awaiting any remote reads.
  ticket.phase = 'checking'
  const original = ticket.evidence
  const { plan } = original
  const key = keyFor(original)
  let acquired = false
  try {
    if (
      !bound(session, ticket) ||
      !request.confirmed ||
      (plan.kind === 'merge' ? !method || !plan.methods.includes(method) : method !== undefined)
    )
      throw new ActionError('stale')
    if (busy.has(key)) throw new ActionError('inProgress')
    const previous = scope.receipts.get(key)
    if (previous) throw new ActionError(previous)
    busy.add(key)
    acquired = true
    return await withAccess(session, ticket.target, async (scoped) => {
      const permitted = () => scope.tickets.get(id) === ticket && bound(scoped, ticket)
      const current = await inspect(scoped, ticket)
      if (!permitted() || !isDeepStrictEqual(current, original)) throw new ActionError('stale')
      await applyAction(scoped, original, id, method, permitted)
      if (!live(scoped) || scope.tickets.get(id) !== ticket) throw new ActionError('uncertain')
      scope.receipts.set(key, 'stale')
      return { kind: 'sent' as const, action: plan.kind }
    })
  } catch (error) {
    if (error instanceof ActionError && error.reason === 'uncertain')
      scope.receipts.set(key, 'uncertain')
    throw error
  } finally {
    scope.tickets.delete(id)
    if (acquired) busy.delete(key)
  }
}

export async function runActions(
  session: GitHubSession,
  request: ActionRequest,
): Promise<ActionsOutput> {
  try {
    if (!live(session)) throw new ActionError('denied')
    const scope = scopes.get(session.lifetime) ?? { tickets: new Map(), receipts: new Map() }
    scopes.set(session.lifetime, scope)
    switch (request.kind) {
      case 'confirm':
        return await confirm(session, scope, request)
      case 'cancel':
        scope.tickets.delete(request.ticket)
        return { kind: 'cancelled' }
      default:
        return await preview(session, scope, request)
    }
  } catch (error) {
    if (error instanceof AccessDenied) {
      revokeActions(session.lifetime, error.scope, session.readOrder)
      if (session.current()) session.denied?.(error.scope)
    }
    if (error instanceof ActionError) return { kind: 'error', reason: error.reason }
    if (error instanceof GitHubFailure) {
      if (error.status === 429) return { kind: 'error', reason: 'limited' }
      if ([401, 403, 404].includes(error.status)) return { kind: 'error', reason: 'denied' }
      if ([409, 422].includes(error.status)) return { kind: 'error', reason: 'stale' }
    }
    return { kind: 'error', reason: 'unavailable' }
  }
}
