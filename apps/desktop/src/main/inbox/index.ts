import { randomUUID } from 'node:crypto'
import {
  reminderTime,
  sameSender,
  type InboxInput,
  type InboxOutcome,
  type InboxOutput,
  type InboxSnapshot,
  type InboxThread,
  type ThreadWrite,
} from '../../shared/inbox'
import type { WorkScope } from '../../shared/bridge'
import { GitHubFailure, type GitHubSession } from '../github-session'
import { confirmedPoint } from './activity'
import { inspectThread } from './evidence'
import { EarlierComments } from './history'
import { RuleAccess, sameActivity } from './rules'
import { disabled, load, noGrants, save, serial, type Local } from './store'
import { emptyPage, page, parseThread, restoreBookmark } from './notifications'
export { inboxSignOut } from './store'

type Request = InboxInput['request']
type Command = Exclude<Request, { kind: 'history' | 'previewSender' }>
type Action = Extract<Command, { updatedAt: string }>

function current(session: GitHubSession) {
  return !session.lifetime.aborted && !session.signal.aborted && session.current()
}

function failure(error: unknown, writing = false): InboxOutcome {
  if (error instanceof GitHubFailure) {
    if (error.status === 429) return 'limited'
    if (error.status === 401 || error.status === 403) return 'denied'
    if (!error.dispatched || (error.status >= 400 && error.status < 500 && error.status !== 408))
      return 'failed'
  }
  return writing ? 'unknown' : 'unavailable'
}

class Inbox {
  private rules = new RuleAccess()
  private history = new EarlierComments()
  private acknowledged = new WeakSet<InboxThread>()
  private items = new Map<string, InboxThread>()
  private active = emptyPage()
  private done = emptyPage()
  private lastComplete?: InboxSnapshot['lastComplete']
  private tail: Promise<unknown> = Promise.resolve()
  private local?: Local
  private persistent = false
  private cleanupPending = false
  private unavailable = new Set<string>()
  private bookmarkOffset = 0
  private denied = new Map<string, Set<number> | true>()
  private revision = 0
  private batch?: {
    token: string
    action: ThreadWrite
    expires: number
    targets: Map<string, string>
  }
  private deniedAt = 0
  private restored = new Set<string>()

  deny(scope: WorkScope) {
    this.batch = undefined
    this.deniedAt++
    const name = scope.repo.toLowerCase()
    for (const target of this.restored)
      if (
        scope.number === undefined
          ? target.startsWith(name + '#')
          : target === name + '#' + scope.number
      )
        this.restored.delete(target)
    const existing = this.denied.get(name)
    this.denied.set(
      name,
      scope.number === undefined || existing === true
        ? true
        : (existing ?? new Set()).add(scope.number),
    )
    this.rules.interrupt()
    for (const item of this.items.values()) {
      if (!this.hidden(item)) continue
      this.items.delete(item.id)
      this.unavailable.add(item.id)
    }
    this.lastComplete = undefined
  }

  private hidden(item: { repo: string; number?: number }) {
    if (item.number && this.restored.has(item.repo.toLowerCase() + '#' + item.number)) return false
    const denied = this.denied.get(item.repo.toLowerCase())
    return denied === true || (item.number !== undefined && denied?.has(item.number))
  }

  notification(session: GitHubSession, id: string, activity: string) {
    const item = this.items.get(id)
    if (
      current(session) &&
      session.account.version === this.version &&
      session.account.id === this.accountId &&
      this.local?.permissions.read &&
      item?.activity === activity &&
      !this.hidden(item) &&
      !this.unavailable.has(id) &&
      !item.target &&
      (item.kind === 'CheckSuite' || item.reason === 'ci_activity')
    )
      return item
  }

  constructor(
    private readonly version: string,
    private readonly accountId: number,
  ) {}

