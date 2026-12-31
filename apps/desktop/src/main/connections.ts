import type { ConnectionList } from '../shared/bridge'
import type { SourceRoot } from './source'
import { createHash, randomUUID } from 'node:crypto'
import { lstat, mkdir, readFile, realpath } from 'node:fs/promises'
import { basename, isAbsolute, join, relative, resolve, sep } from 'node:path'
import writeFileAtomic from 'write-file-atomic'
import * as z from 'zod/mini'

// Separate working copies can share a manifest ID. A reconnect to the
// same verified folder keeps its local notices even with a new binding.
export function inboxScope(identity: string, sourceId: string) {
  return createHash('sha256')
    .update(JSON.stringify([identity, sourceId]))
    .digest('hex')
}

const binding = z.strictObject({
  id: z.uuidv4(),
  path: z.string(),
  sourceId: z.string(),
  identity: z.string(),
  cacheKey: z.uuidv4(),
})
const example = z.strictObject({
  path: z.string(),
  identity: z.string(),
  sourceId: z.uuidv4(),
  seed: z.string().check(z.regex(/^[a-f0-9]{64}$/)),
})
export type ExampleCopy = z.infer<typeof example>
const file = z.strictObject({
  examples: z.optional(z.array(example)),
  version: z.literal(1),
  bindings: z.array(binding),
  last: z.optional(z.uuidv4()),
  retired: z.array(z.uuidv4()),
})
type State = z.infer<typeof file>
type Binding = z.infer<typeof binding>

function validate(value: unknown): State {
  const state = file.parse(value)
  const keys = state.bindings.map((row) => row.cacheKey).concat(state.retired)
  const unique = (values: string[]) => new Set(values).size === values.length
  if (
    !unique(keys) ||
    state.examples?.some(
      (row) =>
        !isAbsolute(row.path) || resolve(row.path) !== row.path || !/^\d+:\d+$/.test(row.identity),
    ) ||
    !unique(state.bindings.map((row) => row.id)) ||
    !unique(state.bindings.map((row) => row.path)) ||
    (state.last && !state.bindings.some((row) => row.id === state.last)) ||
    state.bindings.some(
      (row) =>
        !isAbsolute(row.path) ||
        resolve(row.path) !== row.path ||
        !row.sourceId.trim() ||
        !/^\d+:\d+$/.test(row.identity),
    )
  )
    throw new Error('Invalid workspace')
  return state
}

function contains(root: string, path: string) {
  const suffix = relative(root, path)
  return suffix !== '..' && !suffix.startsWith('..' + sep) && !isAbsolute(suffix)
}

export class Connections {
  private readonly directory: string
  private readonly path: string
  private tail = Promise.resolve()
  private committed?: State
  private contents?: string

  constructor(private readonly profile: string) {
    this.directory = join(profile, 'workspace')
    this.path = join(this.directory, 'connections.json')
  }

