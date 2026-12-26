import { SQLiteSyncStorage } from '@kiroku/records/sync/sqlite'
import * as z from 'zod/mini'
import { join } from 'node:path'
import { syncGrants, type SyncState } from '../shared/sync'
import type { SnapshotChange, SnapshotEntry } from '@kiroku/records/sync'

export interface SavedSession {
  connection: string
  identity: string
  account: string
  path: string
  sourceId: string
  destinationKey?: string
  proof?: string
  wasPrivate?: boolean
  state: SyncState
  confirmed: boolean
  generation: string
  observations: Record<
    string,
    {
      entry: SnapshotEntry
      visibility: 'private' | 'internal' | 'public'
      retained?: [string, SnapshotEntry][]
    }
  >
  unsaved?: { baseline: string; results: SavedSession['observations'] }
  archivePlan?: {
    id: string
    plan: import('@kiroku/records/archive').ArchivePlan
    commit: string
    branch: string
  }
  archiveDue?: { branch: string; revision: string; targets: string[] }
  pending?: {
    id?: string
    publicResults?: SavedSession['observations']
    head: string
    branch: string
    commit?: string
    changes: readonly SnapshotChange[]
  }
  next?: number
  attempts: number
  manual: boolean
}

const count = z.int().check(z.minimum(0))
const entry = z.object({ state: z.string(), observedAt: z.string() })
const observations = z.record(
  z.string(),
  z.object({
    entry,
    visibility: z.enum(['public', 'private', 'internal']),
    retained: z.optional(z.array(z.tuple([z.string(), entry]))),
  }),
)
const session = z.object({
  connection: z.string(),
  path: z.string(),
  identity: z.string(),
  account: z.string(),
  sourceId: z.string(),
  generation: z.string(),
  attempts: count,
  manual: z.boolean(),
  confirmed: z.boolean(),
  next: z.optional(count),
  state: z.object({
    stage: z.enum(['idle', 'checking', 'saving', 'preview', 'blocked', 'failed', 'waiting']),
    grants: syncGrants,
    pending: count,
    retryAt: z.optional(count),
  }),
  observations,
  unsaved: z.optional(z.object({ baseline: z.string(), results: observations })),
  pending: z.optional(
    z.object({
      publicResults: z.optional(observations),
      head: z.string(),
      branch: z.string(),
      commit: z.optional(z.string()),
      changes: z.array(
        z.object({
          path: z.string(),
          projectId: z.string(),
          before: z.nullable(z.string()),
          after: z.nullable(z.string()),
          targets: z.array(z.string()),
        }),
      ),
    }),
  ),
})
export class SyncQueue extends SQLiteSyncStorage<SavedSession> {
  constructor(profile: string) {
    super(join(profile, 'sync.sqlite'), (data) => {
      session.parse(data)
      const saved = data as SavedSession
      saved.state.preview = undefined
      return saved
    })
  }
  override put(saved: SavedSession) {
    super.put({ ...saved, state: { ...saved.state, preview: undefined } })
  }
}