  // A page already in flight cannot replace a later confirmed action. Never
  // hold the local file queue while awaiting a GitHub request.
  run(session: GitHubSession, request: Request) {
    if (request.kind === 'permission' && !request.enabled) {
      this.revision++
      this.batch = undefined
    }
    const revision = this.revision
    const ticket = this.rules.start(request)
    const task = this.tail.then(() => {
      if (revision !== this.revision && ('updatedAt' in request || request.kind === 'batch'))
        return { outcome: 'stale' as const }
      return this.runOne(session, request, ticket)
    })
    this.tail = task.catch(() => {})
    return task
  }

  private async runOne(
    session: GitHubSession,
    request: Request,
    ticket: number,
  ): Promise<InboxOutput> {
    if (
      !current(session) ||
      this.version !== session.account.version ||
      this.accountId !== session.account.id
    )
      return { outcome: 'stale' }
    const { account, directory, storage } = session
    if (
      account.state !== 'connected' ||
      account.method === 'fine-grained' ||
      account.notifications !== 'eligible'
    )
      return { outcome: 'denied' }
    let outcome: InboxOutcome
    try {
      if (!this.local) {
        this.local = await serial(directory, account, async (path) => {
          const local = await load(path, storage, account)
          const consume = local.automation.quitAt !== undefined
          this.rules.restore(local)
          // Consume a clean exit before exposing any write permission. A crash
          // or a second frame must never replay the same absence.
          if (consume && storage && current(session)) await save(path, storage, local)
          return local
        })
      }
      // Do not touch the OS vault for an empty, disabled Inbox on launch.
      if (!this.persistent && (this.local.permissions.read || request.kind === 'permission'))
        this.persistent = !!(await storage?.isAsyncEncryptionAvailable())
      if (!current(session)) return { outcome: 'stale' }
      if (request.kind === 'previewSender') {
        const item = this.items.get(request.id)
        if (
          !this.local.permissions.read ||
          !session.foreground?.() ||
          !item ||
          !item.activity ||
          request.activity !== item.activity ||
          request.updatedAt !== item.updatedAt ||
          item.done ||
          !this.active.ids.has(item.id) ||
          this.unavailable.has(item.id) ||
          !item.signals?.identities?.some((entry) => sameSender(request.sender, entry))
        )
          return { outcome: 'stale' }
        // Preview the mapping in isolation. Do not replace live evidence,
        // inspect a new sender's text, save the rule or advance a read point.
        const rules = this.local.rules
        const senderPreview = await inspectThread(
          session,
          item,
          { ...rules, senders: [...(rules.senders ?? []), request.sender], inspectReports: false },
          this.local.readPoints?.find((point) => point.id === item.id),
        )
        if (
          !current(session) ||
          this.hidden(item) ||
          !senderPreview.identities?.some((entry) => sameSender(request.sender, entry))
        )
          return { outcome: 'stale' }
        return { outcome: 'ok', senderPreview }
      }
      if (request.kind === 'history') {
        if (!this.local.permissions.read) return { outcome: 'denied' }
        const item = this.items.get(request.id)
        const revision = this.revision
        return this.history.read(
          session,
          request,
          item,
          () =>
            !!item &&
            current(session) &&
            this.revision === revision &&
            this.items.get(request.id) === item &&
            !this.unavailable.has(item.id) &&
            !this.hidden(item),
        )
      }
      outcome = await this.execute(session, request, this.local, ticket)
      if (
        outcome === 'ok' &&
        current(session) &&
        this.local.rules.enabled &&
        (request.kind === 'refresh' || request.kind === 'inspect' || request.kind === 'action')
      ) {
        const points = this.local.readPoints ?? []
        const additions: typeof points = []
        for (const item of this.items.values()) {
          const localWrite = this.acknowledged.delete(item)
          if (this.unavailable.has(item.id) || this.hidden(item)) continue
          const point = confirmedPoint(item, localWrite)
          if (
            point &&
            !points.some((previous) => previous.id === item.id && previous.time >= point.time)
          )
            additions.push(point)
        }
        if (additions.length) {
          const readPoints = [
            ...additions,
            ...points.filter((point) => !additions.some((next) => next.id === point.id)),
          ].slice(0, 128)
          // Losing the optional baseline keeps later activity visible. Never
          // report failure of an already confirmed GitHub action.
          await this.update(session, { ...this.local, readPoints }).catch(() => {})
        }
      }
    } catch {
      return { outcome: 'storage' }
    }
    if (!current(session)) {
      if (outcome === 'unknown' && !session.lifetime.aborted) return { outcome }
      return { outcome: 'stale' }
    }
    const { permissions, reminders, bookmarks } = this.local
    const saved = new Set(bookmarks.map((item) => item.id))
    const exceptions = new Set(this.local.exceptions)
    const times = new Map(reminders.map((item) => [item.id, item]))
    const threads: InboxThread[] = []
    for (const item of this.items.values()) {
      if (this.unavailable.has(item.id) || this.hidden(item)) continue
      if (
        this.active.ids.has(item.id) ||
        this.done.ids.has(item.id) ||
        this.active.cached?.has(item.id) ||
        this.done.cached?.has(item.id) ||
        (saved.has(item.id) && item.detached) ||
        times.has(item.id) ||
        item.unknown
      ) {
        threads.push({
          ...item,
          cached: (!item.done && !item.detached && !this.active.ids.has(item.id)) || undefined,
          saved: saved.has(item.id),
          exception: exceptions.has(item.id),
          ...(item.done || item.detached ? {} : times.get(item.id)),
        })
      } else if (!item.ruleAction) this.items.delete(item.id)
    }
    const partial =
      !!this.active.next ||
      this.active.partial ||
      !!this.unavailable.size ||
      threads.some((item) => !item.done && !item.detached && !this.active.ids.has(item.id))
    const count = threads.filter((t) => !t.done && !t.cached && t.unread).length
    if (
      !partial &&
      permissions.read &&
      (request.kind === 'refresh' || request.kind === 'more' || count !== this.lastComplete?.count)
    )
      this.lastComplete = { count, at: Date.now() }
    return {
      outcome,
      ticket: request.kind === 'batch' && outcome === 'ok' ? this.batch?.token : undefined,
      preview: request.kind === 'preview' && outcome === 'ok' ? this.rules.preview() : undefined,
      snapshot: {
        ...(permissions.read
          ? {
              settings: this.local.rules,
              ...this.rules.snapshot(session, this.local, threads, this.persistent),
            }
          : {
              reviewGrants: this.local.automation.review.map(({ id, remember, away }) => ({
                id,
                remember,
                away,
              })),
            }),
        threads,
        permissions,
        receivedAt: Date.now(),
        persistent: this.persistent,
        partial,
        lastComplete: this.lastComplete,
        unavailable: permissions.read && this.unavailable.size > 0,
        unavailableBookmarks: permissions.read
          ? bookmarks.filter((b) => this.canRetry(b) && this.unavailable.has(b.id)).map((b) => b.id)
          : undefined,
        unavailableReminders: permissions.read
          ? reminders.filter(({ id }) => this.unavailableReminder(id))
          : undefined,
        cleanupPending: this.cleanupPending,
        more: { active: !!this.active.next, done: !!this.done.next },
        donePartial: this.done.partial || !!this.done.next,
        nextPoll:
          session.poll && permissions.read
            ? Math.max(this.active.pollAt ?? 0, this.done.pollAt ?? 0)
            : undefined,
      },
    }
  }

