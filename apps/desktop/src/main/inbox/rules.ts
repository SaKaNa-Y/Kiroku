import { randomUUID } from 'node:crypto'
import {
  classify,
  enabledRules,
  supportsAutomatic,
  type InboxInput,
  type InboxOutcome,
  type InboxOutput,
  type InboxThread,
} from '../../shared/inbox'
import type { GitHubSession } from '../github-session'
import { candidate, inspectThread } from './evidence'
import { parseThread } from './notifications'
import type { Local } from './store'

type Request = InboxInput['request']
type Control = Extract<Request, { kind: 'preview' | 'authorize' | 'pause' | 'revoke' }>
type Preview = NonNullable<InboxOutput['preview']>

function supported(session: GitHubSession) {
  return (
    !!session.poll &&
    !!session.hasDraft &&
    !!session.foreground &&
    (!session.account.status || session.account.status === 'connected')
  )
}

export function sameActivity(item: InboxThread, other: InboxThread) {
  return (
    item.id === other.id &&
    item.repo === other.repo &&
    item.kind === other.kind &&
    item.reason === other.reason &&
    item.updatedAt === other.updatedAt &&
    item.title === other.title &&
    item.target === other.target &&
    item.commentUrl === other.commentUrl &&
    item.otherComment === other.otherComment &&
    item.lastReadAt === other.lastReadAt &&
    item.unread === other.unread &&
    item.subject?.kind === other.subject?.kind &&
    item.subject?.id === other.subject?.id &&
    item.ciDestination?.kind === other.ciDestination?.kind &&
    item.ciDestination?.id === other.ciDestination?.id &&
    item.ciDestination?.attempt === other.ciDestination?.attempt
  )
}

function decision(item: InboxThread, local: Local) {
  return classify(
    {
      ...item,
      saved: local.bookmarks.some(({ id }) => id === item.id),
      remindAt: local.reminders.find(({ id }) => id === item.id)?.remindAt,
      exception: local.exceptions.includes(item.id),
    },
    local.rules,
    Date.now(),
  )
}

export class RuleAccess {
  // Only the first verified foreground page can establish the return boundary.
  private restored = new Set<string>()
  private quitAt?: number
  private returnedAt?: number
  private review = new Set<string>()
  private presented = new Set<string>()
  private pending?: Preview & { expires: number }
  private generation = 0

  interrupt() {
    this.generation++
    this.pending = undefined
  }

  start(request: Request) {
    // Pause and revocation interrupt an inspection even while its awaited GET
    // is ahead of the user's request on the account queue.
    if (request.kind !== 'status' && !(request.kind === 'refresh' && request.automatic))
      this.generation++
    if (request.kind !== 'authorize') this.pending = undefined
    return this.generation
  }

  restore(local: Local) {
    const { grants, quitAt } = local.automation
    this.quitAt = quitAt
    this.restored = new Set(grants.map(({ id }) => id))
    delete local.automation.quitAt
  }

  returning() {
    return this.restored.size > 0 && this.returnedAt === undefined
  }

  beginRefresh(session: GitHubSession, ticket: number) {
    if (
      !this.returning() ||
      !supported(session) ||
      !this.current(session, ticket) ||
      !session.foreground?.()
    )
      return false
    this.returnedAt = Date.now()
    return true
  }

  private duringAbsence(item: InboxThread, id: string, since: number) {
    const time = Date.parse(item.updatedAt)
    return (
      this.restored.has(id) &&
      this.quitAt !== undefined &&
      this.returnedAt !== undefined &&
      time > Math.max(since, this.quitAt) &&
      time <= this.returnedAt
    )
  }

  summarize(items: InboxThread[]) {
    // Only a first-page activity can join the summary. Further inspections
    // can establish a match, but cannot extend the automatic write window.
    for (const item of items) if (item.activity) this.review.add(item.activity)
  }

  dismissReturn() {
    this.review.clear()
  }

