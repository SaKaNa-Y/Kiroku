import { randomUUID } from 'node:crypto'
import { lstat, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import {
  createGitHubSync,
  type SyncResult,
  verifyCliAccount,
  isCredentialRejected,
} from '@kiroku/github-sync'
import writeFileAtomic from 'write-file-atomic'
import * as z from 'zod/mini'
import { account, type Account, type AccountRequest, type AccountResult } from '../shared/accounts'
import { listCliAccounts } from './github-cli'

const binding = z.strictObject({ info: account, scopes: z.optional(z.string()) })
type Binding = z.infer<typeof binding>
type Verified = Awaited<ReturnType<typeof verifyCliAccount>>

function describe(identity: Verified): Binding {
  const { id, login, scopes } = identity
  const notifications =
    scopes === undefined
      ? 'unknown'
      : scopes.split(',').some((s) => s === 'repo' || s === 'notifications')
        ? 'eligible'
        : 'unavailable'
  return binding.parse({
    info: {
      host: 'github.com',
      id,
      login,
      version: randomUUID(),
      method: 'cli',
      state: 'connected',
      notifications,
    },
    scopes,
  })
}

export class Accounts {
  private readonly path: string
  private rows: Binding[] = []
  private loaded = false
  private tail = Promise.resolve()
  private readonly clients = new Map<number, Verified>()
  private selection?: {
    candidate?: Binding
    client?: Verified
    previous?: Account
    expires: number
  }

  constructor(
    profile: string,
    private readonly verify = verifyCliAccount,
  ) {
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
            new Set(rows.map((r) => r.info.id)).size !== rows.length ||
            new Set(rows.map((r) => r.info.version)).size !== rows.length
          )
            throw new Error('Duplicate account')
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

  private list(): AccountResult {
    return { kind: 'accounts', accounts: this.rows.map((r) => r.info) }
  }

  private async save(next: Binding, client?: Verified): Promise<AccountResult> {
    const id = next.info.id
    const rows = this.rows.filter((r) => r.info.id !== id).concat(next)
    await writeFileAtomic(this.path, JSON.stringify(rows), { mode: 0o600 })
    this.rows = rows
    if (client) this.clients.set(id, client)
    else this.clients.delete(id)
    return this.list()
  }

  async run(input: AccountRequest): Promise<AccountResult> {
    try {
      switch (input.action) {
        case 'list-cli':
          return listCliAccounts()
        case 'list':
          return await this.exclusive(async () => this.list())
        case 'cancel':
          this.selection = undefined
          return { kind: 'cancelled' }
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
            const current = this.rows.find((r) => r.info.id === next.info.id)
            if (current?.info.version !== pending.previous?.version) return { kind: 'stale' }
            return this.save(next, pending.client)
          })
        case 'recheck':
          return await this.recheck(input.version)
      }
    } catch {
      return { kind: 'save-failed' }
    }
  }

  private async preview(
    input: Extract<AccountRequest, { action: 'verify-cli' }>,
  ): Promise<AccountResult> {
    const selection = { expires: Date.now() + 120_000 }
    this.selection = selection
    const rows = await this.exclusive(async () => this.rows)
    if (this.selection !== selection) return { kind: 'stale' }
    try {
      const identity = await this.verify(input.login)
      if (this.selection !== selection || Date.now() >= selection.expires) return { kind: 'stale' }
      const next = describe(identity)
      const previous = rows.find((r) => r.info.id === identity.id)?.info
      if (input.replacing && previous?.version !== input.replacing) return { kind: 'wrong-account' }
      this.selection = { ...selection, candidate: next, client: identity, previous }
      return {
        kind: 'preview',
        previous,
        next: next.info,
        review: 'unknown',
        repositories: 'unknown',
      }
    } catch (error) {
      if (this.selection !== selection) return { kind: 'stale' }
      return { kind: isCredentialRejected(error) ? 'rejected' : 'unavailable' }
    }
  }

  private readonly pending = new Map<string, Promise<AccountResult>>()

  private recheck(version: string) {
    const existing = this.pending.get(version)
    if (existing) return existing
    const check = this.refresh(version).finally(() => this.pending.delete(version))
    this.pending.set(version, check)
    return check
  }

  // Main process only. A caller must authorize the repository before requesting a status.
  async readStatus(version: string, target: string): Promise<SyncResult | undefined> {
    const row = await this.exclusive(async () => this.rows.find((r) => r.info.version === version))
    if (!row || row.info.state !== 'connected') return
    if (!this.clients.has(row.info.id)) await this.recheck(version)
    const client = this.clients.get(row.info.id)
    if (!client || !this.rows.includes(row)) return
    const result = await createGitHubSync({ provider: client.provider }).fetch(target)
    return this.exclusive(async () => {
      if (!this.rows.includes(row) || this.clients.get(row.info.id) !== client) return
      if (!result.ok && result.error.code === 'unauthorized' && client.isPaused())
        await this.pause(row)
      return result
    })
  }

  private async pause(row: Binding) {
    this.clients.delete(row.info.id)
    const paused = {
      ...row,
      info: { ...row.info, state: 'paused' as const, version: randomUUID() },
    }
    // Fail closed in this session even when the disk cannot persist the pause.
    this.rows = this.rows.map((r) => (r === row ? paused : r))
    return this.save(paused)
  }

  private async refresh(version: string): Promise<AccountResult> {
    const row = await this.exclusive(async () => this.rows.find((r) => r.info.version === version))
    if (!row || row.info.state !== 'connected') return { kind: 'stale' }
    const current = this.clients.get(row.info.id)
    let verified: Verified | undefined
    try {
      if (current) {
        await current.recheck()
        verified = current
      } else if (row.scopes) {
        verified = await this.verify(row.info.login)
      }
    } catch (error) {
      if (!isCredentialRejected(error)) return { kind: 'unavailable' }
    }
    return this.exclusive(async () => {
      if (!this.rows.includes(row)) return { kind: 'stale' }
      if (verified && verified.id === row.info.id && verified.scopes === row.scopes) {
        this.clients.set(row.info.id, verified)
        return this.list()
      }
      return this.pause(row)
    })
  }
}
