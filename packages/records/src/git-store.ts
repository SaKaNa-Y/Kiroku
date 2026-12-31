import { createHash } from 'node:crypto'
import { readCollection, type CollectionSource } from '#src/collection'
import { gitSource } from '#src/git-source'
import { commitSnapshots, recordsGit, repository } from '#src/git-transaction'
import { canReplaceOverview, renderOverviews } from '#src/overviews'
import { readSnapshotFiles } from '#src/snapshot-files'
import type { SnapshotChange, SnapshotState, SnapshotStore } from '#src/sync'
import type { Observation } from '#src/observations'

type Access = Pick<
  SnapshotState,
  'scope' | 'read' | 'firstSave' | 'destination' | 'privateSources' | 'verified'
> & {
  write: boolean
  commit: boolean
}

export interface GitHost {
  recover?(signal?: AbortSignal): Promise<'ready' | 'blocked'>
  /** The caller can stop waiting before mutation. Authorization remains mandatory throughout. */
  caller?: AbortSignal
  waitMs?: number
  root: string
  sourceId: string
  // Change the scope when a grant, account, working copy or destination changes.
  access(): Promise<Access>
  check(
    inputs: ReadonlyMap<string, string>,
    changes: readonly SnapshotChange[],
    applied: boolean,
  ): Promise<void>
  // Recheck before the transaction can persist even an unreachable Git object.
  signal?: AbortSignal
  beforeWrite?(): Promise<void>
  // Persist the recovery plan before applying any working file.
  apply(
    head: string,
    commit: string | undefined,
    changes: readonly SnapshotChange[],
    branch: string,
    verified: ReadonlyMap<string, Observation>,
    /** Exact committed inputs of the validated write, including archived references. */
    inventory?: SnapshotState['inventory'],
  ): Promise<void>
  complete(
    changes: readonly SnapshotChange[],
    verified: ReadonlyMap<string, Observation>,
    commit?: string,
  ): Promise<void>
}

async function optional(source: CollectionSource, folder: string, name: string) {
  const entries = (await source.listDirectory(folder)).filter(
    (item) => item.name.toLowerCase() === name.toLowerCase(),
  )
  if (!entries.length) return null
  if (entries.length !== 1 || entries[0].kind !== 'file' || entries[0].name !== name)
    throw new Error('conflict')
  return (
    await source.readSourceFile((folder ? folder + '/' : '') + name, new AbortController().signal)
  ).text
}

async function baseline(host: GitHost, head: string) {
  const source = await gitSource(recordsGit(host.root), head, 'Records')
  const collection = await readCollection(source, { expectedSourceId: host.sourceId })
  const files = await readSnapshotFiles(source, collection.projects)
  const inputs = new Map([['records.json', collection.manifestDigest]])
  for (const file of collection.files.values()) inputs.set(file.path, file.digest)
  // Optional output conflicts must not prevent authorized GitHub reads.
  async function overviews(changes: readonly SnapshotChange[]) {
    const introductions = new Set<string>()
    const existing = new Map<string, string | null>()
    const owners = new Map<string, string>()
    for (const project of collection.projects) {
      const { projectId, path } = project
      if ((await optional(source, path, 'ABOUT.md')) !== null) introductions.add(projectId)
      owners.set(path + '/README.md', projectId)
      existing.set(path + '/README.md', await optional(source, path, 'README.md'))
    }
    existing.set('README.md', await optional(source, '', 'README.md'))
    const next = new Map(files)
    for (const change of changes) next.set(change.projectId, change.after)
    const result: SnapshotChange[] = []
    for (const [path, after] of renderOverviews(collection, next, introductions)) {
      const before = existing.get(path)
      if (before === undefined || !canReplaceOverview(path, before))
        throw new Error('incompatible-overview')
      if (before !== after)
        result.push({ projectId: owners.get(path) ?? '', path, before, after, targets: [] })
    }
    return result
  }
  return { collection, files, inputs, overviews }
}