  // A UI can still hold a selection after its signals expire. Never
  // downgrade the request to an unchecked manual action in that case.
  wasPresented(activity: string) {
    return this.presented.has(activity)
  }

  private inSummary(item: InboxThread, local: Local) {
    if (
      !item.activity ||
      !this.review.has(item.activity) ||
      item.cached ||
      item.done ||
      item.unknown ||
      item.ruleAction
    )
      return false
    const { winner, blocked } = decision(item, local)
    const grant = local.automation.grants.find(({ id }) => id === winner?.id)
    return !blocked && !!grant && this.duringAbsence(item, grant.id, grant.since)
  }

  clear() {
    this.interrupt()
    this.restored.clear()
    this.review.clear()
  }

  snapshot(session: GitHubSession, local: Local, threads: InboxThread[], persistent: boolean) {
    const { grants, paused, review } = local.automation
    return {
      grants: grants.map(({ id }) => id),
      paused,
      canAuthorize: supported(session),
      canRemember: persistent && !session.account.sessionOnly,
      remembered: grants.filter((grant) => grant.remember).map(({ id }) => id),
      handleAway: grants.filter((grant) => grant.away).map(({ id }) => id),
      reviewGrants: review.map(({ id, remember, away }) => ({ id, remember, away })),
      returnReview: threads.flatMap((item) => {
        if (!item.activity || !this.inSummary(item, local)) return []
        this.presented.add(item.activity)
        return [item.activity]
      }),
    }
  }

  preview(): Preview | undefined {
    if (!this.pending) return
    const { id, token, count } = this.pending
    return { id, token, count }
  }

  control(
    session: GitHubSession,
    request: Control,
    local: Local,
    items: InboxThread[],
    ticket: number,
  ): InboxOutcome {
    if (ticket !== this.generation) return 'stale'
    const state = local.automation
    if (request.kind === 'revoke') {
      state.grants = state.grants.filter(({ id }) => id !== request.id)
      state.review = state.review.filter(({ id }) => id !== request.id)
      this.restored.delete(request.id)
      return 'ok'
    }
    if (request.kind === 'pause') {
      state.paused = request.paused
      if (!state.paused) {
        for (const grant of state.grants) grant.since = Date.now()
        this.restored.clear()
      }
      return 'ok'
    }
    if (
      !local.permissions.read ||
      !local.rules.enabled ||
      !supported(session) ||
      !session.foreground?.()
    )
      return 'denied'
    const rule = enabledRules(local.rules).find((rule) => rule.id === request.id)
    if (!rule || !supportsAutomatic(rule)) return 'denied'
    if (request.kind === 'preview') {
      const count = items.filter((item) => {
        const { winner, blocked } = decision(item, local)
        return !blocked && winner?.id === rule.id
      }).length
      if (!count && ['dependency', 'push', 'report'].includes(rule.category ?? '')) return 'denied'
      this.pending = { id: rule.id, token: randomUUID(), count, expires: Date.now() + 60_000 }
      return 'ok'
    }
    const preview = this.pending
    this.pending = undefined
    if (
      !request.confirmed ||
      !preview ||
      preview.token !== request.preview ||
      preview.id !== request.id ||
      preview.expires < Date.now()
    )
      return 'stale'
    if ((request.away && !request.remember) || (request.remember && session.account.sessionOnly))
      return 'denied'
    if (state.grants.some((grant) => grant.id === rule.id)) return 'denied'
    state.review = state.review.filter(({ id }) => id !== rule.id)
    state.grants.push({
      id: rule.id,
      since: Date.now(),
      remember: !!request.remember,
      away: !!request.away,
    })
    return 'ok'
  }

  async inspect(
    session: GitHubSession,
    items: InboxThread[],
    local: Local,
    ticket: number,
    limit = 8,
  ) {
    // A few independent subject reads at a time, only after opting in. On the
    // next request prioritize unverified and then least recent facts.
    const candidates = items
      .filter((item) => candidate(item, local.rules))
      .sort((a, b) => (a.signals?.at ?? 0) - (b.signals?.at ?? 0))
    for (const item of candidates.slice(0, limit)) {
      if (!this.current(session, ticket)) break
      item.signals = await this.check(session, item, local, ticket)
    }
  }

