import type { ExampleAction, ExamplePrompt, ExampleResult, ImportProgress } from '../shared/bridge'
import type { Connections, ExampleCopy } from './connections'
import type { Workspace } from './workspace'
import type { SourceRoot } from './source'
import { createHash, randomUUID } from 'node:crypto'
import { lstat } from 'node:fs/promises'
import { join } from 'node:path'
import { authorizeRoot, createChild, createText, verifyRoot } from './source'
import { seed } from './calendar-seed'

type Destination = { parent: SourceRoot; name: string }
const seedVersion = createHash('sha256').update(JSON.stringify(seed)).digest('hex')
const invalid = { status: 'error', error: { code: 'INVALID_REQUEST' } } as const
const denied = { status: 'error', error: { code: 'ACCESS_DENIED' } } as const

async function vacant(path: string) {
  try {
    await lstat(path)
    return false
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return true
    throw error
  }
}

// All names and bytes come from bundled assets. Never merge into an existing tree.
// Publish the declaration last so a partial copy cannot be mistaken for a collection.
async function install(folder: SourceRoot, signal: AbortSignal) {
  const sourceId = randomUUID()
  const folders = new Map<string, SourceRoot>()
  for (const [path, text] of Object.entries(seed)) {
    signal.throwIfAborted()
    const parts = path.split('/')
    const name = parts.pop()!
    let parent = folder
    for (const part of parts) {
      signal.throwIfAborted()
      const key = join(parent.path, part)
      parent = folders.get(key) ?? (await createChild(parent, part))
      folders.set(key, parent)
    }
    signal.throwIfAborted()
    await createText(parent, name, text)
  }
  signal.throwIfAborted()
  await createText(
    folder,
    'records.json',
    JSON.stringify(
      {
        type: 'records',
        schemaVersion: 1,
        id: sourceId,
        projects: [{ id: 'example-calendar', path: 'calendar' }],
      },
      null,
      2,
    ) + '\n',
  )
  await verifyRoot(folder)
  return { ...folder, sourceId, seed: seedVersion }
}

function counts(files: Map<string, { path: string; digest: string }>) {
  const records = Object.keys(seed).filter((path) => path.endsWith('/record.md'))
  const byPath = new Map(Array.from(files.values(), (file) => [file.path, file.digest]))
  if (!records.every((path) => byPath.has(path))) return {}
  return {
    added: files.size - records.length,
    edited: records.filter(
      (path) => createHash('sha256').update(seed[path]).digest('hex') !== byPath.get(path),
    ).length,
  }
}

// Per document, not a general filesystem API. The renderer can only act on the
// offer it was just shown. A native picker selects the parent of a new folder.
export class Calendar {
  private offer?: ExamplePrompt
  private destination?: Destination
  private existing?: ExampleCopy
  private inspecting = false
  private active?: {
    id: string
    controller: AbortController
    notify: (progress: ImportProgress) => void
  }
  private get signal() {
    return this.active!.controller.signal
  }

  cancel(id: string) {
    if (!this.inspecting || this.active?.id !== id || this.signal.aborted) return false
    this.active.controller.abort()
    return true
  }

  reset() {
    this.active?.controller.abort()
    this.offer = undefined
    this.existing = undefined
    this.destination = undefined
  }

  constructor(
    private readonly workspace: Workspace,
    private readonly connections: Connections,
    private readonly home: string,
    private readonly choose: () => Promise<string | undefined>,
    private readonly reveal: (path: string) => void,
  ) {}

  private prompt(data: ExamplePrompt) {
    this.signal.throwIfAborted()
    this.offer = data
    return { status: 'prompt', data } as const
  }

  private async suggest(kind: 'occupied' | 'denied' | 'taken', path: string, parent?: SourceRoot) {
    this.destination = undefined
    if (parent) {
      try {
        await verifyRoot(parent)
        if (
          !(await this.connections.mayCreate(join(parent.path, 'examples'))) &&
          (await vacant(join(parent.path, 'examples')))
        )
          return this.prompt({ kind: 'denied', path, fresh: !!this.existing })
        for (let n = 1; n <= 100; n++) {
          const name = n === 1 ? 'examples' : 'examples-' + n
          const destination = join(parent.path, name)
          if (
            destination !== path &&
            (await vacant(destination)) &&
            (await this.connections.mayCreate(destination))
          ) {
            this.destination = { parent, name }
            return this.prompt({ kind, path, destination, fresh: !!this.existing })
          }
        }
      } catch {
        // A location can disappear while the native picker is open.
      }
    }
    return this.prompt({ kind, path, fresh: !!this.existing })
  }