export function gitSnapshotStore(host: GitHost): SnapshotStore {
  let cache: { head: string; data: Awaited<ReturnType<typeof baseline>> } | undefined
  let current:
    | { base: Awaited<ReturnType<typeof repository>>; access: Access; revision: string }
    | undefined
  async function check(revision: string) {
    const access = await host.access()
    if (
      !current ||
      !cache ||
      current.revision !== revision ||
      !access.read ||
      access.scope !== current.access.scope ||
      access.commit !== current.access.commit ||
      access.write !== current.access.write ||
      access.destination !== current.access.destination
    )
      throw new Error('access-changed')
    return { ...current, data: cache.data }
  }
  return {
    async load() {
      const access = await host.access()
      if (!access.read) throw new Error('access-changed')
      const base = await repository(host.root, 'read')
      if (cache?.head !== base.head)
        cache = { head: base.head, data: await baseline(host, base.head) }
      const { collection, files } = cache.data
      const revision = JSON.stringify([
        base,
        access.scope,
        access.write,
        access.commit,
        access.destination,
      ])
      current = { base, access, revision }
      return {
        ...collection,
        ...access,
        revision,
        files,
        writable: new Set(access.write && base.branch ? files.keys() : []),
      }
    },
    async overviews(revision, changes) {
      const { data } = await check(revision)
      return data.overviews(changes)
    },
    async save(revision, changes, verified) {
      const { data, base, access } = await check(revision)
      if (!changes.length) {
        await host.complete([], verified)
        return true
      }
      if (!access.write) return false
      const planned = [...changes, ...(await data.overviews(changes))]
      let outputs: SnapshotChange[] = []
      const verify = async (applied: boolean) => {
        await host.check(data.inputs, outputs, applied)
        const live = await repository(host.root)
        if (live.head !== base.head || live.branch !== base.branch) throw new Error('conflict')
        await check(revision)
      }
      const prepare = async (
        commit: string | undefined,
        originals: ReadonlyMap<string, string>,
      ) => {
        outputs = planned.map((change) => ({
          ...change,
          before: originals.get(change.path) ?? null,
        }))
        await verify(false)
        host.caller?.throwIfAborted()
        await host.apply(
          base.head,
          commit,
          outputs,
          base.branch,
          verified,
          data.collection.inventory,
        )
      }
      await host.beforeWrite?.()
      const commit = await commitSnapshots({
        authorize: async () => {
          await check(revision)
        },
        waitMs: host.waitMs,
        caller: host.caller,
        root: host.root,
        base,
        changes: planned,
        prepare,
        verify: () => verify(true),
        signal: host.signal,
        commit: access.commit,
      })
      await host.complete(outputs, verified, commit)
      return true
    },
  }
}

// Remote names and URLs stay in this process. An unresolved remote never permits private facts.
type Lookup = (
  repo: string,
) => Promise<{ id: number; visibility: 'public' | 'private' } | undefined>
export async function destinationScope(root: string, lookup?: Lookup) {
  await repository(root, 'read')
  const git = recordsGit(root)
  const names = (await git(['remote'])).toString().split('\n').filter(Boolean).sort()
  const destinations = []
  const repos = new Set<string>()
  let unresolved = false
  for (const name of names) {
    const urls = await git(['remote', 'get-url', '--push', '--all', '--', name])
    destinations.push([name, urls.toString('base64')])
    const lines = urls.toString().split('\n')
    if (lines.pop() !== '' || !lines.length) unresolved = true
    for (const line of lines) {
      const match =
        /^(?:https:\/\/github\.com\/|git@github\.com:|ssh:\/\/git@github\.com\/)([a-z0-9_-]+\/[a-z0-9_.-]+?)?(?:\.git)?\/?$/i.exec(
          line,
        )
      if (!match?.[1] || /\/\.{1,2}$/.test(match[1])) unresolved = true
      else repos.add(match[1].toLowerCase())
    }
  }
  let destination: SnapshotState['destination'] = names.length ? 'unknown' : 'no-remote'
  const ids: number[] = []
  if (lookup && repos.size && repos.size <= 8) {
    for (const repo of [...repos].sort()) {
      const result = await lookup(repo)
      if (!result) unresolved = true
      else if (result.visibility === 'public') destination = 'public'
      else ids.push(result.id)
    }
    if (!unresolved && ids.length === repos.size) destination = 'private'
  }
  return {
    destination,
    proof: destination === 'private' ? JSON.stringify(ids) : undefined,
    key: createHash('sha256').update(JSON.stringify(destinations)).digest('hex'),
  }
}

export { repository as archiveBase } from '#src/git-transaction'
export { inspectSnapshotBatch, inspectArchive } from '#src/git-recovery'
export { archiveVerified } from '#src/git-archive'

// Report candidate paths only. A local ref cannot establish what another reader copied.
export async function exposureReport(root: string) {
  await repository(root, 'read')
  const git = recordsGit(root)
  const candidates = (data: Buffer) =>
    new Set(
      data
        .toString()
        .split('\0')
        .filter((path) =>
          /(?:^|\/)(?:github-status\.json|record\.md|README\.md|RELATIONSHIPS\.md)$/i.test(path),
        ),
    )
  const files = candidates(
    await git(['ls-files', '-z', '--cached', '--others', '--exclude-standard']),
  )
  const history = candidates(
    await git(['log', '--all', '-200', '--format=', '--name-only', '-z', '--no-renames']),
  )
  return {
    files: files.size,
    history: history.size,
    paths: [...new Set([...files, ...history])].slice(0, 20),
  }
}
