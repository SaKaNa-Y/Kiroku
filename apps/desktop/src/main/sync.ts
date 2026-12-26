import { randomUUID } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { archiveBase, destinationScope, gitSnapshotStore, type GitHost } from '@kiroku/records/git'
import { syncSnapshots, type SnapshotPreview } from '@kiroku/records/sync'
import type { SyncRequest, SyncState } from '../shared/sync'
import type { ActiveCollection } from './collection'
import type { Connections } from './connections'
import type { Accounts } from './accounts'
import { verifyRoot } from './source'
import { applySyncFiles, checkSyncFiles } from './sync-files'
import { archiveAfterSave, checkArchive } from './archive'
import { mergeReminders } from './merge-reminders'
import { reconcile } from './sync-recovery'
import { SyncQueue, type SavedSession } from './sync-queue'

type Session = SavedSession & {
  remote?: AbortController
  running?: Promise<void>
  decide?: (approved: boolean) => void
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
function period(session: Session) {
  const { frequency } = session.state.grants
  return frequency === 'off'
    ? undefined
    : Date.now() + (frequency === 'auto' ? 2 : Number(frequency)) * 60000
}
export class RecordsSync {
  private readonly sessions = new Map<string, Session>()
  private readonly queue: SyncQueue
  private readonly retiring = new Set<Promise<void>>()
  private closing = false
  private timer?: ReturnType<typeof setInterval>
  constructor(
    profile: string,
    private readonly connections: Pick<Connections, 'find'>,
    private readonly accounts: Pick<Accounts, 'run' | 'readBatch'> &
      Partial<Pick<Accounts, 'backgroundDelay' | 'destination'>>,
  ) {
    this.queue = new SyncQueue(profile)
  }
  restore() {
    try {
      for (const session of this.queue.all()) {
        if (session.pending || ['checking', 'saving', 'preview'].includes(session.state.stage))
          blocked(session.state, 'conflict')
        for (const [url, value] of Object.entries(session.observations))
          if (value.visibility !== 'public') delete session.observations[url]
        if (session.archivePlan || session.archiveDue) blocked(session.state, 'archive-blocked')
        this.sessions.set(session.connection, session)
      }
    } catch {
      return
    }
    this.resume()
  }
  resume() {
    this.closing = false
    clearInterval(this.timer)
    this.wake()
    this.timer = setInterval(() => this.tick(), 5000)
    this.timer.unref()
  }
  wake() {
    if (this.closing) return
    for (const session of this.sessions.values()) {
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
          .finally(() => {
            session.running = undefined
            this.save(session)
          })
          .catch(() => blocked(session.state, 'queue'))
      }
    }
  }
  private tick() {
    if (this.closing) return
    for (const session of this.sessions.values()) {
      this.pace(session)
      if (
        session.running ||
        session.pending ||
        !session.next ||
        Math.max(session.next, session.state.retryAt ?? 0) > Date.now()
      )
        continue
      if (session.state.stage === 'idle' || session.state.stage === 'waiting')
        this.start(session, false)
    }
  }
  async drain() {
    this.closing = true
    clearInterval(this.timer)
    for (const session of this.sessions.values()) session.decide?.(false)
    await Promise.allSettled([
      ...this.retiring,
      ...[...this.sessions.values()].map((session) => session.running),
    ])
  }
  accountChanged(version?: string) {
    for (const session of this.sessions.values()) {
      if (!session.account || session.account === version) continue
      try {
        this.disconnect(session.connection)
      } catch {
        // Account removal already succeeded. The old binding cannot authorize a new round.
        console.warn('Could not clear the previous sync queue.')
      }
    }
  }
  disconnect(id: string) {
    const session = this.sessions.get(id)
    if (!session) return
    session.decide?.(false)
    session.remote?.abort()
    session.remote = undefined
    session.generation = randomUUID()
    session.next = undefined
    session.observations = {}
    session.state = empty(session.path)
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
  }
  private save(session: Session) {
    if (this.sessions.get(session.connection) !== session) return
    const { running: _, decide: __, remote: ___, ...saved } = session
    this.queue.put(saved)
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
  async request(active: ActiveCollection, input: SyncRequest): Promise<SyncState> {
    const { view, root } = active
    const id = view.connectionId
    if (this.closing || input.viewId !== view.viewId || !id) throw new Error('access-changed')
    const account = await this.account()
    let session = this.sessions.get(id)
    if (
      session &&
      (session.account !== account ||
        session.identity !== root.identity ||
        session.path !== root.path ||
        session.sourceId !== view.collection.sourceId)
    ) {
      if (session.decide) {
        session.decide(false)
        await session.running
        if (this.sessions.get(id) !== session) throw new Error('access-changed')
      }
      if (
        (session.pending || session.archivePlan) &&
        !session.running &&
        account &&
        input.action === 'configure' &&
        input.grants.read &&
        input.grants.write &&
        session.identity === root.identity &&
        session.path === root.path &&
        session.sourceId === view.collection.sourceId
      ) {
        // Recheck the old plan locally under fresh authority. Never replay it or transfer observations.
        session.account = account
        session.remote?.abort()
        session.remote = undefined
        session.generation = randomUUID()
        session.confirmed = false
        session.rebound = true
        session.observations = {}
        session.manual = true
        session.state = empty(root.path)
        session.state.grants = { ...input.grants, frequency: 'off', privateSources: [] }
        session.next = undefined
        blocked(session.state, 'conflict')
        this.save(session)
        if (session.archivePlan) this.resumeArchive(session)
        else this.recover(session, false)
        return structuredClone(session.state)
      }
      if (
        input.action !== 'configure' ||
        session.running ||
        session.pending ||
        session.archivePlan
      ) {
        const state = empty(root.path)
        state.problems = [
          { reason: session.pending ? 'conflict' : account ? 'access-changed' : 'sign-in' },
        ]
        return state
      }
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
        confirmed: false,
        generation: randomUUID(),
        observations: {},
        attempts: 0,
        manual: true,
      }
      this.sessions.set(id, session)
    }
    const { state } = session
    if (input.action === 'configure') {
      if (input.grants.read && !account) {
        blocked(state, 'sign-in')
        return state
      }
      if (!input.grants.read) input.grants.privateSources = []
      if (input.grants.privateSources.length) {
        if (!state.grants.read || !input.grants.read) throw new Error('access-changed')
        const generation = session.generation
        await this.authorized(session, generation)
        const check = await this.destination(session)
        await this.authorized(session, generation)
        if (this.exposed(session, check.destination)) return state
        if (
          check.key !== session.destinationKey ||
          (check.destination !== 'no-remote' &&
            (!input.grants.verifyRemote || !check.proof || check.proof !== session.proof))
        )
          throw new Error('access-changed')
      }
      session.remote?.abort()
      session.remote = undefined
      session.generation = randomUUID()
      session.decide?.(false)
      const { frequency: _old, ...previous } = state.grants
      const { frequency: _next, ...next } = input.grants
      if (!isDeepStrictEqual(previous, next)) session.observations = {}
      state.grants = input.grants
      state.problems = []
      state.preview = undefined
      state.stage = 'idle'
      state.pending = 0
      session.next = period(session)
      if (session.pending) blocked(state, 'conflict')
      if (!state.grants.archive) session.archiveDue = undefined
      if (session.archivePlan) blocked(state, 'archive-blocked')
      try {
        this.save(session)
      } catch {
        state.grants = empty(root.path).grants
        session.next = undefined
        blocked(state, 'queue')
      }
    } else if (input.action === 'archive') {
      if (
        session.running ||
        session.pending ||
        session.archivePlan ||
        session.archiveDue ||
        !state.grants.archive ||
        !state.grants.commit ||
        !state.grants.read ||
        !state.grants.write ||
        state.stage !== 'idle' ||
        !session.confirmed
      )
        throw new Error('access-changed')
      this.resumeArchive(session, true)
    } else if (input.action === 'start' || input.action === 'retry') {
      if (!session.running && session.archivePlan && input.action === 'retry')
        this.resumeArchive(session)
      else if (!session.running && session.pending && input.action === 'retry')
        this.recover(session, true)
      else if (
        !session.running &&
        !session.pending &&
        state.grants.read &&
        (!state.retryAt || state.retryAt <= Date.now())
      )
        this.start(session, true)
    } else if (input.action === 'confirm' || input.action === 'cancel') {
      if (state.preview?.id !== input.preview || !session.decide) throw new Error('access-changed')
      state.stage = input.action === 'confirm' ? 'saving' : 'idle'
      state.preview = undefined
      session.decide(input.action === 'confirm')
      session.decide = undefined
    }
    if (!state.grants.read)
      return {
        ...empty(root.path),
        stage: state.stage,
        grants: state.grants,
        problems: state.problems,
        destination: state.destination,
      }
    this.pace(session)
    const result = structuredClone(state)
    result.canArchive =
      session.confirmed &&
      state.grants.archive === true &&
      !session.pending &&
      !session.archivePlan &&
      !session.archiveDue
    if (result.retryAt && session.next) result.retryAt = Math.max(result.retryAt, session.next)
    if (input.action === 'status' && state.stage === 'idle')
      result.reminders = mergeReminders(active, session)
    return result
  }
  private resumeArchive(session: Session, explicit = false) {
    const { state, generation } = session
    state.stage = 'checking'
    const authorize = async () => {
      await this.authorized(session, generation)
      if (
        !state.grants.archive ||
        (await destinationScope(session.path)).key !== session.destinationKey
      )
        throw new Error('access-changed')
      await this.authorized(session, generation)
    }
    session.running = (async () => {
      if (state.grants.verifyRemote) await this.validateRemote(session, generation)
      if (explicit) {
        await authorize()
        const { head, branch } = await archiveBase(session.path)
        await authorize()
        const targets = Object.keys(session.observations).filter(
          (url) =>
            session.observations[url].visibility === 'public' &&
            session.observations[url].entry.state === 'merged',
        )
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
      if (due && !session.rebound) {
        const result = await archiveAfterSave(
          session,
          due.revision,
          due.branch,
          due.targets,
          authorize,
          () => this.save(session),
        )
        saved = result?.commit
      }
      await authorize()
      session.rebound = undefined
      session.archiveDue = undefined
      session.archivePlan = undefined
      state.evaluated = explicit && !saved
      if (saved)
        state.latestChange = { at: Date.now(), checked: 0, changed: 0, archiveCommit: saved }
      state.stage = 'idle'
      state.pending = 0
      if (!explicit) state.problems = []
      session.next = period(session)
    })()
      .catch(() => {
        if (state.problems?.[0]?.reason !== 'exposure') blocked(state, 'archive-blocked')
      })
      .finally(() => {
        session.running = undefined
        this.save(session)
      })
      .catch(() => blocked(state, 'queue'))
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
      if (
        !state.grants.managed ||
        (await destinationScope(session.path)).key !== session.destinationKey
      )
        throw new Error('access-changed')
      await this.authorized(session, generation)
    })
      .then((result) => {
        if (session.generation !== generation || this.sessions.get(session.connection) !== session)
          return
        if (result === 'blocked') {
          if (state.problems?.[0]?.reason !== 'exposure') blocked(state, 'conflict')
          return
        }
        if (result === 'retry' && !retry && session.manual) {
          blocked(state, 'interrupted')
          return
        }
        if (result === 'completed') {
          if (!session.rebound && pending.commit && pending.publicResults && state.grants.archive) {
            Object.assign(session.observations, pending.publicResults)
            session.archiveDue = {
              branch: pending.branch,
              revision: pending.commit,
              targets: Object.keys(pending.publicResults),
            }
          }
          session.confirmed = !session.rebound
          session.rebound = undefined
          state.latestChange = {
            at: Date.now(),
            checked: state.checked ?? 0,
            changed: pending.changes.reduce((sum, change) => sum + change.targets.length, 0),
            commit: pending.commit,
          }
          if (session.manual) state.latestManual = state.latestChange
        }
        session.pending = undefined
        session.rebound = undefined
        state.stage = 'idle'
        state.problems = []
        state.pending = 0
        session.next = period(session)
        this.save(session)
        if (session.archiveDue) {
          this.resumeArchive(session)
          return session.running
        }
        if (
          (retry || !session.manual) &&
          result === 'retry' &&
          (session.manual || session.next) &&
          (state.retryAt ?? 0) <= Date.now()
        ) {
          session.running = undefined
          this.start(session, session.manual)
          return session.running
        }
      })
      .catch(() => blocked(state, 'queue'))
      .finally(() => {
        session.running = undefined
      })
  }
  private start(session: Session, manual: boolean) {
    if (this.closing || session.archivePlan) return
    const { state, generation } = session
    state.evaluated = undefined
    session.manual = manual
    session.next = undefined
    state.stage = 'checking'
    state.pending = 0
    state.checked = 0
    state.retryAt = undefined
    state.problems = []
    try {
      this.save(session)
    } catch {
      blocked(state, 'queue')
      return
    }
    session.running = this.round(session, generation)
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
        session.running = undefined
        session.decide = undefined
        state.preview = undefined
        this.save(session)
      })
      .catch(() => blocked(state, 'queue'))
  }
  private exposed(session: Session, destination: SyncState['destination']) {
    if (destination === 'private') session.wasPrivate = true
    if (!(session.wasPrivate || session.proof) || destination !== 'public') return false
    session.wasPrivate = false
    session.proof = undefined
    session.observations = {}
    session.next = undefined
    session.state.destination = 'public'
    session.state.grants = {
      ...empty(session.path).grants,
      read: true,
      managed: session.state.grants.managed,
    }
    blocked(session.state, 'exposure')
    this.save(session)
    return true
  }
  private async validateRemote(session: Session, generation: string) {
    await this.authorized(session, generation)
    const current = await this.destination(session)
    await this.authorized(session, generation)
    if (this.exposed(session, current.destination)) throw new Error('exposure')
    if (
      current.key !== session.destinationKey ||
      current.proof !== session.proof ||
      (session.wasPrivate && current.destination === 'unknown' && session.state.grants.verifyRemote)
    ) {
      session.state.grants.privateSources = []
      session.state.destination = current.destination
      throw new Error('access-changed')
    }
  }
  private async destination(session: Session) {
    const lookup = this.accounts.destination?.bind(this.accounts)
    const { generation } = session
    const { signal } = (session.remote ??= new AbortController())
    return destinationScope(
      session.path,
      session.state.grants.verifyRemote && lookup
        ? async (repo) => {
            await this.authorized(session, generation)
            signal.throwIfAborted()
            if (!session.state.grants.verifyRemote) throw new Error('access-changed')
            return lookup(session.account, repo, signal)
          }
        : undefined,
    )
  }
  private async round(session: Session, generation: string) {
    const { state, account } = session
    const authorize = () => this.authorized(session, generation)
    await authorize()
    const destination = await this.destination(session)
    await authorize()
    if (this.exposed(session, destination.destination)) return
    state.destination = destination.destination
    if (session.destinationKey !== destination.key || session.proof !== destination.proof) {
      if (destination.destination !== 'unknown' || session.destinationKey !== destination.key)
        session.proof = destination.proof
      state.grants.privateSources = []
      session.observations = Object.fromEntries(
        Object.entries(session.observations).filter(
          ([url, value]) =>
            value.visibility === 'public' && session.archiveDue?.targets.includes(url),
        ),
      )
      session.destinationKey = destination.key
    }
    const checkDestination = async () => {
      await authorize()
      if ((await destinationScope(session.path)).key !== destination.key)
        throw new Error('access-changed')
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
    if (session.archiveDue) {
      const saved = await archive().catch((error) => {
        if (session.archivePlan) throw error
        archiveWaiting = true
        return undefined
      })
      if (saved)
        state.latestChange = { at: Date.now(), changed: 0, checked: 0, archiveCommit: saved }
    }
    let commit: string | undefined
    let changed = 0
    const publicResults: SavedSession['observations'] = {}
    const host: GitHost = {
      root: session.path,
      sourceId: session.sourceId,
      async access() {
        await checkDestination()
        const grants = state.grants
        return {
          scope: generation,
          read: grants.read,
          write: grants.managed && grants.write && !archiveWaiting,
          commit: grants.commit,
          destination: destination.destination,
          privateSources: new Set(grants.privateSources.map((item) => item.toLowerCase())),
          firstSave: !session.confirmed,
          verified(_projectId, url, entry) {
            const saved = session.observations[url]
            if (saved && isDeepStrictEqual(saved.entry, entry)) return saved.visibility
          },
        }
      },
      check: (inputs, changes, applied) => checkSyncFiles(session, inputs, changes, applied),
      apply: async (head, expected, changes, branch, verified) => {
        await checkDestination()
        if (session.generation !== generation) throw new Error('access-changed')
        if (state.grants.privateSources.length && destination.destination === 'private') {
          const current = await this.destination(session)
          await checkDestination()
          if (this.exposed(session, current.destination)) throw new Error('exposure')
          if (
            !current.proof ||
            current.proof !== destination.proof ||
            current.key !== destination.key
          ) {
            state.grants.privateSources = []
            state.destination = current.destination
            throw new Error('access-changed')
          }
        }
        state.stage = 'saving'
        for (const url of changes.flatMap((change) => change.targets)) {
          const observation = verified.get(url) ?? session.observations[url]
          if (observation?.visibility === 'public') publicResults[url] = observation
        }
        session.pending = {
          head,
          branch,
          commit: expected,
          changes,
          publicResults: state.grants.archive ? publicResults : undefined,
        }
        this.save(session)
        await applySyncFiles(session, changes, checkDestination)
      },
      complete: async (changes, verified, saved) => {
        for (const [url, value] of verified) session.observations[url] = value
        if (changes.length) {
          const branch = session.pending?.branch
          session.confirmed = true
          session.pending = undefined
          changed = changes.reduce((count, item) => count + item.targets.length, 0)
          commit = saved
          if (saved && branch && state.grants.archive && session.generation === generation)
            session.archiveDue = {
              revision: saved,
              branch,
              targets: Object.keys(publicResults),
            }
        }
        this.save(session)
      },
    }
    let prior: SnapshotPreview | undefined
    const result = await syncSnapshots({
      background: !session.manual,
      store: gitSnapshotStore(host),
      client: {
        fetch: async (targets) => {
          await authorize()
          const values = await this.accounts.readBatch(account, targets)
          if (!values) throw new Error('sign-in')
          await authorize()
          state.checked = (state.checked ?? 0) + values.length
          for (const item of values)
            if (!item.ok && item.error.retryAt)
              state.retryAt = Math.max(state.retryAt ?? 0, item.error.retryAt.getTime())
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
    const summary: import('../shared/sync').SyncSummary = {
      at: Date.now(),
      checked: state.checked ?? 0,
      changed,
      commit,
    }
    if (session.manual && result.status !== 'cancelled') state.latestManual = summary
    if (changed) state.latestChange = summary
    state.pending = 0
    state.stage = 'idle'
    state.problems = [...result.problems]
    if (archiveWaiting) {
      blocked(state, 'archive-blocked')
      return
    }
    if (session.archiveDue) {
      try {
        summary.archiveCommit = await archive()
      } catch {
        blocked(state, 'archive-blocked')
        return
      }
      state.stage = 'idle'
    }
    for (const problem of state.problems)
      if (problem.url && problem.reason !== 'local-only') delete session.observations[problem.url]
    session.next = period(session)
    if (result.status === 'stale' || result.status === 'blocked') blocked(state, 'conflict')
    const temporary = result.problems.some(({ reason }) =>
      ['network_error', 'timeout', 'rate_limited'].includes(reason),
    )
    if (!temporary) session.attempts = 0
    if (state.stage === 'idle' && !session.manual && temporary && !state.retryAt) {
      const delay = [5, 15, 30, 60, 300][session.attempts++]
      if (delay) state.retryAt = Date.now() + delay * 1000
      else {
        blocked(state, result.problems[0].reason)
        session.next = undefined
      }
    }
    if (state.retryAt && state.retryAt > Date.now()) {
      state.stage = 'waiting'
      state.pending = 1
      session.next = state.grants.frequency === 'off' ? undefined : state.retryAt
    }
    this.pace(session)
  }
  private pace(session: Session) {
    if (!session.next) return
    const { account } = session
    const demand = [...this.sessions.values()].reduce(
      (sum, other) =>
        sum +
        (other.account === account && other.state.grants.frequency !== 'off'
          ? Math.max(1, Math.ceil((other.state.checked ?? 0) / 50)) * 50
          : 0),
      0,
    )
    session.next = Math.max(
      session.next,
      Date.now() + (this.accounts.backgroundDelay?.(account, demand) ?? 0),
    )
  }
}