  private async update(session: GitHubSession, next: Local, stopping = false) {
    const { directory, storage, account } = session
    if (storage && this.persistent)
      await serial(directory, account, async (path) => {
        if (!current(session)) return
        await save(path, storage, next, account.sessionOnly, stopping)
      })
    if (current(session)) this.local = next
  }

  private async execute(
    session: GitHubSession,
    request: Command,
    local: Local,
    ticket: number,
  ): Promise<InboxOutcome> {
    if (request.kind === 'status') return 'ok'
    if (request.kind === 'permission') {
      const { setting, enabled } = request
      if (setting !== 'read' && !local.permissions.read) return 'denied'
      const permissions =
        setting === 'read' && !enabled ? disabled : { ...local.permissions, [setting]: enabled }
      if (!permissions.read) local.automation = noGrants(local.automation.paused)
      await this.update(session, { ...local, permissions }, !permissions.read)
      if (!permissions.read) this.reset()
      return 'ok'
    }
    if (!local.permissions.read) return 'denied'
    if (request.kind === 'dismissReturn') {
      this.rules.dismissReturn()
      return 'ok'
    }
    if (request.kind === 'batch') {
      this.batch = undefined
      if (!local.permissions.manual || !session.foreground?.()) return 'denied'
      const targets = new Map<string, string>()
      for (const { id, activity, updatedAt } of request.targets) {
        const item = this.items.get(id)
        if (
          !activity ||
          activity !== item?.activity ||
          updatedAt !== item.updatedAt ||
          item.done ||
          item.unknown ||
          item.detached ||
          targets.has(id) ||
          this.unavailable.has(id) ||
          !this.active.ids.has(id)
        )
          continue
        targets.set(id, activity)
      }
      if (!targets.size) return 'stale'
      // A slow first request can outlive Chromium's activation. Each subsequent
      // request can consume its original target once, in this document only.
      this.batch = {
        action: request.action,
        targets,
        token: randomUUID(),
        expires: Date.now() + 600000,
      }
      return 'ok'
    }
    if (request.kind === 'rules') {
      const known = [
        ...(local.rules.senders ?? []),
        ...[...this.items.values()].flatMap((item) => item.signals?.identities ?? []),
      ]
      if (
        request.settings.senders?.some(
          (entry) =>
            !known.some(
              (identity) =>
                sameSender(entry, identity) &&
                identity.login === entry.login &&
                identity.repo === entry.repo,
            ),
        )
      )
        return 'denied'
      local.automation = noGrants(local.automation.paused)
      this.rules.clear()
      await this.update(session, { ...local, rules: request.settings }, true)
      for (const item of this.items.values()) delete item.signals
      return 'ok'
    }
    if (
      request.kind === 'inspect' ||
      request.kind === 'preview' ||
      request.kind === 'authorize' ||
      request.kind === 'revoke' ||
      request.kind === 'pause'
    ) {
      const active = [...this.items.values()].filter(
        (item) => !item.done && this.active.ids.has(item.id) && !this.unavailable.has(item.id),
      )
      if (request.kind !== 'inspect') {
        if (request.kind === 'authorize' && request.remember && !this.persistent) return 'denied'
        const next = { ...local, automation: structuredClone(local.automation) }
        const result = this.rules.control(session, request, next, active, ticket)
        if (result === 'ok' && request.kind !== 'preview') {
          // Even if the vault becomes unavailable, stop revoked work now.
          const stopping = request.kind === 'revoke' || (request.kind === 'pause' && request.paused)
          if (stopping) local.automation = next.automation
          await this.update(session, next, stopping)
        }
        return result
      }
      if (request.id) {
        const item = active.find((row) => row.id === request.id && row.kind === 'PullRequest')
        if (!item || !session.foreground?.()) return 'denied'
        item.signals = await inspectThread(
          session,
          item,
          { ...local.rules, inspectReports: false },
          local.readPoints?.find((point) => point.id === item.id),
        )
        return item.signals.identities?.length ? 'ok' : 'unavailable'
      }
      if (!local.rules.enabled) return 'denied'
      await this.rules.inspect(session, active, local, ticket)
      return 'ok'
    }
    if (request.kind === 'clearUnavailable') {
      if (!this.unavailableReminder(request.id)) return 'stale'
      const reminders = local.reminders.filter(
        (entry) => entry.id !== request.id || entry.remindAt !== request.until,
      )
      if (reminders.length === local.reminders.length) return 'stale'
      await this.update(session, { ...local, reminders })
      return 'ok'
    }
    if (request.kind === 'bookmarks') return this.recover(session, local, request.id)
    if (request.kind === 'refresh' || request.kind === 'more') {
      const more = request.kind === 'more'
      const automatic = !more && request.automatic === true
      if (
        automatic &&
        (!session.poll ||
          session.foreground?.() === false ||
          Date.now() < Math.max(this.active.pollAt ?? 0, this.done.pollAt ?? 0))
      )
        return 'ok'
      const fresh: InboxThread[] = []
      let outcome: InboxOutcome = 'ok'
      for (const done of more ? [request.done] : [false, true]) {
        if (!current(session)) return 'stale'
        if (automatic && session.foreground?.() === false) return 'ok'
        const key = done ? 'done' : 'active'
        try {
          const before = this.deniedAt
          // An ETag identifies page one, but the cached list can include
          // older pages loaded after an incomplete refresh. Get a new first
          // page before considering any activity from a previous session.
          const previousPage =
            !done && !more && this.rules.returning() ? { ...this[key], etag: undefined } : this[key]
          const result = await page(session, previousPage, done, more, automatic)
          if (!current(session) || !result) return 'stale'
          this[key] = result.next
          for (const incoming of result.items) {
            if (this.hidden(incoming)) {
              this.unavailable.add(incoming.id)
              continue
            }
            if (before === this.deniedAt) this.unavailable.delete(incoming.id)
            const previous = this.items.get(incoming.id)
            this.accept(incoming)
            if (
              !done &&
              (this.rules.returning() ||
                !previous ||
                Date.parse(incoming.updatedAt) > Date.parse(previous.updatedAt))
            )
              fresh.push(incoming)
          }
        } catch (error) {
          if (automatic && session.foreground?.() === false) return 'ok'
          outcome = failure(error)
          const next = Math.max(this.active.pollAt ?? 0, this.done.pollAt ?? 0, Date.now() + 60_000)
          if (outcome === 'denied') this.reset()
          this[key].partial = true
          this[key].pollAt = next
          break
        }
      }
      // Absence, a read marker or an incomplete list never cancels a reminder.
      await this.cleanReminders(session, local)
      if (
        outcome === 'ok' &&
        !more &&
        local.rules.enabled &&
        !this.active.partial &&
        !this.done.partial
      ) {
        const returning = this.rules.beginRefresh(session, ticket)
        const active = fresh.filter(
          (item) =>
            !item.done &&
            this.items.get(item.id) === item &&
            this.active.ids.has(item.id) &&
            !this.unavailable.has(item.id),
        )
        if (automatic && session.foreground?.() === false) return outcome
        if (automatic || returning)
          await this.rules.automatic(
            session,
            active,
            local,
            ticket,
            (id) => this.latest(session, id),
            (item, allowed) => this.send(session, item, 'done', allowed),
            returning,
          )
        await this.rules.inspect(
          session,
          [
            ...active.filter((item) => !item.signals),
            ...[...this.items.values()].filter(
              (item) =>
                item.kind === 'PullRequest' &&
                this.active.ids.has(item.id) &&
                !this.unavailable.has(item.id) &&
                !active.includes(item),
            ),
          ],
          local,
          ticket,
          returning ? Math.max(0, 12 - active.filter((item) => item.signals).length) : 8,
        )
        if (returning) this.rules.summarize(active)
      }
      return outcome
    }
    return this.act(session, request, local)
  }

