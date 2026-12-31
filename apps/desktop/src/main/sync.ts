import { randomUUID } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import {
  archiveBase,
  exposureReport,
  destinationScope,
  gitSnapshotStore,
  type GitHost,
} from '@kiroku/records/git'
import {
  acquireSyncLock,
  SyncScheduler,
  planNextSync,
  runSync,
  type SnapshotPreview,
  type ScheduledRound,
  type SyncCommit,
} from '@kiroku/records/sync'
import type { SyncRequest, SyncState } from '../shared/sync'
import type { ActiveCollection } from './collection'
import type { Connections } from './connections'
import type { Accounts } from './accounts'
import { verifyRoot } from './source'
import { applySyncFiles, checkSyncFiles } from './sync-files'
import { archiveAfterSave, checkArchive } from './archive'
import {
  comparePair,
  compareTrees,
  presentCorrections,
  stageCorrections,
} from './archive-corrections'
import { mergeReminders } from './merge-reminders'
import { reconcile } from './sync-recovery'
import { SyncQueue, type SavedSession } from './sync-queue'

type Session = SavedSession & {
  joinable?: boolean
  readNonPublic?: boolean
  remote?: AbortController
  running?: Promise<void>
  controller?: AbortController
  decide?: (approved: boolean) => void
}
function canArchive(session: Session) {
  const { grants, stage } = session.state
  return (
    stage === 'idle' &&
    !session.manualRetry &&
    !session.running &&
    session.confirmed &&
    grants.archive === true &&
    grants.managed &&
    grants.write &&
    grants.commit &&
    grants.read &&
    !session.pending &&
    !session.archivePlan &&
    !session.archiveDue
  )
}
function empty(folder: string): SyncState {
  return {
    folder,
    grants: {
      managed: false,
      read: false,
      write: false,
      commit: false,
      privateSources: [],
      frequency: 'off',
    },
    pending: 0,
    stage: 'idle',
  }
}
function blocked(state: SyncState, reason: string) {
  state.stage = 'blocked'
  state.pending = 1
  state.problems = [{ reason }]
}
function clearCache(session: Session) {
  session.unsaved = undefined
  session.manualRetry = undefined
  session.pollUnsaved = undefined
}
// Cached results cannot establish private access for a different credential.
function discardPrivate(session: SavedSession) {
  let changed = false
  for (const cache of [
    session.observations,
    session.unsaved?.results,
    session.pollUnsaved?.results,
  ]) {
    if (!cache) continue
    for (const [url, value] of Object.entries(cache)) {
      if (value.visibility === 'public') continue
      delete cache[url]
      changed = true
    }
  }
  return changed
}
function cacheKey(session: Session) {
  // Polls cover waits only. A blocked full save can also contain manual references.
  return !session.manual && session.manualRetry ? 'pollUnsaved' : 'unsaved'
}
function publicPreview(session: Session) {
  const { preview } = session.state
  if (!preview || session.readNonPublic) return false
  // A save can also install evidence for targets whose snapshot did not change.
  const results = session[cacheKey(session)]?.results
  if (results && Object.values(results).some((value) => value.visibility !== 'public')) return false
  return preview.changes.every((change) =>
    change.targets.every(
      (url) => (results?.[url] ?? session.observations[url])?.visibility === 'public',
    ),
  )
}
function scheduleBusy(state: SyncState) {
  return state.stage === 'blocked' && state.problems?.[0]?.reason === 'schedule-busy'
}
function archiveBlocked(state: SyncState, error: unknown) {
  const reason =
    error instanceof Error && error.message === 'archive-unverified'
      ? 'archive-unverified'
      : 'archive-blocked'
  const problems = state.problems?.filter((item) => !item.reason.startsWith('archive-')) ?? []
  blocked(state, reason)
  state.problems = state.problems?.concat(problems)
}
function interval(session: Session) {
  const { frequency } = session.state.grants
  return frequency === 'off' ? undefined : (frequency === 'auto' ? 2 : Number(frequency)) * 60000
}
function period(session: Session) {
  const ms = interval(session)
  return ms === undefined ? undefined : Date.now() + ms
}

export class RecordsSync {
  private readonly sessions = new Map<string, Session>()
  private readonly queue: SyncQueue
  private readonly deadlines = new Map<string, number>()
  private readonly shownRetries = new WeakMap<Session, number>()
  private readonly retiring = new Set<Promise<void>>()
  private restored = false
  private closing = false
  private readonly scheduler: SyncScheduler<
    { status: string; commits: SyncCommit[] },
    SyncState | undefined,
    NonNullable<SyncState['preview']>
  >
  constructor(
    profile: string,
    private readonly connections: Pick<Connections, 'find'>,
    private readonly accounts: Pick<
      Accounts,
      'run' | 'readBatch' | 'backgroundAt' | 'destination' | 'onPaused' | 'onRotated'
    > &
      Partial<Pick<Accounts, 'session'>>,
  ) {
    this.queue = new SyncQueue(profile)
    // Background checks can reject a credential without an account IPC request.
    accounts.onPaused = (version) => {
      for (const session of this.sessions.values())
        if (session.account === version) this.revoke(session.connection)
    }
    accounts.onRotated = (version) => {
      for (const session of this.sessions.values()) {
        if (session.account !== version) continue
        try {
          // A round can hold private reminders even without a grant to write them.
          // Let only a confirmed public preview continue across the token change.
          if ((session.running || session.state.preview) && !publicPreview(session))
            this.invalidate(session, session.state.destination, 'credential')
          else if (discardPrivate(session)) this.save(session)
        } catch {
          // The preview has already been withdrawn even if its queue could not be saved.
          this.changed(session.connection)
        }
      }
    }
    this.scheduler = new SyncScheduler({
      acquire: (id) => acquireSyncLock(this.sessions.get(id)!.path, 'schedule'),
      authorization: (id) => this.sessions.get(id)?.generation,
      snapshot: (id) => {
        const state = this.sessions.get(id)?.state
        if (!state) return
        const preview = state.preview && { ...state.preview, changes: [] }
        return structuredClone({ ...state, preview })
      },
      preview: async (id, key) => {
        const session = this.sessions.get(id)
        if (!session) return
        const { generation, state } = session
        await this.authorized(session, generation)
        await this.checkKey(session, generation)
        await this.authorized(session, generation)
        if (state.grants.managed && state.grants.write && state.preview?.id === key)
          return structuredClone(state.preview)
      },
      // Automatic tracking selects waits only. A full manual request also includes references.
      automaticTargets: () => [],
      due: (id) => this.eligible(id),
      run: (id, round) => this.dispatch(id, round),
      onError: (id) => {
        const session = this.sessions.get(id)
        if (session) blocked(session.state, 'queue')
      },
    })
  }

