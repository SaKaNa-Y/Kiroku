import { nextVerification, type VerificationPlan } from '../shared/verification'
import { inboxSignOut, markInboxExit } from './inbox/store'
import { denyOffline, drainOffline, offlineSignOut } from './offline/storage'
import type { OfflineScope } from '../shared/offline'
import { deadline, githubSession } from './github-session'
import { AvatarCache } from './avatar'
import { randomUUID } from 'node:crypto'
import { lstat, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import {
  createGitHubSync,
  readGitHubWork,
  repositoryVisibility,
  type SyncResult,
  verifyCliAccount,
  verifyTokenAccount,
  isCredentialRejected,
  verificationFailure,
} from '@kiroku/github-sync'
import type { WorkRequest, WorkResult } from '@kiroku/github-sync/work'
import writeFileAtomic from 'write-file-atomic'
import * as z from 'zod/mini'
import {
  account,
  cleanupOptions,
  type CleanupOptions,
  type Account,
  type AccountRequest,
  type AccountResult,
} from '../shared/accounts'
import { listCliAccounts } from './github-cli'
import { protect, unlock, type TokenStorage } from './token-storage'

const binding = z.strictObject({
  info: account,
  cleanup: z.optional(cleanupOptions),
  ciphertext: z.optional(z.base64()),
  scopes: z.optional(z.string()),
  graphQLRetryAt: z.optional(z.int().check(z.positive())),
})
type Binding = z.infer<typeof binding>
type Verified = Awaited<ReturnType<typeof verifyCliAccount>>

function describe(identity: Verified, method: Account['method']): Binding {
  const { id, login, scopes } = identity
  const notifications =
    method === 'fine-grained'
      ? 'unavailable'
      : scopes === undefined
        ? 'unknown'
        : scopes.split(',').some((s) => s === 'repo' || s === 'notifications')
          ? 'eligible'
          : 'unavailable'
  return binding.parse({
    info: {
      host: 'github.com',
      id,
      login,
      ...(identity.name ? { name: identity.name } : {}),
      ...(identity.avatarUrl ? { avatarUrl: identity.avatarUrl } : {}),
      version: randomUUID(),
      method,
      state: 'connected',
      status:
        identity.restRetryAt && identity.restRetryAt > Date.now() ? 'rate-limited' : 'connected',
      ...(identity.restRetryAt && identity.restRetryAt > Date.now()
        ? { retryAt: identity.restRetryAt }
        : {}),
      verifiedAt: Date.now(),
      notifications,
    },
    scopes,
  })
}

const manualReserve = 10

// A response already in flight cannot shorten a later restriction for this user.
function withRestLimit(info: Account, previous = 0): Account {
  const retryAt = Math.max(previous, info.retryAt ?? 0)
  if (retryAt <= Date.now()) return info
  return {
    ...info,
    status: info.state === 'connected' ? 'rate-limited' : info.status,
    retryAt,
  }
}

export class Accounts {
  onPaused?: (version: string) => void
  onRotated?: (version: string) => void
  private readonly avatars: AvatarCache
  private readonly path: string
  private rows: Binding[] = []
  private loaded = false
  private readonly unsavedDeactivations = new Set<string>()
  private tail = Promise.resolve()
  private readonly activity = new Map<number, AbortController>()
  private readonly budgets = new WeakMap<
    Verified,
    { remaining: number; cost: number; resetAt: number; observedAt: number }
  >()
  private readonly readers = new WeakMap<Verified, ReturnType<typeof createGitHubSync>>()
  private readonly graphQLLimits = new WeakMap<Binding, { until: number }>()
  private readonly libraryListeners = new Set<(version: string, scopes: OfflineScope[]) => void>()
  private readonly sessionListeners = new Set<(version: string) => void>()
  private readonly clients = new Map<number, Verified>()
  private readonly credentialIds = new WeakMap<Verified, string>()
  private selection?: {
    candidate?: Binding
    client?: Verified
    previous?: Account
    expires: number
  }

  constructor(
    private readonly profile: string,
    private readonly verify = verifyCliAccount,
    private readonly storage?: TokenStorage,
  ) {
    this.avatars = new AvatarCache(profile)
    this.path = join(profile, 'github-accounts.json')
  }

  // Only serialize local state changes. Verification for one login cannot block another.
  private exclusive<T>(work: () => Promise<T>): Promise<T> {
    const result = this.tail.then(async () => {
      if (!this.loaded) {
        const file = await lstat(this.path).catch((error: NodeJS.ErrnoException) => {
          if (error.code !== 'ENOENT') throw error
        })
        if (file) {
          if (!file.isFile()) throw new Error('Invalid account store')
          const rows = z.array(binding).parse(JSON.parse(await readFile(this.path, 'utf8')))
          if (
            rows.length > 1 ||
            rows.some((r) => r.info.sessionOnly || (r.info.method === 'cli') !== !r.ciphertext)
          )
            throw new Error('Invalid account store')
          this.rows = rows
        }
        this.loaded = true
      }
      return work()
    })
    this.tail = result.then(
      () => {},
      () => {},
    )
    return result
  }

  async finishInbox() {
    const account = this.rows[0]?.info
    if (account?.method === 'classic' && !account.sessionOnly && this.storage)
      await markInboxExit(this.profile, this.storage, account).catch(() => {
        // A missing clean exit disables automatic processing of the gap.
      })
  }

  async drain() {
    let pending
    let locked
    do {
      pending = this.tail
      await pending
      locked = await drainOffline(this.profile)
    } while (pending !== this.tail)
    return {
      deactivationNotSaved: this.unsavedDeactivations.size > 0,
      ...(!locked ? { offlineLockNotSaved: true as const } : {}),
    }
  }

  private list(restore = false): AccountResult {
    return {
      kind: 'accounts',
      ...(restore && this.plan ? { plan: this.plan } : {}),
      accounts: this.rows.map((r) => r.info),
      ...(this.unsavedDeactivations.size ? { deactivationNotSaved: true as const } : {}),
    }
  }

  private async persist(rows: Binding[]) {
    const saved = rows
      .filter((r) => !r.info.sessionOnly)
      .map((row) => {
        const until = this.graphQLCooldown(row).until
        return { ...row, graphQLRetryAt: until > Date.now() ? until : undefined }
      })
    await writeFileAtomic(this.path, JSON.stringify(saved), {
      mode: 0o600,
    })
    this.unsavedDeactivations.clear()
  }

  onSessionEnded(listener: (version: string) => void) {
    this.sessionListeners.add(listener)
    return () => this.sessionListeners.delete(listener)
  }

  private install(row: Binding, client: Verified) {
    const id = row.info.id
    this.clients.set(id, client)
    if (!this.credentialIds.has(client)) this.credentialIds.set(client, randomUUID())
    const current = () => this.clients.get(id) === client && this.rows.includes(row)
    client.bindSession?.({
      retryAt: (resource, response) =>
        Math.max(
          resource === 'graphql' ? this.graphQLCooldown(row).until : (row.info.retryAt ?? 0),
          response ? deadline(response) : 0,
        ),
      limited: (until) => this.exclusive(() => this.limitRest(row, until)),
      rejected: () =>
        this.exclusive(async () => {
          if (current()) await this.pause(row)
        }),
      rotated: () => {
        if (!current()) return
        this.credentialIds.set(client, randomUUID())
        this.lockOffline(row.info.version)
        // The same login and scopes do not grant the new token access to old previews.
        for (const notify of this.sessionListeners) notify(row.info.version)
        this.onRotated?.(row.info.version)
      },
    })
  }

  // A limit can arrive while a replacement is being saved. Only the deadline
  // follows the GitHub user across credentials, never the response content.
  private async limitRest(source: Binding, until: number) {
    const row = this.rows.find((r) => r.info.id === source.info.id)
    if (!row || row.info.state === 'removing' || until <= (row.info.retryAt ?? 0)) return
    row.info = withRestLimit(row.info, until)
    if (!row.info.sessionOnly) {
      // A storage error must not replace a credential rejection during CLI recovery.
      await this.persist(this.rows).catch(() => {})
    }
  }

  private retire(id: number) {
    this.plan = undefined
    this.activity.get(id)?.abort()
    this.activity.delete(id)
    this.clients.delete(id)
    const current = this.rows.find((r) => r.info.id === id)?.info
    if (current?.state === 'connected') {
      this.lockOffline(current.version)
      for (const notify of this.sessionListeners) notify(current.version)
    }
  }

  private async remove(version: string, cleanup?: CleanupOptions): Promise<AccountResult> {
    const row = this.rows.find((r) => r.info.version === version)
    if (!row) return { kind: 'stale' }
    this.retire(row.info.id)
    this.selection = undefined
    const options = row.info.state === 'removing' ? row.cleanup : cleanup
    const inactive = { ...row, cleanup: options, info: { ...row.info, state: 'removing' as const } }
    this.rows = this.rows.map((r) => (r === row ? inactive : r))
    if (
      !row.info.sessionOnly &&
      (row.info.state !== 'removing' || this.unsavedDeactivations.has(version))
    ) {
      this.unsavedDeactivations.add(version)
      try {
        await this.persist(this.rows)
      } catch {
        return { kind: 'deactivation-not-saved' }
      }
    }
    try {
      const remaining = this.rows.filter((r) => r !== inactive)
      // The retired binding cannot resume. Repeat the same cleanup after a storage failure.
      await inboxSignOut(
        this.profile,
        this.storage,
        row.info,
        options ?? { bookmarks: false, reminders: false },
      )
      await offlineSignOut(this.profile, this.storage, row.info, {
        copies: options?.copies === true,
        follows: options?.follows === true,
      })
      await this.avatars.clear()
      if (!row.info.sessionOnly) await this.persist(remaining)
      this.rows = remaining
      return this.list()
    } catch {
      return { kind: 'cleanup-incomplete' }
    }
  }

  private async save(next: Binding, client?: Verified): Promise<AccountResult> {
    const id = next.info.id
    const current = this.rows[0]
    if (current && current.info.id !== id) return { kind: 'wrong-account' }
    // A replacement for the same GitHub.com account inherits only its deadlines.
    next.info = withRestLimit(next.info, current?.info.retryAt)
    const until = current && this.graphQLCooldown(current).until
    next.graphQLRetryAt = until && until > Date.now() ? until : undefined
    if (current && current.info.sessionOnly !== next.info.sessionOnly) await this.avatars.clear()
    // Switching to session access must still erase a remembered binding.
    if (!next.info.sessionOnly || (current && !current.info.sessionOnly)) await this.persist([next])
    this.retire(id)
    this.rows = [next]
    if (client) {
      this.install(next, client)
      this.plan = nextVerification(next.info, false)
    }
    return this.list()
  }

  async run(input: AccountRequest): Promise<AccountResult> {
    try {
      switch (input.action) {
        case 'open-profile':
          // Only the IPC handler can authorize an external navigation.
          return { kind: 'stale' }
        case 'avatar': {
          const row = await this.exclusive(async () => this.rows[0])
          if (
            !row ||
            row.info.version !== input.version ||
            row.info.state === 'removing' ||
            !this.rows.includes(row)
          )
            return { kind: 'stale' }
          const mode =
            row.info.state === 'connected' && row.info.status === 'connected'
              ? input.mode
              : 'cached'
          const image = await this.avatars.get(row.info, mode)
          return this.rows.includes(row) ? { kind: 'avatar', image } : { kind: 'stale' }
        }
        case 'list-cli':
          return listCliAccounts()
        case 'list': {
          if (input.restore) await Promise.allSettled(this.pending.values())
          return await this.exclusive(async () => this.list(input.restore))
        }
        case 'cancel':
          this.selection = undefined
          return { kind: 'cancelled' }
        case 'removal-info':
          return await this.exclusive(async (): Promise<AccountResult> => {
            const owner = this.rows.find((row) => row.info.version === input.version)
            if (!owner) return { kind: 'stale' }
            const counts = await inboxSignOut(this.profile, this.storage, owner.info)
            const { copies, follows } = await offlineSignOut(this.profile, this.storage, owner.info)
            return { kind: 'removal-info', ...counts, copies, follows }
          })
        case 'remove':
          return await this.exclusive(() => this.remove(input.version, input.cleanup))
        case 'verify-token':
        case 'verify-cli':
          return await this.preview(input)
        case 'confirm':
          return await this.exclusive(async () => {
            const pending = this.selection
            const next = pending?.candidate
            if (
              !next ||
              !pending?.client ||
              next.info.version !== input.preview ||
              Date.now() >= pending.expires
            )
              return { kind: 'stale' }
            this.selection = undefined
            const current = this.rows[0]
            if (current?.info.version !== pending.previous?.version) return { kind: 'stale' }
            return this.save(next, pending.client)
          })
        case 'recheck':
          return await this.recheck(input.version, input.manual)
      }
    } catch {
      return { kind: 'save-failed' }
    }
  }

  private async preview(
    input: Extract<AccountRequest, { action: 'verify-cli' | 'verify-token' }>,
  ): Promise<AccountResult> {
    const selection = { expires: Date.now() + 120_000 }
    this.selection = selection
    const row = await this.exclusive(async () => this.rows[0])
    if (this.selection !== selection) return { kind: 'stale' }
    // Replacement previews must verify the same GitHub user, who shares the API budget.
    const retryAt = row?.info.retryAt
    if (retryAt && retryAt > Date.now()) return { kind: 'rate-limited', retryAt }
    try {
      const identity =
        input.action === 'verify-cli'
          ? await this.verify(input.login, false, undefined, () => ({
              id: row?.info.id,
              retryAt: this.rows.find((r) => r.info.id === row?.info.id)?.info.retryAt,
              cancelled: this.selection !== selection || Date.now() >= selection.expires,
            }))
          : await verifyTokenAccount(input.token)
      // Canceling a preview discards its credentials, but cannot refund a request.
      const until = identity.restRetryAt
      if (row && row.info.id === identity.id && until && until > Date.now())
        await this.exclusive(() => this.limitRest(row, until))
      if (this.selection !== selection || Date.now() >= selection.expires) return { kind: 'stale' }
      const method =
        input.action === 'verify-cli'
          ? 'cli'
          : input.token.startsWith('github_pat_')
            ? 'fine-grained'
            : 'classic'
      const next = describe(identity, method)
      const previous = row?.info
      if (
        (previous && previous.id !== identity.id) ||
        (input.replacing && previous?.version !== input.replacing)
      )
        return { kind: 'wrong-account' }
      if (previous?.state === 'removing')
        return {
          kind: this.unsavedDeactivations.has(previous.version)
            ? 'deactivation-not-saved'
            : 'cleanup-incomplete',
        }
      if (input.action === 'verify-token') {
        if (input.remember === false) next.info.sessionOnly = true
        else {
          try {
            next.ciphertext = await protect(this.storage, input.token)
          } catch {
            if (this.selection !== selection || Date.now() >= selection.expires)
              return { kind: 'stale' }
            return { kind: 'storage-unavailable' }
          }
        }
      }
      if (this.selection !== selection || Date.now() >= selection.expires) return { kind: 'stale' }
      const pending = { ...selection, candidate: next, client: identity, previous }
      this.selection = pending
      const version = next.info.version
      setTimeout(() => {
        if (this.selection?.candidate?.info.version === version) this.selection = undefined
      }, selection.expires - Date.now()).unref()
      return {
        kind: 'preview',
        previous,
        next: next.info,
        liveEvents: method === 'cli' ? 'unknown' : 'unavailable',
        review: 'unknown',
        repositories: 'unknown',
      }
    } catch (error) {
      const failure = verificationFailure(error)
      const sameLogin =
        row?.info.method === 'cli' &&
        input.action === 'verify-cli' &&
        row.info.login.toLowerCase() === input.login.toLowerCase()
      // A 429 lacks a user ID. Only a matching saved CLI login can share it.
      if (
        row &&
        'retryAt' in failure &&
        failure.retryAt &&
        (sameLogin || failure.status === 'rejected')
      )
        await this.exclusive(() => this.limitRest(row, failure.retryAt))
      if (this.selection !== selection || Date.now() >= selection.expires) return { kind: 'stale' }
      if (failure.status === 'rate-limited')
        return {
          kind: 'rate-limited',
          retryAt: Math.max(sameLogin ? (row.info.retryAt ?? 0) : 0, failure.retryAt),
        }
      return { kind: isCredentialRejected(error) ? 'rejected' : 'unavailable' }
    }
  }

  // Window recreation must not reset the retry budget. A new process starts fresh.
  private plan?: VerificationPlan
  private readonly pending = new Map<string, Promise<AccountResult>>()

  private recheck(version: string, manual = false) {
    const existing = this.pending.get(version)
    if (existing) return existing
    const check = this.refresh(version, manual).finally(() => this.pending.delete(version))
    this.pending.set(version, check)
    return check
  }

  private graphQLCooldown(row: Binding) {
    const cooldown = this.graphQLLimits.get(row) ?? { until: row.graphQLRetryAt ?? 0 }
    this.graphQLLimits.set(row, cooldown)
    return cooldown
  }

  private async rememberCooldown(source: Binding) {
    const row = this.rows.find((r) => r.info.id === source.info.id)
    if (!row || row.info.state === 'removing') return
    const cooldown = this.graphQLCooldown(row)
    cooldown.until = Math.max(cooldown.until, this.graphQLCooldown(source).until)
    const { until } = cooldown
    if (row.info.sessionOnly || until <= Date.now() || until <= (row.graphQLRetryAt ?? 0)) return
    row.graphQLRetryAt = until
    try {
      await this.persist(this.rows)
    } catch {
      // Keep the in-memory delay and the funded response. Retry on the next save.
      row.graphQLRetryAt = undefined
    }
  }

  onLibraryDenied(listener: (version: string, scopes: OfflineScope[]) => void) {
    this.libraryListeners.add(listener)
    return () => this.libraryListeners.delete(listener)
  }

  // A direct read, resume or Records Sync can outlive the initiating window.
  // Invalidate once for the batch, before any renderer reloads its list.
  private denyLibrary(version: string, scopes: OfflineScope[]) {
    if (!scopes.length) return
    this.lockOffline(version, scopes)
    this.notifyLibraryDenied(version, scopes)
  }

  notifyLibraryDenied(version: string, scopes: OfflineScope[]) {
    for (const notify of this.libraryListeners) notify(version, scopes)
  }

  lockOffline(version: string, scope?: OfflineScope | OfflineScope[]) {
    const owner = this.rows.find((row) => row.info.version === version)
    // Invalidate in-flight private reads before notifying the renderer.
    if (owner) void denyOffline(this.profile, this.storage, owner.info, scope).catch(() => {})
  }

  rejectIdentity(version: string) {
    return this.exclusive(async () => {
      const row = this.rows.find((item) => item.info.version === version)
      if (row?.info.state === 'connected') await this.pause(row)
    })
  }

  // Opening the library must not contact GitHub or start a CLI process.
  // Persisted tokens can reopen an explicit copy in the same OS vault. CLI
  // and session-only copies also require the original in-memory lifetime.
  async localSession(version: string, lifetime: AbortSignal, isCurrent: () => boolean) {
    const row = await this.exclusive(async () =>
      this.rows.find((item) => item.info.version === version),
    )
    if (!row || row.info.state !== 'connected' || lifetime.aborted || !isCurrent()) return
    const account = row.info
    const client = this.clients.get(account.id)
    const credential = client && this.credentialIds.get(client)
    let verified = !!client && !client.isPaused()
    if (!client && row.ciphertext && account.method !== 'cli' && !account.sessionOnly) {
      try {
        await unlock(this.storage, row.ciphertext)
        verified = true
      } catch {
        // Keep locked copies manageable when the credential cannot be read.
      }
    }
    const current = () =>
      this.rows.includes(row) &&
      row.info === account &&
      !lifetime.aborted &&
      isCurrent() &&
      this.clients.get(account.id) === client &&
      (!client || this.credentialIds.get(client) === credential)
    if (!current()) return
    const deny = async (): Promise<never> => {
      throw new Error('Local GitHub library')
    }
    const local: import('./github-session').GitHubSession = {
      account,
      storage: this.storage,
      directory: this.profile,
      current,
      signal: lifetime,
      lifetime,
      read: deny,
      write: deny,
      graphql: deny,
      verifyLog: deny,
      stream: deny,
      offlineCredential: credential,
      offlineOnly: !client || account.status === 'offline',
      offlineVerified: () => current() && verified && !client?.isPaused(),
    }
    return local
  }

  async session(version: string, lifetime: AbortSignal, isCurrent: () => boolean) {
    const row = await this.exclusive(async () => this.rows.find((r) => r.info.version === version))
    if (!row || row.info.state !== 'connected' || lifetime.aborted || !isCurrent()) return
    const id = row.info.id
    if (!this.clients.has(id)) await this.recheck(version)
    const client = this.clients.get(id)
    const current = () => this.rows.includes(row) && this.clients.get(id) === client
    if (!client?.exchange || client.isPaused() || !current() || lifetime.aborted || !isCurrent())
      return
    const cooldown = this.graphQLCooldown(row)
    const credential = this.credentialIds.get(client)
    const session = githubSession({
      account: row.info,
      storage: this.storage,
      directory: this.profile,
      exchange: client.exchange,
      current: () =>
        current() &&
        !client.isPaused() &&
        isCurrent() &&
        this.credentialIds.get(client) === credential,
      lifetime,
      blocked: (resource) =>
        (resource === 'graphql' ? cooldown.until : (row.info.retryAt ?? 0)) > Date.now(),
      limit: async (resource, until) => {
        if (resource === 'core') {
          await this.exclusive(() => this.limitRest(row, until)).catch(() => {})
        } else {
          cooldown.until = Math.max(cooldown.until, until)
          await this.exclusive(() => this.rememberCooldown(row))
        }
      },
      retireRejected: async () => {
        if (!client.isPaused()) return
        await this.exclusive(async () => {
          if (current()) await this.pause(row)
        })
      },
    })
    session.offlineCredential = credential
    session.offlineVerified = () =>
      session.current() &&
      session.account === row.info &&
      this.credentialIds.get(client) === credential
    return session
  }

  async readWork(version: string, request: WorkRequest): Promise<WorkResult> {
    const stale = { kind: 'error', reason: 'account' } as const
    const row = await this.exclusive(async () => this.rows.find((r) => r.info.version === version))
    if (!row || row.info.state !== 'connected') return stale
    const id = row.info.id
    if (!this.clients.has(id)) await this.recheck(version)
    if (!this.rows.includes(row) || row.info.state !== 'connected') return stale
    const client = this.clients.get(id)
    if (!client)
      return {
        kind: 'error',
        reason: row.info.status === 'rate-limited' ? 'limited' : 'unavailable',
      }
    if (client.isPaused()) return stale
    const cooldown = this.graphQLCooldown(row)
    if (cooldown.until > Date.now()) return { kind: 'error', reason: 'limited' }
    const controller = this.activity.get(id) ?? new AbortController()
    this.activity.set(id, controller)
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(20_000)])
    const current = () => this.rows.includes(row) && this.clients.get(id) === client
    const result = await readGitHubWork(client.provider, id, request, {
      signal,
      onLimit: (until) => {
        cooldown.until = Math.max(cooldown.until, until)
      },
      onBudget: (budget) => this.budgets.set(client, { ...budget, observedAt: Date.now() }),
    }).catch(() => ({ kind: 'error', reason: 'unavailable' }) as const)
    return this.exclusive(async () => {
      if (current() && client.isPaused()) {
        await this.pause(row)
        return stale
      }
      if (current() && result.kind === 'error' && result.reason === 'inaccessible') {
        if (result.denied) this.denyLibrary(version, [result.denied])
        else if (request.kind === 'resume') this.denyLibrary(version, [{ id: request.id }])
      }
      await this.rememberCooldown(row)
      return current() ? result : stale
    })
  }

  // Main process only. A caller must authorize the repository before requesting a status.
  async readStatus(version: string, target: string): Promise<SyncResult | undefined> {
    return (await this.readBatch(version, [target], false))?.[0]
  }

  async destination(version: string, repo: string, signal?: AbortSignal) {
    const row = this.rows.find((item) => item.info.version === version)
    if (!row || row.info.state !== 'connected') return
    signal?.throwIfAborted()
    if (!this.clients.has(row.info.id)) {
      const outcome = await this.recheck(version)
      if (outcome.kind === 'deactivation-not-saved')
        throw new Error('Account paused only until restart.')
    }
    const client = this.clients.get(row.info.id)
    if (!client || client.isPaused() || !this.rows.includes(row)) return
    signal?.throwIfAborted()
    if ((row.info.retryAt ?? 0) > Date.now()) return
    let limit = 0
    const result = await repositoryVisibility(client.provider, repo, signal, (retryAt) => {
      limit = Math.max(limit, retryAt)
    }).catch(() => undefined)
    return this.exclusive(async () => {
      if (limit) await this.limitRest(row, limit)
      if (!this.rows.includes(row) || this.clients.get(row.info.id) !== client) return
      if (!client.isPaused()) return result
      const outcome = await this.pause(row)
      if (outcome.kind === 'deactivation-not-saved')
        throw new Error('Account paused only until restart.')
    })
  }

  backgroundAt(version: string, targets: number) {
    const row = this.rows.find((r) => r.info.version === version)
    const client = row && this.clients.get(row.info.id)
    const budget = client && this.budgets.get(client)
    if (!budget) return 0
    const window = Math.max(0, budget.resetAt - budget.observedAt)
    const cost = Math.max(1, Math.ceil(targets / 50)) * budget.cost
    // Leave ten points for explicit reads when scheduling the next round.
    const rounds = Math.floor((budget.remaining - manualReserve) / cost)
    return budget.observedAt + Math.ceil(window / Math.max(1, rounds))
  }

  async readBatch(
    version: string,
    targets: readonly string[],
    shared: boolean | 'automatic' = true,
    signal?: AbortSignal,
  ): Promise<SyncResult[] | undefined> {
    const find = () => this.exclusive(async () => this.rows.find((r) => r.info.version === version))
    let row = await find()
    if (!row || row.info.state !== 'connected') return
    if (signal?.aborted) return
    if (!this.clients.has(row.info.id)) {
      const outcome = await this.recheck(version)
      if (outcome.kind === 'deactivation-not-saved')
        throw new Error('Account paused only until restart.')
      row = await find()
      if (!row || row.info.state !== 'connected') return
    }
    const id = row.info.id
    const client = this.clients.get(id)
    if (!client || !this.rows.includes(row) || signal?.aborted) return
    const controller = this.activity.get(id) ?? new AbortController()
    this.activity.set(id, controller)
    let result: SyncResult[]
    try {
      const reader =
        (shared ? this.readers.get(client) : undefined) ??
        createGitHubSync({
          provider: client.provider,
          backoffOnLimit: true,
          graphQLCooldown: this.graphQLCooldown(row),
          onBudget: (budget) => this.budgets.set(client, { ...budget, observedAt: Date.now() }),
        })
      if (shared) this.readers.set(client, reader)
      result = await reader.fetch(targets, {
        canDispatch:
          shared === 'automatic'
            ? () => {
                const budget = this.budgets.get(client)
                return (
                  !budget ||
                  budget.resetAt <= Date.now() ||
                  budget.remaining - budget.cost >= manualReserve
                )
              }
            : undefined,
        signal: signal ? AbortSignal.any([controller.signal, signal]) : controller.signal,
      })
    } catch (error) {
      if (controller.signal.aborted || signal?.aborted) return
      throw error
    }
    return this.exclusive(async () => {
      if (!row) return
      if (!this.rows.includes(row) || this.clients.get(id) !== client) {
        await this.rememberCooldown(row)
        return
      }
      if (result.some((item) => !item.ok) && client.isPaused()) {
        const outcome = await this.pause(row)
        if (outcome.kind === 'deactivation-not-saved')
          throw new Error('Account paused only until restart.')
      } else {
        const denied: OfflineScope[] = []
        for (const item of result) {
          if (item.ok || !item.ref || !['forbidden', 'not_found'].includes(item.error.code))
            continue
          const { repo, number } = item.ref
          const name = repo.owner + '/' + repo.name
          denied.push(
            item.error.scope === 'repository'
              ? { repo: name }
              : { repo: name, number: Number(number) },
          )
        }
        this.denyLibrary(row.info.version, denied)
        await this.rememberCooldown(row)
      }
      return result
    })
  }

  private async pause(
    row: Binding,
    status: 'rejected' | 'cli-missing' = 'rejected',
    retryAt = row.info.retryAt,
  ): Promise<AccountResult> {
    this.retire(row.info.id)
    const paused = {
      ...row,
      info: {
        ...row.info,
        state: 'paused' as const,
        status,
        retryAt: Math.max(row.info.retryAt ?? 0, retryAt ?? 0) || undefined,
        version: randomUUID(),
      },
    }
    // Fail closed in this session even when the disk cannot persist the pause.
    this.rows = this.rows.map((r) => (r === row ? paused : r))
    this.onPaused?.(row.info.version)
    try {
      return await this.save(paused)
    } catch {
      this.unsavedDeactivations.add(paused.info.version)
      return { kind: 'deactivation-not-saved' }
    }
  }

  private async refresh(version: string, manual: boolean): Promise<AccountResult> {
    const row = await this.exclusive(async () => this.rows.find((r) => r.info.version === version))
    if (!row || (row.info.state !== 'connected' && row.info.state !== 'locked'))
      return { kind: 'stale' }
    if (row.info.retryAt && row.info.retryAt > Date.now()) return { kind: 'unavailable' }
    const controller = this.activity.get(row.info.id) ?? new AbortController()
    this.activity.set(row.info.id, controller)
    const current = this.clients.get(row.info.id)
    let verified: Verified | undefined
    let ciphertext = row.ciphertext
    try {
      if (current) {
        await current.recheck(controller.signal)
        verified = current
      } else if (row.ciphertext) {
        let unlocked
        try {
          unlocked = await unlock(this.storage, row.ciphertext)
        } catch {
          return this.exclusive(async () => {
            if (!this.rows.includes(row)) return { kind: 'stale' }
            if (row.info.state !== 'locked')
              await this.save({
                ...row,
                info: {
                  ...row.info,
                  state: 'locked',
                  status: 'locked',
                  retryAt: undefined,
                  version: randomUUID(),
                },
              })
            return { kind: 'storage-unavailable' }
          })
        }
        if (!this.rows.includes(row)) return { kind: 'stale' }
        if ((row.info.retryAt ?? 0) > Date.now()) return { kind: 'unavailable' }
        verified = await verifyTokenAccount(unlocked.token)
        ciphertext = unlocked.ciphertext
      } else if (row.info.method === 'cli' && row.scopes) {
        verified = await this.verify(row.info.login, true, controller.signal, () => row.info)
      }
    } catch (error) {
      const failure = verificationFailure(error)
      return this.exclusive(async () => {
        if (!this.rows.includes(row)) {
          if ('retryAt' in failure && failure.retryAt) await this.limitRest(row, failure.retryAt)
          return { kind: 'stale' }
        }
        if (failure.status === 'rejected' || failure.status === 'cli-missing')
          return this.pause(row, failure.status, 'retryAt' in failure ? failure.retryAt : undefined)
        // No change of credential. Keep any authorized reads and the last verified identity.
        row.info = withRestLimit(
          { ...row.info, state: 'connected', retryAt: undefined, ...failure },
          row.info.retryAt,
        )
        this.plan = nextVerification(row.info, manual, this.plan)
        if (failure.status === 'rate-limited' && !row.info.sessionOnly)
          await this.persist(this.rows)
        return { kind: 'unavailable' }
      })
    }
    return this.exclusive(async () => {
      if (!this.rows.includes(row)) {
        if (verified?.id === row.info.id && verified.restRetryAt)
          await this.limitRest(row, verified.restRetryAt)
        return { kind: 'stale' }
      }
      if (verified && verified.id === row.info.id && verified.scopes === row.scopes) {
        const info = withRestLimit(
          {
            ...row.info,
            state: 'connected',
            status: 'connected',
            verifiedAt: Date.now(),
            login: verified.login,
            name: verified.name,
            avatarUrl: verified.avatarUrl,
            retryAt: verified.restRetryAt,
          },
          row.info.retryAt,
        )
        if (!info.sessionOnly) await this.persist([{ ...row, ciphertext, info }])
        row.ciphertext = ciphertext
        row.info = info
        this.plan = nextVerification(info, manual, this.plan)
        this.install(row, verified)
        return this.list()
      }
      return this.pause(
        row,
        'rejected',
        verified?.id === row.info.id ? verified.restRetryAt : undefined,
      )
    })
  }
}