  private async cleanReminders(session: GitHubSession, local: Local) {
    const reminders = local.reminders.filter(({ id }) => !this.items.get(id)?.done)
    if (reminders.length === local.reminders.length) return
    try {
      await this.update(session, { ...local, reminders })
      this.cleanupPending = false
    } catch {
      // A storage failure cannot make a confirmed DELETE eligible for Retry.
      this.cleanupPending = true
    }
  }

  // Never expose retained times after sign-out until the active thread has
  // been seen again. A failed visit can hide its title without clearing it.
  private unavailableReminder(id: string) {
    const item = this.items.get(id)
    return this.unavailable.has(id) && !!item && !item.done && !item.detached && !this.hidden(item)
  }

  private canRetry(bookmark: Local['bookmarks'][number]) {
    return bookmark.bound === this.version || this.items.has(bookmark.id)
  }

  private listed(id: string) {
    return (
      this.active.ids.has(id) ||
      this.done.ids.has(id) ||
      this.active.cached?.has(id) ||
      this.done.cached?.has(id)
    )
  }

  private async recover(
    session: GitHubSession,
    local: Local,
    only?: string,
  ): Promise<InboxOutcome> {
    const pending = local.bookmarks.filter(
      ({ id }) => this.unavailable.has(id) || (!this.listed(id) && !this.items.get(id)?.detached),
    )
    // Bound the cost of a user-initiated check and rotate past broken links.
    if (this.bookmarkOffset >= pending.length) this.bookmarkOffset = 0
    const page = only
      ? pending.filter((row) => row.id === only && this.canRetry(row))
      : pending.slice(this.bookmarkOffset, this.bookmarkOffset + 10)
    for (const bookmark of page) {
      if (!current(session)) return 'stale'
      const { id } = bookmark
      const before = this.deniedAt
      try {
        const link = await restoreBookmark(session, bookmark)
        if (!current(session)) return 'stale'
        if (link && before === this.deniedAt) {
          if (link.number) this.restored.add(link.repo.toLowerCase() + '#' + link.number)
          if (this.hidden(link)) continue
          const existing = this.items.get(id)
          if (
            existing &&
            existing.target === link.target &&
            (this.listed(id) || (!existing.detached && local.reminders.some((r) => r.id === id)))
          ) {
            this.items.set(id, { ...existing, title: link.title, activity: randomUUID() })
          } else this.items.set(id, { ...link, activity: randomUUID() })
          this.unavailable.delete(id)
          continue
        }
      } catch (error) {
        if (failure(error) === 'limited') return 'limited'
      }
      if (this.canRetry(bookmark)) this.unavailable.add(id)
    }
    if (!only) this.bookmarkOffset += 10
    return 'ok'
  }