  subscribe(listener: (connection: string) => void) {
    return this.scheduler.subscribe(undefined, (id) => {
      try {
        listener(id)
      } catch {
        console.warn('Could not notify the sync view.')
      }
    })
  }
  private changed(id: string) {
    this.scheduler.invalidate(id)
    // A successful read can change the shared allowance without hitting a rate limit.
    for (const other of this.sessions.values()) {
      const shown = this.shownRetries.get(other)
      if (shown === undefined) continue
      if (other.connection !== id && this.due(other) === shown) continue
      this.shownRetries.delete(other)
      if (other.connection !== id) this.scheduler.invalidate(other.connection)
    }
  }

  private async schedule(session: Session) {
    const { connection: id, generation, state } = session
    if (state.grants.frequency === 'off' || !state.grants.read) return this.scheduler.stop(id)
    const owned = await this.scheduler.start(id).catch(() => undefined)
    if (
      !owned &&
      !this.closing &&
      this.sessions.get(id) === session &&
      session.generation === generation
    ) {
      blocked(state, owned === false ? 'schedule-busy' : 'queue')
      this.changed(id)
    }
    return owned && session.generation === generation
  }
  private eligible(id: string) {
    const s = this.sessions.get(id)
    if (
      !s ||
      !s.next ||
      s.archivePlan ||
      s.state.grants.frequency === 'off' ||
      !s.state.grants.read
    )
      return
    if (s.running) return s.joinable && !s.pending ? this.due(s) : undefined
    if (s.pending && (s.manual || s.state.stage !== 'waiting')) return
    if (s.state.stage === 'waiting' || s.state.stage === 'idle') return this.due(s)
  }
  private async dispatch(id: string, round: ScheduledRound) {
    const s = this.sessions.get(id)!
    const commits: SyncCommit[] = []
    if (
      this.closing ||
      s.running ||
      !s.state.grants.read ||
      s.archivePlan ||
      this.providerDeadline(s) > Date.now()
    )
      return { status: 'blocked', commits }
    if (s.pending) {
      if (round.automatic) this.recover(s, false)
    } else
      this.start(s, !round.automatic, {
        ...round,
        get automatic() {
          return round.automatic
        },
        verified(commit) {
          commits.push(commit)
          round.verified(commit)
        },
      })
    await s.running
    return { status: s.state.stage, commits }
  }
  restore() {
    try {
      for (const session of this.queue.all()) {
        if (session.pending || ['checking', 'saving', 'preview'].includes(session.state.stage))
          blocked(session.state, 'conflict')
        if (session.pending) session.pending.id ??= randomUUID()
        discardPrivate(session)
        if (session.archivePlan || session.archiveDue) archiveBlocked(session.state, undefined)
        this.sessions.set(session.connection, session)
        this.deadlines.set(
          session.account,
          Math.max(
            this.providerDeadline(session),
            session.accountRetryAt ?? 0,
            session.state.retryAt ?? 0,
          ),
        )
      }
    } catch {
      return
    }
    this.restored = true
    this.resume()
  }
  resume() {
    this.closing = false
    this.scheduler.resume()
    this.wake()
  }
  wake() {
    if (this.closing) return
    this.scheduler.invalidate()
    for (const session of this.sessions.values()) {
      if (session.state.grants.frequency === 'off') this.resumeSession(session)
      else
        void this.schedule(session).then((owned) => {
          if (owned === true && !this.closing && this.sessions.get(session.connection) === session)
            this.resumeSession(session)
        })
    }
  }
  private resumeSession(session: Session) {
    if (session.pending && !session.running && session.state.grants.read)
      this.recover(session, false)
    else if (
      !session.running &&
      session.state.grants.read &&
      (session.archivePlan || session.archiveDue)
    )
      this.resumeArchive(session)
    else if (
      !session.running &&
      session.state.grants.verifyRemote &&
      session.state.grants.read &&
      session.destinationKey
    ) {
      const generation = session.generation
      session.running = this.validateRemote(session, generation)
        .catch(() => {
          if (
            session.generation === generation &&
            session.state.problems?.[0]?.reason !== 'exposure'
          )
            blocked(session.state, 'access-changed')
        })
        .finally(() => this.finish(session))
    }
  }
  private providerDeadline(session: Session) {
    return this.deadlines.get(session.account) ?? 0
  }
  private recordLimit(session: Session, deadline: number) {
    if (deadline <= this.providerDeadline(session)) return
    this.deadlines.set(session.account, deadline)
    // The observing collection can be disconnected before restart. Save the
    // account limit separately from each collection's retry and polling times.
    for (const other of this.sessions.values())
      if (other.account === session.account) this.save(other)
  }
  // Anchor the allowance to the observation, so polling cannot move the deadline forward.
  private due(session: Session) {
    const earliest = Math.max(session.next ?? 0, this.providerDeadline(session))
    if (!session.next) return earliest
    let targets = 0
    for (const other of this.sessions.values()) {
      if (other.account === session.account && other.state.grants.frequency !== 'off')
        targets += Math.max(1, Math.ceil((other.state.checked ?? 0) / 50)) * 50
    }
    return Math.max(earliest, this.accounts.backgroundAt(session.account, targets))
  }
  async drain() {
    this.closing = true
    this.scheduler.pause()
    for (const session of this.sessions.values()) session.decide?.(false)
    await Promise.allSettled([
      ...this.retiring,
      ...[...this.sessions.values()].map((session) => session.running),
    ])
    await Promise.all([...this.sessions.keys()].map((id) => this.scheduler.stop(id)))
  }
  accountChanged(version?: string) {
    for (const session of this.sessions.values()) {
      if (!session.account || session.account === version) continue
      this.revoke(session.connection)
    }
  }
  private revoke(id: string) {
    try {
      this.disconnect(id)
    } catch {
      // The binding is already invalid even if the old queue cannot be cleared.
      this.changed(id)
      console.warn('Could not clear the previous sync queue.')
    }
  }
  suspend(id: string) {
    const session = this.sessions.get(id)
    if (!session) return
    void this.scheduler.stop(session.connection)
    session.controller?.abort()
    session.remote?.abort()
    session.remote = undefined
    session.generation = randomUUID()
    session.decide?.(false)
    session.next = undefined
    session.state = empty(session.path)
    session.observations = {}
    clearCache(session)
    session.archiveDue = undefined
    this.save(session)
  }
  disconnect(id: string) {
    const session = this.sessions.get(id)
    if (!session) return
    void this.scheduler.stop(id)
    session.controller?.abort()
    session.decide?.(false)
    session.remote?.abort()
    session.remote = undefined
    session.generation = randomUUID()
    session.next = undefined
    session.observations = {}
    clearCache(session)
    session.state = empty(session.path)
    session.archiveDue = undefined
    const running = session.running
    if (running) {
      this.retiring.add(running)
      void running.finally(() => this.retiring.delete(running))
    }
    if (session.pending || session.archivePlan) {
      // Quarantine the original plan without carrying authority to a new account.
      blocked(session.state, 'conflict')
      this.save(session)
      return
    }
    this.sessions.delete(id)
    this.queue.remove(id)
    this.changed(id)
  }
  private save(session: Session) {
    if (this.sessions.get(session.connection) !== session) return
    const {
      running: _,
      decide: __,
      controller: ___,
      remote: ____,
      joinable: _____,
      readNonPublic: _readNonPublic,
      ...saved
    } = session
    const deadline = this.providerDeadline(session)
    saved.accountRetryAt = deadline > Date.now() ? deadline : undefined
    this.queue.put(saved)
    this.changed(session.connection)
  }
  private finish(session: Session, generation = session.generation) {
    session.running = undefined
    if (this.sessions.get(session.connection) !== session) return
    // A revoked plan becomes dismissible only once recovery has stopped.
    if (session.generation !== generation) return this.changed(session.connection)
    try {
      this.save(session)
    } catch {
      blocked(session.state, 'queue')
      this.changed(session.connection)
    }
  }
  private async account() {
    const result = await this.accounts.run({ action: 'list' })
    const row = result.kind === 'accounts' ? result.accounts[0] : undefined
    return row?.state === 'connected' ? row.version : ''
  }
  private async authorized(session: Session, generation: string) {
    const current = await this.connections.find(session.connection)
    if (
      !current ||
      current.path !== session.path ||
      current.sourceId !== session.sourceId ||
      current.identity !== session.identity
    )
      throw new Error('access-changed')
    await verifyRoot(session)
    if (!session.account || session.account !== (await this.account())) throw new Error('sign-in')
    if (
      this.sessions.get(session.connection) !== session ||
      session.generation !== generation ||
      !session.state.grants.read
    )
      throw new Error('access-changed')
  }
  async request(
    active: ActiveCollection,
    input: SyncRequest,
    current = () => true,
  ): Promise<SyncState> {
    const { view, root } = active
    const id = view.connectionId
    if (this.closing || input.viewId !== view.viewId || !id) throw new Error('access-changed')
    // A failed startup read may hide a pending write for this connection.
    if (!this.restored) {
      if (input.action === 'status' && input.previewId) throw new Error('access-changed')
      const state = empty(root.path)
      blocked(state, 'queue')
      return state
    }
    const account = await this.account()
    if (!current() || this.closing) throw new Error('access-changed')
    let session = this.sessions.get(id)
    const previewId = input.action === 'status' ? input.previewId : undefined
    // A stale ID must not start a session or revalidate an unrelated destination.
    if (previewId && session?.state.preview?.id !== previewId) throw new Error('invalid-preview')
    if (input.action === 'dismiss') {
      if (
        !session ||
        session.running ||
        (session.pending?.id ?? session.archivePlan?.id) !== input.plan
      )
        throw new Error('access-changed')
      // End only the selected local task. Require new grants and a fresh preview.
      this.queue.remove(id)
      this.sessions.delete(id)
      await this.scheduler.stop(id)
      this.changed(id)
      return empty(root.path)
    }
    let confirmed = false
    if (
      session &&
      (session.account !== account ||
        session.identity !== root.identity ||
        session.path !== root.path ||
        session.sourceId !== view.collection.sourceId)
    ) {
      if (previewId) throw new Error('access-changed')
      if (session.decide) {
        session.decide(false)
        await session.running
        if (!current() || this.sessions.get(id) !== session) throw new Error('access-changed')
      }
      if (
        input.action !== 'configure' ||
        session.running ||
        session.pending ||
        session.archivePlan
      ) {
        const state = empty(root.path)
        if (session.pending || session.archivePlan) {
          blocked(state, 'access-changed')
          if (!session.running) state.dismissible = session.pending?.id ?? session.archivePlan?.id
        } else state.problems = [{ reason: account ? 'access-changed' : 'sign-in' }]
        return state
      }
      // Locate keeps the connection and directory identity only for the same copy.
      confirmed =
        session.confirmed &&
        session.account === account &&
        session.identity === root.identity &&
        session.sourceId === view.collection.sourceId
      this.disconnect(id)
      session = undefined
    }
    if (!session) {
      session = {
        connection: id,
        ...root,
        account,
        sourceId: view.collection.sourceId,
        state: empty(root.path),
        confirmed,
        generation: randomUUID(),
        observations: {},
        attempts: 0,
        manual: true,
      }
      this.sessions.set(id, session)
    }
    const { state } = session
    if (input.action === 'configure') {
      const result = await this.configure(session, input, current)
      if (result) return this.present(active, session, false)
      await this.schedule(session)
      if (!current() || this.sessions.get(id) !== session) throw new Error('access-changed')
    } else if (input.action === 'compare') {
      const event = session.corrections?.find((c) => c.id === input.correction)
      if (
        !event ||
        session.running ||
        state.stage !== 'idle' ||
        !presentCorrections(active, session).some((c) => c.id === event.id && !c.gap)
      )
        throw new Error('access-changed')
      const generation = session.generation
      session.running = this.compare(session, [event], current).finally(() =>
        this.finish(session!, generation),
      )
      await session.running
      if (!current() || generation !== session.generation || this.sessions.get(id) !== session)
        throw new Error('access-changed')
    } else if (input.action === 'archive') {
      if (!canArchive(session)) throw new Error('access-changed')
      const targets = Object.entries(session.observations)
        .filter(([, item]) => item.visibility === 'public' && item.entry.state === 'merged')
        .map(([url]) => url)
      if (targets.length) this.resumeArchive(session, targets)
      else state.archiveResult = 'needMerge'
    } else if (input.action === 'start' || input.action === 'retry') {
      const takeover = scheduleBusy(state)
      if (
        input.action === 'retry' &&
        !session.running &&
        state.grants.read &&
        state.grants.frequency !== 'off'
      ) {
        const generation = session.generation
        const owned = await this.schedule(session)
        if (
          !current() ||
          this.closing ||
          this.sessions.get(id) !== session ||
          generation !== session.generation
        )
          throw new Error('access-changed')
        if (!owned) return this.present(active, session, false)
        session.next ??= period(session)
      }
      if (input.action === 'retry' && takeover && !session.running) {
        state.stage = 'idle'
        state.pending = 0
        state.problems = []
        this.save(session)
        this.resumeSession(session)
      } else if (!session.running && session.archivePlan && input.action === 'retry')
        this.resumeArchive(session)
      else if (!session.running && session.pending && input.action === 'retry')
        this.recover(session, true)
      else if (
        !session.pending &&
        state.grants.read &&
        this.providerDeadline(session) <= Date.now()
      ) {
        const fullRetry = session.manualRetry && state.stage !== 'blocked'
        if (input.action === 'retry' && !session.manual && !fullRetry && !session.archiveDue) {
          if (!session.running) this.start(session, false)
        } else {
          void this.scheduler.request(id, { authorization: session.generation }).catch(() => {})
        }
      }
    } else if (input.action === 'confirm' || input.action === 'cancel') {
      if (state.preview?.id !== input.preview || !session.decide) throw new Error('access-changed')
      state.stage = input.action === 'confirm' ? 'saving' : 'idle'
      state.preview = undefined
      session.decide(input.action === 'confirm')
      session.decide = undefined
    }
    if (input.action !== 'status') this.changed(id)
    if (previewId) {
      const preview = await this.scheduler.getPreview(id, previewId)
      if (!current() || this.closing || this.sessions.get(id) !== session)
        throw new Error('access-changed')
      if (state.preview?.id !== previewId) throw new Error('invalid-preview')
      if (!preview) throw new Error('access-changed')
      return { ...this.present(active, session, true), preview }
    }
    return this.present(active, session, input.action === 'status' || input.action === 'compare')
  }
  private async configure(
    session: Session,
    input: Extract<SyncRequest, { action: 'configure' }>,
    current: () => boolean,
  ) {
    const { state, account } = session
    const optingIn = input.grants.verifyRemote && !state.grants.verifyRemote
    if (input.grants.read && !account) {
      blocked(state, 'sign-in')
      return state
    }
    if (!input.grants.read || optingIn) input.grants.privateSources = []
    if (input.grants.privateSources.length) {
      if (!state.grants.read || !input.grants.read) throw new Error('access-changed')
      const generation = session.generation
      await this.authorized(session, generation)
      try {
        await this.validateRemote(session, generation)
      } catch (error) {
        if (state.problems?.[0]?.reason === 'exposure') return structuredClone(state)
        throw error
      }
      if (
        !current() ||
        this.closing ||
        (state.destination !== 'no-remote' &&
          (!input.grants.verifyRemote || !session.proof || state.destination !== 'private'))
      )
        throw new Error('access-changed')
    }
    session.controller?.abort()
    session.remote?.abort()
    session.remote = undefined
    session.generation = randomUUID()
    session.decide?.(false)
    const { frequency: _old, ...previous } = state.grants
    const { frequency: _next, ...next } = input.grants
    const sameAccess = isDeepStrictEqual(previous, next)
    if (!sameAccess) {
      state.archiveResult = undefined
      session.observations = {}
      state.archiveNotes = undefined
    }
    if (!sameAccess) clearCache(session)
    else if (state.stage === 'preview') session[cacheKey(session)] = undefined
    if (
      state.grants.verifyRemote &&
      !input.grants.verifyRemote &&
      state.destination !== 'no-remote'
    )
      state.destination = 'unknown'
    state.grants = input.grants
    if (!sameAccess) state.exposure = undefined
    const keepWaiting =
      state.stage === 'waiting' &&
      ((state.retryAt ?? 0) > Date.now() || input.grants.frequency !== 'off')
    if (sameAccess && state.stage === 'blocked' && !scheduleBusy(state)) {
      session.next = undefined
    } else if (sameAccess && keepWaiting) {
      session.next =
        input.grants.frequency === 'off' ? undefined : (session.next ?? period(session))
    } else {
      if (!sameAccess) session.attempts = 0
      state.problems = []
      state.preview = undefined
      state.stage = 'idle'
      state.pending = 0
      session.next = period(session)
    }
    if (session.pending) blocked(state, 'conflict')
    if (!state.grants.archive) {
      session.archiveDue = undefined
      if (session.pending) session.pending.publicResults = undefined
    }
    if (session.archivePlan) blocked(state, 'archive-blocked')
    try {
      this.save(session)
      if (optingIn && !session.pending && !session.archivePlan && !session.archiveDue) {
        const generation = session.generation
        try {
          await this.authorized(session, generation)
          const destination = await this.destination(session)
          await this.authorized(session, generation)
          await this.exposed(session, destination.destination)
          if (session.generation === generation && current()) {
            state.destination = destination.destination
            session.destinationKey = destination.key
            session.proof = destination.proof
            this.save(session)
          }
        } catch {
          if (session.generation === generation) blocked(state, 'access-changed')
        }
      }
    } catch {
      state.grants = empty(session.path).grants
      session.next = undefined
      blocked(state, 'queue')
    }
  }
  private present(active: ActiveCollection, session: Session, status: boolean) {
    const { state } = session
    const { root } = active
    const dismissible =
      !session.running && state.stage === 'blocked'
        ? (session.pending?.id ?? session.archivePlan?.id)
        : undefined
    if (!state.grants.read)
      return {
        dismissible,
        ...empty(root.path),
        stage: state.stage,
        grants: state.grants,
        problems: state.problems,
        destination: state.destination,
      }
    const manualRetry =
      state.stage === 'idle' || state.stage === 'waiting' ? session.manualRetry : undefined
    const retryScheduled =
      state.stage === 'waiting' && !!session.next && !session.manual && !manualRetry
    const deadline = this.providerDeadline(session)
    const retryAt = retryScheduled
      ? this.due(session)
      : deadline > Date.now()
        ? deadline
        : state.retryAt
    if (retryScheduled && retryAt !== undefined) this.shownRetries.set(session, retryAt)
    const followUp = status && state.stage === 'idle' ? mergeReminders(active, session) : undefined
    const snapshot = this.scheduler.getSnapshot(session.connection)!
    const result = { ...snapshot, retryAt, retryScheduled, dismissible, ...followUp }
    if (status && session.corrections?.length)
      result.corrections = presentCorrections(active, session)
    if (manualRetry) {
      result.stage = 'waiting'
      result.pending = 1
      result.problems = structuredClone(
        session.manual ? manualRetry : [...manualRetry, ...(state.problems ?? [])],
      )
    }
    result.canArchive = canArchive(session)
    // A stale toolbar action or pending recovery must not hide a background warning.
    if (state.exposure !== undefined && !result.problems?.some((p) => p.reason === 'exposure'))
      result.problems = [{ reason: 'exposure' }, ...(result.problems ?? [])]
    return result
  }
  private async sameTree(
    session: Session,
    generation: string,
    url: string,
    tested: string,
    merged: string,
  ) {
    const live = () =>
      !this.closing &&
      this.sessions.get(session.connection) === session &&
      session.generation === generation &&
      !!session.state.grants.archive &&
      session.state.grants.read
    if (!live() || this.providerDeadline(session) > Date.now()) return false
    const github = await this.accounts.session?.(session.account, AbortSignal.timeout(20_000), live)
    return (
      !!github && (await comparePair(github, url, 'public', tested, merged)) === 'same' && live()
    )
  }
  private async compare(
    session: Session,
    events: NonNullable<SavedSession['corrections']>,
    current = () => true,
  ) {
    if (!events.some((event) => event.tested.length) || !this.accounts.session) return
    const { generation } = session
    const live = () =>
      current() &&
      !this.closing &&
      this.sessions.get(session.connection) === session &&
      session.generation === generation &&
      session.state.grants.read
    try {
      if (!live() || this.providerDeadline(session) > Date.now()) return
      await this.authorized(session, generation)
      await this.checkKey(session, generation)
      const github = await this.accounts.session(session.account, AbortSignal.timeout(20_000), live)
      if (github && live()) await compareTrees(session, events, github)
    } catch {
      // A comparison cannot roll back a verified status write. Missing facts remain retryable.
    }
  }
  private async publishCorrections(session: Session, events?: SavedSession['corrections']) {
    if (!events?.length) return
    session.corrections = [...events, ...(session.corrections ?? [])]
    // Make the verified event durable before doing any further network work.
    this.save(session)
    await this.compare(session, events)
  }
  private resumeArchive(session: Session, targets?: string[]) {
    const { state, generation } = session
    state.archiveResult = undefined
    state.stage = 'checking'
    const { check: authorize, finish } = this.writeGuard(session, generation)
    session.running = (async () => {
      if (state.grants.verifyRemote) await this.validateRemote(session, generation)
      if (targets) {
        await authorize()
        const { head, branch } = await archiveBase(session.path)
        await authorize()
        session.archiveDue = { revision: head, branch, targets }
        this.save(session)
      }
      let saved: string | undefined
      if (session.archivePlan) {
        const completed = await checkArchive(session, authorize)
        if (completed) {
          saved = session.archivePlan.commit
          session.archiveDue = undefined
        }
        session.archivePlan = undefined
      }
      const due = session.archiveDue
      if (due && state.grants.archive) {
        const result = await archiveAfterSave(
          session,
          due.revision,
          due.branch,
          due.targets,
          authorize,
          () => this.save(session),
          (url, tested, merged) => this.sameTree(session, generation, url, tested, merged),
        )
        saved = result?.commit
      }
      await authorize()
      session.archiveDue = undefined
      session.archivePlan = undefined
      state.archiveResult = targets && !saved ? 'noArchive' : undefined
      if (saved)
        state.latestChange = { at: Date.now(), checked: 0, changed: 0, archiveCommit: saved }
      state.stage = 'idle'
      state.pending = 0
      state.problems = state.problems?.filter((problem) => !problem.reason.startsWith('archive-'))
      session.next = period(session)
      if (state.retryAt) this.waitForRetry(session)
    })()
      .finally(finish)
      .catch((error) => {
        if (generation === session.generation) archiveBlocked(state, error)
      })
      .finally(() => this.finish(session))
  }
  private recover(session: Session, retry: boolean) {
    const { pending, generation, state } = session
    if (!pending) return
    state.stage = 'checking'
    let validated = false
    session.running = reconcile(session, async () => {
      if (state.grants.verifyRemote && !validated) {
        await this.validateRemote(session, generation)
        validated = true
      }
      await this.authorized(session, generation)
      if (!state.grants.managed) throw new Error('access-changed')
      await this.checkKey(session, generation)
      await this.authorized(session, generation)
    })
      .then(async (result) => {
        if (session.generation !== generation || this.sessions.get(session.connection) !== session)
          return
        if (result === 'blocked') {
          if (state.problems?.[0]?.reason !== 'exposure') blocked(state, 'conflict')
          return
        }
        if (result === 'retry' && this.providerDeadline(session) > Date.now()) {
          this.waitForRetry(session)
          return
        }
        if (
          result === 'retry' &&
          (this.closing || (!retry && (session.manual || state.grants.frequency === 'off')))
        ) {
          blocked(state, 'interrupted')
          return
        }
        session.pending = undefined
        if (result === 'retry') {
          // start() persists the new round and checks the observation baseline again.
          session.running = undefined
          this.start(session, session.manual)
          return session.running
        }
        const key = cacheKey(session)
        session.observations = { ...session.observations, ...session[key]?.results }
        session[key] = undefined
        session.confirmed = true
        if (pending.commit && pending.publicResults && state.grants.archive) {
          Object.assign(session.observations, pending.publicResults)
          session.archiveDue = {
            branch: pending.branch,
            revision: pending.commit,
            targets: Object.keys(pending.publicResults),
          }
        }
        state.latestChange = {
          at: Date.now(),
          checked: state.checked ?? 0,
          changed: pending.changes.reduce((sum, change) => sum + change.targets.length, 0),
          commit: pending.commit,
        }
        if (session.manual) state.latestManual = state.latestChange
        state.stage = 'idle'
        state.problems = []
        state.pending = 0
        if (!session.manual || !state.retryAt) session.next = period(session)
        if (state.retryAt) this.waitForRetry(session)
        await this.publishCorrections(session, pending.corrections)
        if (session.generation !== generation) return
        this.save(session)
        if (session.archiveDue) {
          this.resumeArchive(session)
          return session.running
        }
      })
      .catch(() => blocked(state, 'queue'))
      .finally(() => this.finish(session, generation))
  }
  private waitForRetry(session: Session) {
    const { state } = session
    state.stage = 'waiting'
    state.pending = 1
    state.problems = [{ reason: 'rate_limited' }]
    if (state.grants.frequency === 'off') session.next = undefined
    else if (session.manual) session.next ??= period(session)
    else session.next = this.providerDeadline(session)
    if (session.manual && !session.pending) session.manualRetry = state.problems
  }
  private start(session: Session, manual: boolean, round?: ScheduledRound) {
    if (this.closing || session.archivePlan) return
    const { state, generation } = session
    state.archiveResult = undefined
    session.manual = manual
    const previous = session.next
    if (!manual) session.next = undefined
    else {
      session.manualRetry = undefined
      session.pollUnsaved = undefined
    }
    state.stage = 'checking'
    state.pending = 0
    state.archiveNotes = undefined
    state.checked = 0
    state.retryAt = undefined
    state.problems = []
    try {
      this.save(session)
    } catch {
      blocked(state, 'queue')
      return
    }
    session.controller = new AbortController()
    session.joinable = manual && !!round
    session.readNonPublic = false
    const { check, finish } = this.writeGuard(session, generation)
    session.running = this.round(
      session,
      generation,
      session.controller.signal,
      check,
      previous,
      round,
    )
      .finally(finish)
      .catch((error) => {
        if (session.generation !== generation) return
        const reason = error instanceof Error ? error.message : 'conflict'
        blocked(
          state,
          ['exposure', 'sign-in', 'access-changed', 'incompatible-overview', 'conflict'].includes(
            reason,
          )
            ? reason
            : 'write-blocked',
        )
      })
      .finally(() => {
        session.controller = undefined
        session.joinable = undefined
        session.decide = undefined
        state.preview = undefined
        this.finish(session)
      })
  }
  private invalidate(
    session: Session,
    destination: SyncState['destination'],
    change: 'destination' | 'credential' = 'destination',
  ) {
    void this.scheduler.stop(session.connection)
    session.controller?.abort()
    session.remote?.abort()
    session.remote = undefined
    session.generation = randomUUID()
    session.decide?.(false)
    session.state.preview = undefined
    // Consent belongs to the account and destination. Only the token changed on renewal.
    if (change === 'destination') session.state.grants.privateSources = []
    session.state.destination = destination
    session.observations = {}
    clearCache(session)
    session.next = undefined
    blocked(session.state, 'access-changed')
    this.save(session)
  }
  private async exposed(session: Session, destination: SyncState['destination']) {
    if (destination === 'private') session.wasPrivate = true
    if (!(session.wasPrivate || session.proof) || destination !== 'public') return
    this.invalidate(session, 'public')
    session.proof = undefined
    session.wasPrivate = false
    session.archiveDue = undefined
    if (session.pending) session.pending.publicResults = undefined
    session.state.grants = {
      ...empty(session.path).grants,
      read: true,
      managed: session.state.grants.managed,
    }
    blocked(session.state, 'exposure')
    session.state.exposure = null
    this.save(session)
    const generation = session.generation
    const report = await exposureReport(session.path).catch(() => undefined)
    if (generation === session.generation) {
      session.state.exposure = report ?? null
      this.save(session)
    }
    throw new Error('exposure')
  }
  private writeGuard(session: Session, generation: string) {
    // Revoke immediately inside a transaction. Look up the new remote only after lock release.
    let pending: (() => Promise<void>) | undefined
    return {
      check: async () => {
        await this.authorized(session, generation)
        await this.checkKey(session, generation, (lookup) => {
          pending = lookup
        })
        await this.authorized(session, generation)
      },
      finish: () => pending?.(),
    }
  }
  private async checkKey(
    session: Session,
    generation: string,
    defer?: (lookup: () => Promise<void>) => void,
  ) {
    const local = await destinationScope(session.path)
    await this.authorized(session, generation)
    if (local.key === session.destinationKey) return
    // Revoke immediately, even if a temporary mirror disappears before the next round.
    this.invalidate(session, local.destination)
    if (session.state.grants.verifyRemote) {
      const next = session.generation
      const lookup = async () => {
        await this.authorized(session, next)
        const changed = await this.destination(session)
        await this.authorized(session, next)
        await this.exposed(session, changed.destination)
      }
      if (defer) defer(lookup)
      else await lookup()
    }
    throw new Error('access-changed')
  }
  private async validateRemote(session: Session, generation: string) {
    await this.authorized(session, generation)
    const current = await this.destination(session)
    await this.authorized(session, generation)
    await this.exposed(session, current.destination)
    if (
      current.key !== session.destinationKey ||
      current.proof !== session.proof ||
      (session.wasPrivate && current.destination === 'unknown' && session.state.grants.verifyRemote)
    ) {
      this.invalidate(session, current.destination)
      throw new Error('access-changed')
    }
    await this.checkKey(session, generation)
  }
  private async destination(session: Session) {
    const { generation } = session
    const { signal } = (session.remote ??= new AbortController())
    return destinationScope(
      session.path,
      session.state.grants.verifyRemote
        ? async (repo) => {
            await this.authorized(session, generation)
            signal.throwIfAborted()
            if (!session.state.grants.verifyRemote) throw new Error('access-changed')
            return this.accounts.destination(session.account, repo, signal)
          }
        : undefined,
    )
  }
  private async round(
    session: Session,
    generation: string,
    signal: AbortSignal,
    check: () => Promise<void>,
    previous?: number,
    round?: ScheduledRound,
  ) {
    const { state, account } = session
    const authorize = () => this.authorized(session, generation)
    await authorize()
    const destination = await this.destination(session)
    await authorize()
    await this.exposed(session, destination.destination)
    await authorize()
    state.destination = destination.destination
    if (session.destinationKey !== destination.key || session.proof !== destination.proof) {
      if (destination.destination !== 'unknown' || session.destinationKey !== destination.key)
        session.proof = destination.proof
      state.grants.privateSources = []
      session.observations = {}
      clearCache(session)
      session.destinationKey = destination.key
    }
    const checkDestination = async () => {
      await check()
      signal.throwIfAborted()
    }
    const archive = async () => {
      const due = session.archiveDue
      if (!due || !state.grants.archive) return
      state.stage = 'saving'
      const result = await archiveAfterSave(
        session,
        due.revision,
        due.branch,
        due.targets,
        checkDestination,
        () => this.save(session),
        (url, tested, merged) => this.sameTree(session, generation, url, tested, merged),
      )
      session.archivePlan = undefined
      session.archiveDue = undefined
      this.save(session)
      return result?.commit
    }
    let archiveWaiting = false
    if (session.archiveDue && session.wasPrivate && destination.destination === 'unknown') {
      blocked(state, 'archive-blocked')
      return
    }
    // If access changed, let the normal sync fetch fresh facts before retrying the original task.
    const recheck = session.archiveDue?.targets.some((url) => !session.observations[url])
    if (session.archiveDue && !recheck) {
      const saved = await archive().catch((error) => {
        if (session.archivePlan || session.generation !== generation) throw error
        archiveWaiting = true
        return undefined
      })
      if (saved)
        state.latestChange = { at: Date.now(), changed: 0, checked: 0, archiveCommit: saved }
    }
    let commit: string | undefined
    let changed = 0
    const publicResults: SavedSession['observations'] = {}
    // Keep the verified starting facts available for replans of this round only.
    const baseline = { ...session.observations }
    const host: GitHost = {
      root: session.path,
      sourceId: session.sourceId,
      async access() {
        await checkDestination()
        const grants = state.grants
        return {
          // Changing the poll interval retires the running task but preserves its evidence.
          scope: JSON.stringify([
            account,
            session.identity,
            destination.key,
            destination.proof,
            { ...grants, frequency: undefined },
          ]),
          read: grants.read,
          write: grants.managed && grants.write && !archiveWaiting && !recheck,
          commit: grants.commit,
          destination: destination.destination,
          privateSources: new Set(grants.privateSources.map((item) => item.toLowerCase())),
          firstSave: !session.confirmed,
          verified(projectId, url, entry) {
            const saved = baseline[url]
            if (!saved) return
            if (isDeepStrictEqual(saved.entry, entry)) return saved.visibility
            const retained = saved.retained?.find(([id]) => id === projectId)
            if (retained && isDeepStrictEqual(retained[1], entry)) return saved.visibility
          },
        }
      },
      check: (inputs, changes, applied) => checkSyncFiles(session, inputs, changes, applied),
      signal,
      beforeWrite: async () => {
        await checkDestination()
        if (state.grants.privateSources.length && destination.destination === 'private')
          await this.validateRemote(session, generation)
        await checkDestination()
      },
      apply: async (head, expected, changes, branch, verified, inventory) => {
        await checkDestination()
        state.stage = 'saving'
        for (const url of changes.flatMap((change) => change.targets)) {
          const observation = verified.get(url) ?? session.observations[url]
          if (observation?.visibility === 'public' && observation.entry.state === 'merged')
            publicResults[url] = observation
        }
        session.pending = {
          id: randomUUID(),
          head,
          branch,
          commit: expected,
          changes,
          corrections: stageCorrections(session.corrections, changes, verified, inventory),
          publicResults:
            state.grants.archive && Object.keys(publicResults).length ? publicResults : undefined,
        }
        this.save(session)
        await applySyncFiles(session, changes, checkDestination, signal)
      },
      complete: async (changes, verified, saved) => {
        if (!signal.aborted) {
          for (const [url, value] of verified) session.observations[url] = value
        }
        if (changes.length) {
          const branch = session.pending?.branch
          changed = changes.reduce((count, item) => count + item.targets.length, 0)
          commit = saved
          if (
            saved &&
            branch &&
            state.grants.archive &&
            Object.keys(publicResults).length &&
            session.generation === generation
          )
            session.archiveDue = {
              revision: saved,
              branch,
              targets: Object.keys(publicResults),
            }
        }
      },
    }
    let prior: SnapshotPreview | undefined
    const key = cacheKey(session)
    const result = await runSync({
      attempts: session.attempts,
      retryDelays: round?.retryDelays,
      verified: round?.verified,
      signal: round ? AbortSignal.any([signal, round.signal]) : signal,
      background: !session.manual,
      store: gitSnapshotStore,
      host,
      cache: {
        read: () => session[key],
        write: (saved) => {
          if (session.generation !== generation) throw new Error('access-changed')
          session[key] = saved
          if (saved) this.save(session)
        },
      },
      client: {
        fetch: async (targets) => {
          await authorize()
          const values = await this.accounts.readBatch(
            account,
            targets,
            session.manual ? true : 'automatic',
            signal,
          )
          if (!values) throw new Error('sign-in')
          await authorize()
          // A replan can reuse earlier responses even after a revision drops their links.
          // Classify the entire round, including results outside the latest preview.
          session.readNonPublic ||= values.some(
            (value) => value.ok && value.data.visibility !== 'public',
          )
          // A preview can be cancelled or interrupted before complete() installs fresh evidence.
          // Retire only the targets we rechecked, including any that lost access.
          for (const url of targets) {
            delete session.observations[url]
            if (key === 'pollUnsaved') delete session.unsaved?.results[url]
          }
          state.checked = (state.checked ?? 0) + values.length

          // Persist the provider deadline with the pending write, even if completion is interrupted.
          for (const value of values)
            if (!value.ok && value.error.retryAt)
              state.retryAt = Math.max(state.retryAt ?? 0, value.error.retryAt.getTime())
          if (state.retryAt) this.recordLimit(session, state.retryAt)
          return values
        },
      },
      confirm: async (preview) => {
        await authorize()
        if (this.closing) return false
        const previous = prior
        prior = preview
        state.stage = 'preview'
        state.pending = preview.changes.length
        state.problems = preview.problems
        state.preview = {
          id: randomUUID(),
          revised: !!previous,
          changes: preview.changes.map((change) => ({
            ...change,
            revised:
              !!previous && !previous.changes.some((item) => isDeepStrictEqual(item, change)),
          })),
        }
        this.save(session)
        return new Promise<boolean>((resolve) => {
          session.decide = resolve
        })
      },
    })
    if (session.generation !== generation) return
    if (result.status === 'failed') throw result.error

    const summary: import('../shared/sync').SyncSummary = {
      at: Date.now(),
      checked: state.checked ?? 0,
      changed,
      commit,
    }
    if ('retryAt' in result) state.retryAt = result.retryAt
    if (session.manual && result.status !== 'cancelled') state.latestManual = summary
    state.pending = 0
    state.stage = 'idle'
    state.problems = [...result.problems]
    if (result.status === 'saved') {
      session.confirmed = true
      const corrections = session.pending?.corrections
      session.pending = undefined
      state.latestChange = summary
      await this.publishCorrections(session, corrections)
      if (generation !== session.generation) return
    }
    if (archiveWaiting) {
      blocked(state, 'archive-blocked')
      return
    }
    if (session.archiveDue && (result.status === 'unchanged' || result.status === 'saved')) {
      try {
        const saved = await archive()
        if (saved) {
          round?.verified({ type: 'archive', sha: saved })
          summary.archiveCommit = saved
          state.latestChange = summary
        }
      } catch (error) {
        if (generation === session.generation) archiveBlocked(state, error)
        return
      }
      state.stage = 'idle'
    }

    if (result.status === 'stale' || result.status === 'blocked') return blocked(state, 'conflict')
    if (result.status === 'cancelled') {
      session.next = session.manual ? previous : period(session)
      return
    }
    const plan = planNextSync(result.problems, {
      attempts: session.attempts,
      retryDelays: round?.retryDelays,
      retryAt: state.retryAt,
      interval: interval(session),
      previous,
      manual: session.manual && !round?.automatic,
    })
    session.attempts = plan.attempts
    session.next = plan.next
    if (session.manual && (result.status === 'busy' || state.retryAt))
      session.manualRetry = state.problems
    if (plan.retry?.scheduled || state.retryAt || result.status === 'busy') {
      state.stage = 'waiting'
      state.pending = 1
    }
  }
}
