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
  return !!session.poll && !!session.hasDraft && !!session.foreground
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
    item.unread === other.unread &&
    item.subject?.kind === other.subject?.kind &&
    item.subject?.id === other.subject?.id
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

// Preview the effect of adding one grant. Existing matches stay for manual
// review, so only execution checks the activity time against every grant.
function automaticDecision(
  item: InboxThread,
  local: Local,
  grants: ReadonlyMap<string, number>,
  preview?: string,
) {
  const { winner, blocked, matches } = decision(item, local)
  if (!winner || blocked || !supportsAutomatic(winner)) return
  const group = matches.filter(({ rule }) => rule.custom === winner.custom)
  if (preview && !group.some(({ id }) => id === preview)) return
  const activity = Date.parse(item.updatedAt)
  for (const { id } of group) {
    if (id === preview) continue
    const granted = grants.get(id)
    if (granted === undefined || (!preview && activity <= granted)) return
  }
  return { winner, matches }
}

// Grants apply only to this verified credential lifetime. A saved rule,
// refreshed document or newly signed-in account never carries a write grant.
export class RuleAccess {
  private grants = new Map<string, number>()
  private paused = false
  private pending?: Preview & { expires: number }
  private generation = 0
  private deferred = new Map<string, { activity: string; unread: boolean }>()

  // Keep only untouched first-page activities across polling intervals.
  // Resolve each against the live list, including after a 304 response.
  takeDeferred(items: ReadonlyMap<string, InboxThread>) {
    const remaining: InboxThread[] = []
    for (const [id, queued] of this.deferred) {
      const item = items.get(id)
      if (item?.activity === queued.activity && item.unread === queued.unread) remaining.push(item)
    }
    this.deferred.clear()
    return remaining
  }

  interrupt() {
    this.generation++
    this.deferred.clear()
    this.pending = undefined
  }

  start(request: Request) {
    // Pause and revocation interrupt an inspection even while its awaited GET
    // is ahead of the user's request on the account queue.
    if (request.kind !== 'status' && !(request.kind === 'refresh' && request.automatic))
      this.generation++
    if (request.kind === 'pause' || request.kind === 'revoke') this.deferred.clear()
    if ('id' in request && 'updatedAt' in request) this.deferred.delete(request.id)
    if (request.kind === 'batch') for (const { id } of request.targets) this.deferred.delete(id)
    if (request.kind !== 'authorize') this.pending = undefined
    if (
      request.kind === 'rules' ||
      (request.kind === 'permission' && request.setting === 'read' && !request.enabled)
    ) {
      this.deferred.clear()
      this.grants.clear()
    }
    if (request.kind === 'revoke') this.grants.delete(request.id)
    if (request.kind === 'pause' && request.paused) this.paused = true
    return this.generation
  }

  snapshot(session: GitHubSession) {
    return {
      grants: [...this.grants.keys()],
      paused: this.paused,
      canAuthorize: supported(session),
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
    if (request.kind === 'revoke') return 'ok'
    if (request.kind === 'pause') {
      this.paused = request.paused
      if (!this.paused) for (const id of this.grants.keys()) this.grants.set(id, Date.now())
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
      const count = items.filter((item) =>
        automaticDecision(item, local, this.grants, rule.id),
      ).length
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
    this.grants.set(rule.id, Date.now())
    return 'ok'
  }

  async inspect(
    session: GitHubSession,
    items: InboxThread[],
    local: Local,
    ticket: number,
    automatic = false,
  ) {
    // A few independent subject reads at a time, only after opting in. On the
    // next request prioritize unverified and then least recent facts.
    const allowed = () =>
      this.current(session, ticket) && (!automatic || session.foreground?.() === true)
    const candidates = items
      .filter((item) => (!automatic || !this.deferred.has(item.id)) && candidate(item, local.rules))
      .sort((a, b) => (a.signals?.at ?? 0) - (b.signals?.at ?? 0))
    for (const item of candidates.slice(0, 8)) {
      if (!allowed()) break
      item.signals = await inspectThread(session, item, local.rules, allowed)
    }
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
    latestThread: (id: string, allowed: () => boolean) => Promise<unknown>,
    send: (item: InboxThread, allowed: () => boolean) => Promise<InboxOutcome>,
  ) {
    const allowed = () =>
      this.current(session, ticket) &&
      session.foreground?.() === true &&
      !this.paused &&
      local.permissions.read &&
      local.rules.enabled &&
      !!this.grants.size
    if (!allowed()) return
    const since = Math.min(...this.grants.values())
    const candidates = fresh.filter(
      (item) =>
        Date.parse(item.updatedAt) > since &&
        !item.unknown &&
        !item.ruleAction &&
        !local.exceptions.includes(item.id) &&
        !local.reminders.some(({ id }) => id === item.id) &&
        candidate(item, local.rules),
    )
    for (const { id, activity, unread } of candidates)
      if (activity) this.deferred.set(id, { activity, unread })
    for (const item of candidates.slice(0, 4)) {
      if (!allowed()) return
      this.deferred.delete(item.id)
      item.signals = await inspectThread(session, item, local.rules, allowed)
      const eligible = automaticDecision(item, local, this.grants)
      if (!eligible) continue
      const { winner } = eligible
      // The fresh first page proved active status. Recheck that exact
      // thread for newer activity without polling the whole list again.
      if (!allowed()) return
      const raw = await latestThread(item.id, allowed)
      if (!allowed() || !raw || typeof raw !== 'object') {
        item.signals.uncertain = true
        return
      }
      const latest = parseThread(raw, false)
      if (!latest || !sameActivity(item, latest) || ('is_done' in raw && raw.is_done !== false)) {
        item.signals.uncertain = true
        continue
      }
      const draft = await session.hasDraft?.(item).catch(() => undefined)
      if (draft !== false || !allowed()) {
        item.signals.hasDraft = draft
        item.signals.uncertain = true
        return
      }
      const verified = automaticDecision(item, local, this.grants)
      if (verified?.winner.id !== winner.id) {
        item.signals.uncertain = true
        continue
      }
      // GitHub has no revision condition for DELETE. Never queue a retry,
      // including after a transport error or a pause followed by resume.
      const outcome = await send(item, allowed)
      item.ruleAction = {
        id: winner.id,
        matches: verified.matches.map((entry) => entry.id),
        outcome,
      }
      if (outcome !== 'ok') return
    }
  }
}