  private reset() {
    this.rules.interrupt()
    this.history = new EarlierComments()
    this.unavailable.clear()
    this.cleanupPending = false
    this.items.clear()
    this.active = emptyPage()
    this.done = emptyPage()
    this.lastComplete = undefined
  }

  private accept(incoming: InboxThread) {
    const old = this.items.get(incoming.id)
    const same =
      old &&
      old.repo === incoming.repo &&
      old.kind === incoming.kind &&
      old.target === incoming.target &&
      old.title === incoming.title &&
      old.reason === incoming.reason &&
      old.commentUrl === incoming.commentUrl &&
      old.otherComment === incoming.otherComment &&
      old.subject?.kind === incoming.subject?.kind &&
      old.subject?.id === incoming.subject?.id &&
      old.ciDestination?.kind === incoming.ciDestination?.kind &&
      old.ciDestination?.id === incoming.ciDestination?.id &&
      old.ciDestination?.attempt === incoming.ciDestination?.attempt &&
      old.updatedAt === incoming.updatedAt
    if (old && !old.detached && Date.parse(incoming.updatedAt) < Date.parse(old.updatedAt)) return
    // Done can change without advancing updated_at. A strictly newer activity
    // can bring a handled thread back. The old page cannot undo the write.
    if (old?.done && !incoming.done && same) return
    incoming.activity = same ? old.activity : randomUUID()
    if (incoming.done) this.active.ids.delete(incoming.id)
    else this.done.ids.delete(incoming.id)
    if (old?.ruleAction && same) {
      const outcome = incoming.done ? 'ok' : 'failed'
      incoming.ruleAction = { ...old.ruleAction, outcome }
    }
    if (old && sameActivity(incoming, old)) incoming.signals = old.signals
    if (old?.unknown === 'unsubscribe') incoming.unknown = 'unsubscribe'
    this.items.set(incoming.id, incoming)
  }

