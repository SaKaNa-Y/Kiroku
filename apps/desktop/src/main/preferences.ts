import type {
  PreferenceRequest,
  PreferenceState,
  Preferences as Values,
} from '../shared/preferences'
import { lstat, mkdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import writeFileAtomic from 'write-file-atomic'
import * as z from 'zod/mini'
import { defaults } from '../shared/preferences'

const language = z.enum(['system', 'en', 'zh-Hans'])
const appearance = z.enum(['system', 'light', 'dark'])
const file = z.strictObject({ version: z.literal(1), language, appearance })
export const preferenceRequest: z.ZodMiniType<PreferenceRequest> = z.union([
  z.strictObject({ kind: z.literal('read') }),
  z.strictObject({ kind: z.literal('reset') }),
  z.strictObject({ kind: z.literal('retryRepair') }),
  z.strictObject({ kind: z.literal('set'), language }),
  z.strictObject({ kind: z.literal('set'), appearance }),
])

type Loaded =
  | { values: Values; problem?: never }
  | { values?: never; problem: 'damaged'; bytes: Buffer }
  | { values?: never; problem: 'newer' | 'denied' }

function parse(bytes: Buffer): Loaded {
  try {
    const raw: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes))
    if (
      raw &&
      typeof raw === 'object' &&
      'version' in raw &&
      typeof raw.version === 'number' &&
      raw.version > 1
    )
      return { problem: 'newer' }
    const { language, appearance } = file.parse(raw)
    return { values: { language, appearance } }
  } catch {
    return { problem: 'damaged', bytes }
  }
}

export class Preferences {
  private readonly directory: string
  private readonly path: string
  private tail = Promise.resolve()
  private damaged?: Buffer
  private state: PreferenceState = { revision: 0, values: defaults }
  private listeners = new Set<(state: PreferenceState, request: PreferenceRequest) => void>()

  constructor(profile: string) {
    this.directory = join(profile, 'workspace')
    this.path = join(this.directory, 'preferences.json')
  }

  private async load(): Promise<Loaded> {
    try {
      await mkdir(this.directory, { recursive: true, mode: 0o700 })
      if (!(await lstat(this.directory)).isDirectory()) return { problem: 'denied' }
      const stat = await lstat(this.path).catch((error: NodeJS.ErrnoException) => {
        if (error.code !== 'ENOENT') throw error
      })
      if (!stat) return { values: defaults }
      if (!stat.isFile()) return { problem: 'denied' }
      return parse(await readFile(this.path))
    } catch {
      return { problem: 'denied' }
    }
  }

  private async apply(request: PreferenceRequest): Promise<Omit<PreferenceState, 'revision'>> {
    const current = await this.load()
    // Only repair the damaged bytes seen before confirmation. Preserve replacements.
    const sameDamage = current.problem === 'damaged' && this.damaged?.equals(current.bytes)
    const wasDamaged = !!this.damaged
    this.damaged = current.problem === 'damaged' ? current.bytes : undefined
    const retry = this.state.retry
    const pendingRepair = retry?.kind === 'retryRepair' && sameDamage
    if (request.kind === 'read' && pendingRepair)
      return { values: defaults, problem: 'repair', retry }
    const repair =
      (request.kind === 'reset' && sameDamage) || (request.kind === 'retryRepair' && pendingRepair)
    if (current.problem && !repair) return { values: defaults, problem: current.problem }
    const values = current.values ?? defaults
    if (request.kind === 'read') {
      // A lost IPC reply can trigger a read immediately after a failed write.
      if (retry && retry.kind !== 'retryRepair') {
        const applied =
          retry.kind === 'reset'
            ? values.appearance === defaults.appearance && values.language === defaults.language
            : 'appearance' in retry
              ? values.appearance === retry.appearance
              : values.language === retry.language
        if (!applied) return { values, problem: 'write', retry }
      }
      return { values }
    }
    if (!repair && (request.kind === 'retryRepair' || (wasDamaged && request.kind === 'reset')))
      return { values }
    const next =
      request.kind !== 'set'
        ? defaults
        : 'language' in request
          ? { ...values, language: request.language }
          : { ...values, appearance: request.appearance }
    if (!repair && values.language === next.language && values.appearance === next.appearance)
      return { values }
    try {
      const text = JSON.stringify(file.parse({ version: 1, ...next }))
      await writeFileAtomic(this.path, text, { mode: 0o600, fsync: true })
      this.damaged = undefined
      return { values: next }
    } catch {
      return repair
        ? { values, problem: 'repair', retry: { kind: 'retryRepair' } }
        : { values, problem: 'write', retry: request }
    }
  }

  // The queue includes the read and merge, not only the atomic replacement.
  run(request: PreferenceRequest) {
    const result = this.tail.then(async () => {
      const next = await this.apply(request)
      this.state = { ...next, revision: this.state.revision + 1 }
      for (const notify of this.listeners) notify(this.state, request)
      return this.state
    })
    this.tail = result.then(
      () => {},
      () => {},
    )
    return result
  }

  subscribe(listener: (state: PreferenceState, request: PreferenceRequest) => void) {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  drain() {
    return this.tail
  }
}
