import { createHash, randomUUID } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { destinationScope, gitSnapshotStore, type GitHost } from '@kiroku/records/git'
import { syncSnapshots, type SnapshotPreview, type SnapshotState } from '@kiroku/records/sync'
import type { SyncRequest, SyncState } from '../shared/sync'
import type { ActiveCollection } from './collection'
import type { Connections } from './connections'
import type { Accounts } from './accounts'
import { verifyRoot } from './source'
import { applySyncFiles, checkSyncFiles } from './sync-files'
import { SyncQueue, type SavedSession } from './sync-queue'

type Session = SavedSession & {
  running?: Promise<void>
  controller?: AbortController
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
function baseline(state: SnapshotState) {
  const hash = createHash('sha256')
  for (const item of state.files) hash.update(JSON.stringify(item))
  return hash.digest('hex')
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
  private closing = false
  private timer?: ReturnType<typeof setInterval>
  constructor(
    profile: string,
    private readonly connections: Pick<Connections, 'find'>,
    private readonly accounts: Pick<Accounts, 'run' | 'readBatch'>,
  ) {
    this.queue = new SyncQueue(profile)
  }
  restore() {
    try {
      for (const session of this.queue.all()) {
        if (
          session.pending ||
          (session.manual && session.state.stage === 'waiting') ||
          ['checking', 'saving', 'preview'].includes(session.state.stage)
        )
          blocked(session.state, 'conflict')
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
    this.timer = setInterval(() => this.tick(), 5000)
    this.timer.unref()
  }
  private tick() {
    if (this.closing) return
    for (const session of this.sessions.values()) {
      if (
        session.running ||
        session.pending ||
        !session.next ||
        Math.max(session.next, session.state.retryAt ?? 0) > Date.now()
      )
        continue
      if (session.state.stage === 'idle' || session.state.stage === 'waiting')
        this.start(session, session.state.stage === 'waiting' && session.manual)
    }
  }
  async drain() {
    this.closing = true
    clearInterval(this.timer)
    for (const session of this.sessions.values()) session.decide?.(false)
    await Promise.allSettled([...this.sessions.values()].map((session) => session.running))
  }
  accountChanged(version?: string) {
    for (const session of this.sessions.values()) {
      if (session.account && session.account !== version) this.disconnect(session.connection)
    }
  }
  suspend(id: string) {
    const session = this.sessions.get(id)
    if (!session) return
    session.controller?.abort()
    session.generation = randomUUID()
    session.decide?.(false)
    session.next = undefined
    session.state = empty(session.path)
    session.observations = {}
    session.unsaved = undefined
    this.save(session)
  }
  disconnect(id: string) {
    const session = this.sessions.get(id)
    if (!session) return
    session.controller?.abort()
    this.sessions.delete(id)
    session.decide?.(false)
    this.queue.remove(id)
  }
  private save(session: Session) {
    if (this.sessions.get(session.connection) !== session) return
    const { running: _, decide: __, controller: ___, ...saved } = session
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
  async request(
    active: ActiveCollection,
    input: SyncRequest,
    current = () => true,
  ): Promise<SyncState> {
    const { view, root } = active
    const id = view.connectionId
    if (this.closing || input.viewId !== view.viewId || !id) throw new Error('access-changed')
    const account = await this.account()
    if (!current() || this.closing) throw new Error('access-changed')
    let session = this.sessions.get(id)
    let confirmed = false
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
        if (!current() || this.sessions.get(id) !== session) throw new Error('access-changed')
      }
      if (input.action !== 'configure' || session.running || session.pending) {
        const state = empty(root.path)
        state.problems = [{ reason: account ? 'access-changed' : 'sign-in' }]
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
      if (input.grants.read && !account) {
        blocked(state, 'sign-in')
        return state
      }
      session.controller?.abort()
      session.generation = randomUUID()
      session.decide?.(false)
      const { frequency: _old, ...previous } = state.grants
      const { frequency: _next, ...next } = input.grants
      const sameAccess = isDeepStrictEqual(previous, next)
      if (!sameAccess) session.observations = {}
      if (!sameAccess || state.stage === 'preview') session.unsaved = undefined
      state.grants = input.grants
      if (sameAccess && (state.stage === 'blocked' || state.stage === 'waiting')) {
        session.next = input.grants.frequency === 'off' ? undefined : state.retryAt
      } else {
        state.problems = []
        state.preview = undefined
        state.stage = 'idle'
        state.pending = 0
        session.next = period(session)
      }
      if (session.pending) blocked(state, 'conflict')
      try {
        this.save(session)
      } catch {
        state.grants = empty(root.path).grants
        session.next = undefined
        blocked(state, 'queue')
      }
    } else if (input.action === 'start' || input.action === 'retry') {
      if (
        !session.running &&
        !session.pending &&
        state.grants.read &&
        (!state.retryAt || state.retryAt <= Date.now())
      )
        this.start(session, input.action === 'start' || session.manual)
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
    return structuredClone(state)
  }
  private start(session: Session, manual: boolean) {
    if (this.closing) return
    const { state, generation } = session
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
    session.controller = new AbortController()
    session.running = this.round(session, generation, session.controller.signal)
      .catch((error) => {
        if (session.generation !== generation) return
        const reason = error instanceof Error ? error.message : 'conflict'
        blocked(
          state,
          ['sign-in', 'access-changed', 'incompatible-overview', 'conflict'].includes(reason)
            ? reason
            : 'write-blocked',
        )
      })
      .finally(() => {
        session.controller = undefined
        session.running = undefined
        session.decide = undefined
        state.preview = undefined
        this.save(session)
      })
      .catch(() => blocked(state, 'queue'))
  }
  private async round(session: Session, generation: string, signal: AbortSignal) {
    const { state, account } = session
    const authorize = () => this.authorized(session, generation)
    await authorize()
    const destination = await destinationScope(session.path)
    signal.throwIfAborted()
    state.destination = destination.destination
    if (session.destinationKey !== destination.key) {
      state.grants.privateSources = []
      session.observations = {}
      session.unsaved = undefined
      session.destinationKey = destination.key
    }
    const checkDestination = async () => {
      await authorize()
      if ((await destinationScope(session.path)).key !== destination.key)
        throw new Error('access-changed')
      signal.throwIfAborted()
    }
    let commit: string | undefined
    let changed = 0
    const host: GitHost = {
      root: session.path,
      sourceId: session.sourceId,
      async access() {
        await checkDestination()
        const grants = state.grants
        return {
          scope: generation,
          read: grants.read,
          write: grants.managed && grants.write,
          commit: grants.commit,
          destination: destination.destination,
          privateSources: new Set(grants.privateSources.map((item) => item.toLowerCase())),
          firstSave: !session.confirmed,
          verified(projectId, url, entry) {
            const saved = session.observations[url]
            if (!saved) return
            if (isDeepStrictEqual(saved.entry, entry)) return saved.visibility
            const retained = saved.retained?.find(([id]) => id === projectId)
            if (retained && isDeepStrictEqual(retained[1], entry)) return saved.visibility
          },
        }
      },
      check: (inputs, changes, applied) => checkSyncFiles(session, inputs, changes, applied),
      apply: async (head, expected, changes) => {
        await checkDestination()
        state.stage = 'saving'
        session.pending = { head, commit: expected, changes }
        this.save(session)
        await applySyncFiles(session, changes, checkDestination, signal)
      },
      complete: async (changes, verified, saved) => {
        if (!signal.aborted) {
          for (const [url, value] of verified) session.observations[url] = value
        }
        if (changes.length) {
          session.confirmed = true
          session.pending = undefined
          changed = changes.reduce((count, item) => count + item.targets.length, 0)
          commit = saved
        }
        this.save(session)
      },
    }
    let prior: SnapshotPreview | undefined
    const result = await syncSnapshots({
      signal,
      background: !session.manual,
      store: gitSnapshotStore(host),
      retry: {
        read: (current) => {
          const cached = session.unsaved
          return new Map(
            cached && cached.baseline === baseline(current) ? Object.entries(cached.results) : [],
          )
        },
        remember: (current, verified) => {
          if (session.generation !== generation) throw new Error('access-changed')
          session.unsaved = { baseline: baseline(current), results: Object.fromEntries(verified) }
          this.save(session)
        },
      },
      client: {
        fetch: async (targets) => {
          await authorize()
          const values = await this.accounts.readBatch(account, targets, true, signal)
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
    if (result.status !== 'stale' && result.status !== 'blocked') session.unsaved = undefined
    const summary = { at: Date.now(), checked: state.checked ?? 0, changed, commit }
    if (session.manual && result.status !== 'cancelled') state.latestManual = summary
    if (changed) state.latestChange = summary
    state.pending = 0
    state.stage = 'idle'
    state.problems = [...result.problems]
    session.next = period(session)
    if (result.status === 'stale' || result.status === 'blocked') blocked(state, 'conflict')
    if (result.status !== 'cancelled' && state.retryAt && state.retryAt > Date.now()) {
      state.stage = 'waiting'
      state.pending = 1
      session.next = state.grants.frequency === 'off' ? undefined : state.retryAt
    }
  }
}