  private async latest(session: GitHubSession, id: string) {
    try {
      return await session.read('/notifications/threads/' + id)
    } catch (error) {
      if (error instanceof GitHubFailure && [401, 403, 404].includes(error.status)) {
        this.unavailable.add(id)
        this.lastComplete = undefined
        this.items.delete(id)
      }
      return undefined
    }
  }

  private async act(session: GitHubSession, request: Action, local: Local): Promise<InboxOutcome> {
    const item = this.items.get(request.id)
    if (!item || this.hidden(item)) return 'stale'
    if (request.kind === 'action' && request.action === 'check' && !this.unavailable.has(item.id))
      return this.checkSubscription(session, item)
    if (
      !request.activity ||
      request.activity !== item.activity ||
      request.updatedAt !== item.updatedAt
    )
      return 'stale'
    const revision = this.revision
    const { id, repo, kind, number } = item
    const action = request.kind === 'action' ? request.action : request.kind
    if ('ticket' in request && request.ticket) {
      const batch = this.batch
      if (
        !batch ||
        request.ticket !== batch.token ||
        batch.expires < Date.now() ||
        action !== batch.action ||
        batch.targets.get(id) !== request.activity ||
        !session.foreground?.()
      )
        return 'denied'
      batch.targets.delete(id)
    }
    if (request.kind === 'exception') {
      const exceptions = local.exceptions.filter((value) => value !== id)
      if (request.enabled) exceptions.push(id)
      await this.update(session, { ...local, exceptions })
      return 'ok'
    }
    if (action === 'unavailable') {
      if (!local.bookmarks.some((bookmark) => bookmark.id === id)) return 'stale'
      this.unavailable.add(id)
      return 'ok'
    }
    if (this.unavailable.has(id)) return 'stale'
    if (action === 'save' || action === 'unsave') {
      const bookmarks = local.bookmarks.filter((entry) => entry.id !== id)
      if (action === 'save') {
        if (!this.active.ids.has(id) && !this.done.ids.has(id)) return 'stale'
        bookmarks.push({ id, repo, kind, number, bound: this.version })
      }
      await this.update(session, { ...local, bookmarks })
      return 'ok'
    }
    if (item.done || item.detached) return 'stale'
    const reminder = local.reminders.find((entry) => entry.id === id)
    const remaining = local.reminders.filter((entry) => entry.id !== id)
    if (request.kind === 'snooze') {
      if (!reminder && !this.active.ids.has(id)) return 'stale'
      const next = { id, remindAt: request.until, morning: request.morning }
      if ((reminderTime(next) ?? 0) <= Date.now()) return 'stale'
      await this.update(session, { ...local, reminders: [...remaining, next] })
      return 'ok'
    }
    const displayed = action === 'displayed'
    if (displayed && session.foreground?.() === false) return 'stale'
    if (
      action === 'clear' ||
      (displayed && reminder && (reminderTime(reminder) ?? Infinity) <= Date.now())
    ) {
      await this.update(session, { ...local, reminders: remaining })
      if (action === 'clear') return 'ok'
    }
    if (revision !== this.revision) return 'stale'
    if (displayed && (!local.permissions.automatic || !item.unread)) return 'ok'
    if (!current(session) || !this.active.ids.has(id)) return 'stale'
    // Dismissing a local reminder needs only a successful display. A remote
    // read additionally needs fresh evidence for the exact displayed activity.
    if (displayed && session.poll) {
      if (!session.foreground?.()) return 'stale'
      const latest = await this.latest(session, id)
      if (
        !current(session) ||
        revision !== this.revision ||
        this.hidden(item) ||
        !latest ||
        typeof latest !== 'object'
      )
        return 'stale'
      const fresh = parseThread(latest, 'is_done' in latest && latest.is_done === true)
      if (!fresh || fresh.id !== id || this.hidden(fresh)) return 'stale'
      if (!sameActivity(item, fresh) || ('is_done' in latest && latest.is_done !== false)) {
        this.accept(fresh)
        return 'stale'
      }
      if (!session.foreground()) return 'stale'
    }
    if (!displayed && !local.permissions.manual) return 'denied'
    if (item.unknown) return 'unknown'
    if (displayed || action === 'read') {
      if (!item.unread) return 'ok'
      return this.send(session, item, 'read', displayed ? session.foreground : undefined)
    }
    if (
      action === 'unsubscribe' &&
      request.kind === 'unsubscribe' &&
      request.confirmed &&
      !item.unsubscribed
    )
      return this.send(session, item, action)
    if (action !== 'done') return 'stale'
    if (item.activity && this.rules.wasPresented(item.activity)) {
      const raw = await this.latest(session, item.id)
      const latest = raw && typeof raw === 'object' ? parseThread(raw, false) : undefined
      if (
        !latest ||
        !sameActivity(item, latest) ||
        (raw && typeof raw === 'object' && 'is_done' in raw && raw.is_done !== false)
      ) {
        if (
          latest &&
          latest.id === item.id &&
          !this.hidden(latest) &&
          raw &&
          typeof raw === 'object' &&
          (!('is_done' in raw) || raw.is_done === false)
        )
          this.accept(latest)
        return 'stale'
      }
    }
    if (revision !== this.revision || !current(session)) return 'stale'
    const outcome = await this.send(session, item, action)
    if (outcome === 'ok' && reminder) await this.cleanReminders(session, local)
    return outcome
  }