  private check(session: GitHubSession, item: InboxThread, local: Local, ticket: number) {
    return inspectThread(
      { ...session, current: () => this.current(session, ticket) },
      item,
      local.rules,
      local.readPoints?.find((point) => point.id === item.id),
    )
  }

  private current(session: GitHubSession, ticket: number) {
    return (
      ticket === this.generation &&
      session.current() &&
      !session.lifetime.aborted &&
      !session.signal.aborted
    )
  }

  async automatic(
    session: GitHubSession,
    fresh: InboxThread[],
    local: Local,
    ticket: number,
    latestThread: (id: string) => Promise<unknown>,
    send: (item: InboxThread, allowed: () => boolean) => Promise<InboxOutcome>,
    returning = false,
  ) {
    const { grants, paused } = local.automation
    const eligible = (id: string, item: InboxThread) => {
      const grant = grants.find((entry) => entry.id === id)
      const time = Date.parse(item.updatedAt)
      if (!grant || !(time > grant.since && time <= Date.now())) return false
      if (!this.restored.has(id)) return true
      if (this.returnedAt !== undefined && time > this.returnedAt) return true
      return returning && grant.away && this.duringAbsence(item, id, grant.since)
    }
    const allowed = () =>
      this.current(session, ticket) &&
      session.foreground?.() === true &&
      !paused &&
      supported(session) &&
      local.permissions.read &&
      local.rules.enabled &&
      !!grants.length
    if (!allowed()) return
    const since = Math.min(...grants.map((grant) => grant.since))
    const candidates = fresh.filter(
      (item) =>
        Date.parse(item.updatedAt) > since &&
        !item.unknown &&
        !item.ruleAction &&
        !local.exceptions.includes(item.id) &&
        !local.reminders.some(({ id }) => id === item.id) &&
        candidate(item, local.rules),
    )
    // Share the normal four plus eight inspection slots on return.
    // Non-matches must not spend a write slot.
    let writes = 0
    for (const item of candidates.slice(0, returning ? 12 : 4)) {
      if (!allowed() || writes >= 4) return
      item.signals = await this.check(session, item, local, ticket)
      const { winner, blocked, matches } = decision(item, local)
      if (!winner || blocked || !eligible(winner.id, item)) continue
      // When two rules have equal priority, a local fold takes precedence
      // over an authorized automatic action in the same group.
      if (matches.some(({ rule }) => rule.custom === winner.custom && !eligible(rule.id, item)))
        continue
      // The fresh first page proved active status. Recheck that exact
      // thread for newer activity without polling the whole list again.
      if (!allowed()) return
      const raw = await latestThread(item.id)
      if (!allowed() || !raw || typeof raw !== 'object') return
      const latest = parseThread(raw, false)
      if (!latest || !sameActivity(item, latest) || ('is_done' in raw && raw.is_done !== false)) {
        item.signals.uncertain = true
        continue
      }
      if (item.kind === 'PullRequest') {
        const previous = item.signals.evidenceId
        const signals = await this.check(session, item, local, ticket)
        if (!allowed()) return
        item.signals = signals
        if (!previous || signals.evidenceId !== previous) {
          signals.uncertain = true
          continue
        }
      }
      if ((await session.hasDraft?.(item).catch(() => undefined)) !== false || !allowed()) return
      const verified = decision(item, local)
      if (verified.blocked || verified.winner?.id !== winner.id || !eligible(winner.id, item))
        continue
      // GitHub has no revision condition for DELETE. Never queue a retry,
      // including after a transport error or a pause followed by resume.
      writes++
      const outcome = await send(item, allowed)
      item.ruleAction = { id: winner.id, matches: matches.map((entry) => entry.id), outcome }
      if (outcome !== 'ok') return
    }
  }
}