  private async read() {
    if (!(await lstat(this.directory)).isDirectory()) throw new Error('Unsafe workspace directory')
    const stat = await lstat(this.path).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== 'ENOENT') throw error
    })
    if (!stat) return
    if (!stat.isFile()) throw new Error('Unsafe workspace file')
    const bytes = await readFile(this.path)
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes)
  }

  private async load() {
    if (this.committed) return this.committed
    await mkdir(this.directory, { recursive: true, mode: 0o700 })
    this.contents = await this.read()
    this.committed = validate(
      this.contents === undefined
        ? { version: 1, bindings: [], retired: [] }
        : JSON.parse(this.contents),
    )
    return this.committed
  }

  // Serialize decisions as well as writes. A failed write leaves the prior snapshot intact.
  private queue<T>(action: (state: State) => T | Promise<T>) {
    const result = this.tail.then(async () => {
      const current = await this.load()
      const next = structuredClone(current)
      const value = await action(next)
      if (JSON.stringify(next) !== JSON.stringify(current)) {
        validate(next)
        // Preserve a damaged or replaced file even if it changed after launch.
        if ((await this.read()) !== this.contents) throw new Error('Workspace changed')
        const text = JSON.stringify(next)
        await writeFileAtomic(this.path, text, { mode: 0o600, fsync: true })
        this.contents = text
        this.committed = next
      }
      return value
    })
    this.tail = result.then(
      () => {},
      () => {},
    )
    return result
  }

  drain() {
    return this.tail
  }

  examples(disconnectedOnly = false) {
    return this.queue(async (state) => {
      if ((await this.read()) !== this.contents) throw new Error('Workspace changed')
      return (state.examples ?? []).filter(
        (copy) =>
          !disconnectedOnly ||
          !state.bindings.some(
            (row) => row.identity === copy.identity && row.sourceId === copy.sourceId,
          ),
      )
    })
  }

  recordExample(copy: ExampleCopy) {
    return this.queue((state) => {
      state.examples = [copy, ...(state.examples ?? []).filter((row) => row.path !== copy.path)]
    })
  }

  async mayCreate(path: string) {
    const profile = await realpath(this.profile)
    return this.queue(async (state) => {
      if ((await this.read()) !== this.contents) throw new Error('Workspace changed')
      const protectedPaths = [
        profile,
        ...state.bindings.map((row) => row.path),
        ...(state.examples?.filter((row) => row.path !== path).map((row) => row.path) ?? []),
      ]
      return !protectedPaths.some((root) => contains(root, path) || contains(path, root))
    })
  }

  list(): Promise<ConnectionList> {
    return this.queue((state) => ({
      firstUse: this.contents === undefined,
      items: state.bindings.map(({ id, path, identity, sourceId }) => ({
        id,
        path,
        inboxScope: inboxScope(identity, sourceId),
        label: state.examples?.some((row) => row.identity === identity && row.sourceId === sourceId)
          ? 'Calendar Example'
          : basename(path),
      })),
      last: state.last,
      cleanupPending: state.retired.length > 0,
    }))
  }

  find(id: string) {
    return this.queue((state) => state.bindings.find((row) => row.id === id))
  }

  async allows(root: SourceRoot) {
    const profile = await realpath(this.profile)
    return !contains(root.path, profile) && !contains(profile, root.path)
  }

  remember(root: SourceRoot, sourceId: string, move?: Binding) {
    return this.queue((state) => {
      const match = state.bindings.find((row) => row.path === root.path)
      if (
        match &&
        (move
          ? match.id !== move.id
          : match.identity !== root.identity || match.sourceId !== sourceId)
      )
        return
      const old = move ? state.bindings.find((row) => row.id === move.id) : match
      if (move && (!old || old.path !== move.path || old.sourceId !== sourceId)) return
      if (old && (old.path !== root.path || old.identity !== root.identity)) {
        state.retired.push(old.cacheKey)
        Object.assign(old, root, { cacheKey: randomUUID() })
      }
      // A disconnected copy can return through Open Existing without an old binding.
      const origin = state.examples?.find(
        (row) => row.identity === root.identity && row.sourceId === sourceId,
      )
      if (origin) origin.path = root.path
      const row = old ?? { ...root, id: randomUUID(), cacheKey: randomUUID(), sourceId }
      if (!old) state.bindings.push(row)
      state.last = row.id
      return row.id
    })
  }

  disconnect(id: string) {
    return this.queue((state) => {
      const row = state.bindings.find((item) => item.id === id)
      if (!row) return false
      state.bindings = state.bindings.filter((item) => item !== row)
      state.retired.push(row.cacheKey)
      if (state.last === id) delete state.last
      return true
    })
  }

  cacheKey(path: string, identity: string, sourceId: string): Promise<string | undefined> {
    return this.queue(
      (state) =>
        state.bindings.find(
          (row) => row.path === path && row.identity === identity && row.sourceId === sourceId,
        )?.cacheKey,
    )
  }

  rotateCacheKey(key: string): Promise<string | undefined> {
    return this.queue((state) => {
      const row = state.bindings.find((item) => item.cacheKey === key)
      if (!row) return
      state.retired.push(key)
      row.cacheKey = randomUUID()
      return row.cacheKey
    })
  }

  async cleanup(remove: (key: string) => Promise<void>) {
    await this.queue(async (state) => {
      const pending: string[] = []
      for (const key of state.retired) {
        try {
          await remove(key)
        } catch {
          pending.push(key)
        }
      }
      state.retired = pending
    })
  }
}