  private async send(
    session: GitHubSession,
    item: InboxThread,
    action: ThreadWrite,
    allowed?: () => boolean,
  ): Promise<InboxOutcome> {
    const revision = this.revision
    const permitted = () =>
      revision === this.revision &&
      current(session) &&
      !this.hidden(item) &&
      !this.unavailable.has(item.id) &&
      session.foreground?.() !== false &&
      allowed?.() !== false
    const path = '/notifications/threads/' + item.id
    try {
      const result =
        action === 'read'
          ? await session.write('PATCH', path, undefined, permitted)
          : await session.write(
              'DELETE',
              action === 'done' ? path : path + '/subscription',
              undefined,
              permitted,
            )
      if (result !== null || !current(session)) {
        item.unknown = action
        return 'unknown'
      }
    } catch (error) {
      const outcome = failure(error, true)
      if (outcome === 'unknown') item.unknown = action
      return outcome
    }
    if (action !== 'unsubscribe') this.acknowledged.add(item)
    if (action === 'read') item.unread = false
    else if (action === 'unsubscribe') item.unsubscribed = true
    else {
      item.done = true
      this.active.ids.delete(item.id)
      this.done.ids.add(item.id)
    }
    return 'ok'
  }

  private async checkSubscription(
    session: GitHubSession,
    item: InboxThread,
  ): Promise<InboxOutcome> {
    if (item.unknown !== 'unsubscribe') return 'stale'
    try {
      const data = await session.read('/notifications/threads/' + item.id + '/subscription')
      if (
        !data ||
        typeof data !== 'object' ||
        !('ignored' in data) ||
        typeof data.ignored !== 'boolean' ||
        !('subscribed' in data) ||
        typeof data.subscribed !== 'boolean'
      )
        return 'unknown'
      delete item.unknown
      item.unsubscribed = data.ignored || !data.subscribed
      return item.unsubscribed ? 'ok' : 'failed'
    } catch {
      return 'unknown'
    }
  }
}

// Each lifetime belongs to one document and verified credential. Digests of
// login names and account version strings do not identify a rotated CLI token.
const clients = new WeakMap<AbortSignal, Inbox>()
export function notificationForChecks(session: GitHubSession, id: string, activity: string) {
  return clients.get(session.lifetime)?.notification(session, id, activity)
}

export function denyInbox(lifetime: AbortSignal, scope: WorkScope) {
  clients.get(lifetime)?.deny(scope)
}

export function runInbox(session: GitHubSession, request: Request): Promise<InboxOutput> {
  let client = clients.get(session.lifetime)
  if (!client) {
    client = new Inbox(session.account.version, session.account.id)
    clients.set(session.lifetime, client)
  }
  return client.run(session, request)
}