  private async inspect(copy: ExampleCopy) {
    const { id, notify } = this.active!
    this.signal.throwIfAborted()
    this.inspecting = true
    notify({ importId: id, stage: 'scanning' })
    const snapshot = await this.workspace
      .inspectExample(copy, this.signal, (update) => {
        if (!this.signal.aborted) notify({ ...update, importId: id })
      })
      .catch(() => undefined)
    this.signal.throwIfAborted()
    this.inspecting = false
    if (!snapshot || !snapshot.view.projects.some((row) => row.projectId === 'example-calendar'))
      return
    this.existing = copy
    return this.prompt({
      kind: 'existing',
      path: copy.path,
      count: snapshot.files.size,
      ...(copy.seed === seedVersion ? counts(snapshot.files) : {}),
    })
  }

  private async start(id: string, notify: (progress: ImportProgress) => void) {
    this.destination = undefined
    this.existing = undefined
    this.offer = undefined
    const history = await this.connections.examples(true)
    const home = await authorizeRoot(this.home)
    const path = join(home.path, 'Kiroku', 'examples')
    for (const copy of history.toSorted(
      (a, b) => Number(b.path === path) - Number(a.path === path),
    )) {
      const match = await this.inspect(copy)
      if (match) return match
    }
    let parent: SourceRoot
    try {
      const directory = join(home.path, 'Kiroku')
      if (await vacant(directory)) {
        if (!(await this.connections.mayCreate(path))) return this.suggest('denied', path)
        this.signal.throwIfAborted()
        parent = await createChild(home, 'Kiroku')
      } else parent = await authorizeRoot(directory)
      if (parent.path !== directory) return this.suggest('denied', path)
      if (!(await vacant(path))) return this.suggest('occupied', path, parent)
    } catch {
      return this.suggest('denied', path)
    }
    return this.create({ parent, name: 'examples' }, id, notify)
  }

  private async create(
    { parent, name }: Destination,
    id: string,
    notify: (progress: ImportProgress) => void,
  ) {
    const path = join(parent.path, name)
    if (!(await this.connections.mayCreate(path))) return this.suggest('denied', path)
    let folder: SourceRoot
    try {
      this.signal.throwIfAborted()
      folder = await createChild(parent, name)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'EEXIST')
        return this.suggest('taken', path, parent)
      return this.suggest('denied', path)
    }
    this.offer = undefined
    this.destination = undefined
    const copy = await install(folder, this.signal)
    this.signal.throwIfAborted()
    await this.connections.recordExample(copy)
    this.signal.throwIfAborted()
    return this.workspace.openExample(id, copy, notify)
  }

  async run(
    action: ExampleAction,
    id: string,
    notify: (progress: ImportProgress) => void,
  ): Promise<ExampleResult> {
    if (this.active) return { status: 'error', error: { code: 'IMPORT_BUSY' } }
    this.active = { id, controller: new AbortController(), notify }
    try {
      if (action === 'open') return await this.start(id, notify)
      const offer = this.offer
      if (!offer) return invalid
      if (offer.kind === 'existing' && this.existing) {
        const copy = this.existing
        if (action === 'fresh') {
          const parent = await authorizeRoot(join(copy.path, '..'))
          return await this.suggest('occupied', copy.path, parent)
        }
        if (action === 'reconnect') {
          this.offer = undefined
          return await this.workspace.openExample(id, copy, notify)
        }
        if (action === 'reveal') {
          const current = await this.inspect(copy)
          if (!current) return denied
          this.reveal(copy.path)
          return current
        }
      }
      if (offer.kind !== 'existing') {
        if (action === 'back' && this.existing) return (await this.inspect(this.existing)) ?? denied
        if (action === 'change') {
          const selected = await this.choose()
          if (!selected) return this.prompt(offer)
          const parent = await authorizeRoot(selected)
          return await this.suggest(offer.kind, offer.path, parent)
        }
        if (action === 'create' && this.destination)
          return await this.create(this.destination, id, notify)
      }
      return invalid
    } catch {
      return this.signal.aborted ? { status: 'error', error: { code: 'IMPORT_CANCELED' } } : denied
    } finally {
      if (this.signal.aborted) this.reset()
      this.inspecting = false
      this.active = undefined
    }
  }
}
