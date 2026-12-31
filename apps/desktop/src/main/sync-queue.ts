import { correction } from './archive-corrections'
import { validProjectPath } from '@kiroku/records'
import { validEntry, type SnapshotEntry } from '@kiroku/records/sync'
import { SQLiteSyncStorage } from '@kiroku/records/sync/sqlite'
import * as z from 'zod/mini'
import { join } from 'node:path'
import { syncGrants, type SyncState } from '../shared/sync'

const count = z.int().check(z.minimum(0))
const path = z.string().check(z.refine(validProjectPath))
const summary = z.object({
  at: count,
  checked: count,
  changed: count,
  commit: z.optional(z.string()),
  archiveCommit: z.optional(z.string()),
})
const problems = z.optional(
  z.array(
    z.object({
      reason: z.string(),
      url: z.optional(z.string()),
      projectId: z.optional(z.string()),
    }),
  ),
)
// Previews and display-only fields are rebuilt by the active session.
const state: z.ZodMiniType<SyncState> = z.object({
  folder: z.string(),
  stage: z.enum(['idle', 'checking', 'saving', 'preview', 'blocked', 'failed', 'waiting']),
  grants: syncGrants,
  pending: count,
  checked: z.optional(count),
  retryAt: z.optional(count),
  latestManual: z.optional(summary),
  latestChange: z.optional(summary),
  destination: z.optional(z.enum(['public', 'private', 'no-remote', 'unknown'])),
  problems,
  exposure: z.optional(
    z.nullable(z.object({ files: count, history: count, paths: z.array(z.string()) })),
  ),
  archiveResult: z.optional(z.enum(['noArchive', 'needMerge'])),
  archiveNotes: z.optional(
    z.array(
      z.object({
        path: z.string(),
        reason: z.enum(['revision', 'cases', 'snapshot']),
        cases: z.optional(z.array(z.string())),
      }),
    ),
  ),
})

// Snapshot validation needs the URL key, including for each project's retained entry.
const entry = z.custom<SnapshotEntry>()
const observations = z
  .record(
    z.string(),
    z.object({
      entry,
      visibility: z.enum(['public', 'private', 'internal']),
      retained: z.optional(z.array(z.tuple([z.string(), entry]))),
    }),
  )
  .check(
    z.refine((values) =>
      Object.entries(values).every(
        ([url, value]) =>
          validEntry(url, value.entry) &&
          (!value.retained || value.retained.every(([, item]) => validEntry(url, item))),
      ),
    ),
  )
const archivePlan = z.object({
  id: z.string(),
  commit: z.string(),
  branch: z.string(),
  plan: z.object({
    sourceId: z.string(),
    revision: z.string(),
    moves: z.array(
      z.object({
        from: path,
        to: path,
        uuid: z.string(),
        kind: z.enum(['finding', 'improvement', 'exploration']),
        outcome: z.literal('resolved'),
        reason: z.string(),
        on: z.string(),
      }),
    ),
    changes: z.array(z.object({ path, before: z.nullable(z.string()), after: z.string() })),
  }),
})
const unsaved = z.optional(z.object({ baseline: z.string(), results: observations }))
const session = z.object({
  connection: z.string(),
  path: z.string(),
  identity: z.string(),
  account: z.string(),
  sourceId: z.string(),
  generation: z.string(),
  destinationKey: z.optional(z.string()),
  proof: z.optional(z.string()),
  wasPrivate: z.optional(z.boolean()),
  accountRetryAt: z.optional(count),
  attempts: count,
  manual: z.boolean(),
  confirmed: z.boolean(),
  next: z.optional(count),
  state,
  observations,
  corrections: z.optional(z.array(correction)),
  unsaved,
  manualRetry: problems,
  pollUnsaved: unsaved,
  archiveDue: z.optional(
    z.object({ branch: z.string(), revision: z.string(), targets: z.array(z.string()) }),
  ),
  archivePlan: z.optional(archivePlan),
  pending: z.optional(
    z.object({
      id: z.optional(z.string()),
      corrections: z.optional(z.array(correction)),
      publicResults: z.optional(
        observations.check(
          z.refine((values) =>
            Object.values(values).every(
              (value) => value.visibility === 'public' && value.entry.state === 'merged',
            ),
          ),
        ),
      ),
      head: z.string(),
      branch: z.string(),
      commit: z.optional(z.string()),
      changes: z.readonly(
        z.array(
          z.object({
            path,
            projectId: z.string(),
            before: z.nullable(z.string()),
            after: z.nullable(z.string()),
            targets: z.array(z.string()),
          }),
        ),
      ),
    }),
  ),
})
export type SavedSession = z.infer<typeof session>

export class SyncQueue extends SQLiteSyncStorage<SavedSession> {
  constructor(profile: string) {
    super(join(profile, 'sync.sqlite'), (data) => session.parse(data))
  }
  override put(saved: SavedSession) {
    super.put({ ...saved, state: { ...saved.state, preview: undefined } })
  }
}
