import { acquireSyncLock } from '#src/sync-lock'
import { execFile } from 'node:child_process'
import {
  copyFile,
  lstat,
  mkdtemp,
  open,
  readFile,
  realpath,
  rename,
  rm,
  unlink,
  writeFile,
} from 'node:fs/promises'
import { join } from 'node:path'
import { decodeGitBlob } from '#src/git-source'
import { validProjectPath } from '#src/declaration'

export type Change = { path: string; before: string | null; after: string | null }
type BatchChange = { path: string; before: string | Buffer | null; after: string | Buffer | null }

export const gitOutputLimit = 64 * 1024 * 1024

export function recordsGit(root: string, index?: string) {
  return (args: string[], input?: string | Buffer) =>
    new Promise<Buffer>((resolve, reject) => {
      const child = execFile(
        process.platform === 'darwin' ? '/usr/bin/git' : 'git',
        [
          '--no-pager',
          '--literal-pathspecs',
          '-c',
          'core.hooksPath=/dev/null',
          '-c',
          'core.fsmonitor=false',
          '-c',
          'core.splitIndex=false',
          '-c',
          'gc.auto=0',
          '-c',
          'maintenance.auto=false',
          '-c',
          'commit.gpgSign=false',
          ...args,
        ],
        {
          cwd: root,
          encoding: 'buffer',
          maxBuffer: gitOutputLimit,
          timeout: 30000,
          env: {
            PATH: '/usr/bin:/bin',
            HOME: process.env.HOME,
            GIT_ALLOW_PROTOCOL: '',
            GIT_NO_LAZY_FETCH: '1',
            GIT_NO_REPLACE_OBJECTS: '1',
            GIT_TERMINAL_PROMPT: '0',
            GIT_OPTIONAL_LOCKS: '0',
            ...(index ? { GIT_INDEX_FILE: index } : {}),
          },
        },
        (error, stdout) =>
          error ? reject(new Error('Git could not complete ' + args[0] + '.')) : resolve(stdout),
      )
      child.stdin?.on('error', reject)
      child.stdin?.end(input)
    })
}

async function exists(path: string) {
  try {
    await lstat(path)
    return true
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false
    throw error
  }
}

export async function repository(root: string, mode: 'read' | 'write' = 'write') {
  const git = recordsGit(root)
  const directory = join(root, '.git')
  if (
    !(await lstat(directory)).isDirectory() ||
    (await realpath(root)) !== root ||
    (await git(['rev-parse', '--show-toplevel'])).toString() !== root + '\n'
  )
    throw new Error('Select the root of a Records repository.')
  let busy = false
  for (const file of [
    'MERGE_HEAD',
    'rebase-apply',
    'rebase-merge',
    'CHERRY_PICK_HEAD',
    'REVERT_HEAD',
    'sequencer',
    'BISECT_START',
  ]) {
    if (await exists(join(directory, file))) busy = true
  }
  if (busy && mode === 'write') throw new Error('Finish the current Git operation first.')
  const branch = busy
    ? ''
    : new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })
        .decode(await git(['symbolic-ref', 'HEAD']))
        .replace(/\n$/, '')
  const head = (await git(['rev-parse', '--verify', 'HEAD^{commit}'])).toString().trim()
  if ((!busy && !branch.startsWith('refs/heads/')) || !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(head))
    throw new Error('Select a local branch.')
  return { head, branch }
}

export class SyncBusyError extends Error {
  constructor() {
    super('sync-busy')
  }
}

export class SyncBaseChanged extends Error {}
interface Batch {
  authorize?(): Promise<void>
  waitMs?: number
  caller?: AbortSignal
  root: string
  base: { head: string; branch: string }
  changes: readonly BatchChange[]
  // The host owns working files, durable recovery and authorization checks.
  archive?: readonly { from: string; to: string }[]
  commit?: boolean
  signal?: AbortSignal
  prepare(commit: string | undefined, originals: ReadonlyMap<string, string>): Promise<void>
  verify(): Promise<void>
}

export async function commitSnapshots(batch: Batch) {
  if (!batch.changes.length) return
  const { root, signal, caller, waitMs } = batch
  const release = await acquireSyncLock(root, 'write', {
    waitMs,
    signal: caller && signal ? AbortSignal.any([caller, signal]) : (caller ?? signal),
  })
  if (!release) throw new SyncBusyError()
  try {
    caller?.throwIfAborted()
    signal?.throwIfAborted()
    await batch.authorize?.()
    caller?.throwIfAborted()
    signal?.throwIfAborted()
    return await writeSnapshots(batch)
  } finally {
    await release()
  }
}

async function writeSnapshots({
  caller,
  root,
  base,
  changes,
  prepare,
  verify,
  archive,
  signal,
  commit: shouldCommit = true,
}: Batch) {
  const git = recordsGit(root)
  async function checkBase() {
    const current = await repository(root)
    if (base.head !== current.head || base.branch !== current.branch)
      throw new Error('The Records branch changed.')
  }
  const live = await repository(root)
  if (base.head !== live.head || base.branch !== live.branch)
    throw new SyncBaseChanged('The Records branch changed.')
  const directory = join(root, '.git')
  const index = join(directory, 'index')
  if (!(await lstat(index)).isFile()) throw new Error('Check the Git index.')
  const lock = index + '.lock'
  const scratch = await mkdtemp(join(directory, 'kiroku-'))
  const candidate = recordsGit(root, join(scratch, 'candidate'))
  const nextIndex = join(scratch, 'next')
  const next = recordsGit(root, nextIndex)
  let locked = false
  try {
    const handle = await open(lock, 'wx', 0o600)
    locked = true
    await handle.close()
    const original = await readFile(index)
    await copyFile(index, nextIndex)
    if ((await next(['ls-files', '--unmerged', '-z'])).length)
      throw new Error('Resolve Git conflicts first.')
    await candidate(['read-tree', base.head])
    const fold = (name: string) => name.normalize('NFD').toLowerCase().toUpperCase()
    const paths = async (run: typeof git) =>
      new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })
        .decode(await run(['ls-files', '-z']))
        .split('\0')
        .filter(Boolean)
    const occupied = new Set([...(await paths(next)), ...(await paths(candidate))])
    if (archive) {
      const roots = archive.flatMap(({ from, to }) => [fold(from), fold(to)])
      const staged = await next([
        'diff-index',
        '--cached',
        '--name-only',
        '--no-renames',
        '-z',
        base.head,
      ])
      for (const path of new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })
        .decode(staged)
        .split('\0')) {
        const key = fold(path)
        if (roots.some((root) => key === root || key.startsWith(root + '/')))
          throw new Error('An archive directory has pending Git edits.')
      }
    }
    const seen = new Set<string>()
    const originals = new Map<string, string>()
    let entries = ''
    for (const { path, before, after } of changes) {
      const key = fold(path)
      // update-index silently drops a staged file if it becomes a parent directory.
      for (const item of occupied) {
        if (item === path) continue
        const other = fold(item)
        if (other === key || key.startsWith(other + '/') || other.startsWith(key + '/'))
          throw new Error('A sync output overlaps a Git entry.')
      }
      occupied.add(path)
      if (
        !validProjectPath(path) ||
        (!archive && !/(?:^|\/)README\.md$|\/github-status\.json$/.test(path)) ||
        seen.has(key) ||
        before === after
      )
        throw new Error('Invalid sync output.')
      seen.add(key)
      const args = ['ls-files', '--stage', '-z', '--', path]
      const committed = await candidate(args)
      // Compare raw entries first so a staged BOM-only edit still blocks the save.
      if (!committed.equals(await next(args))) throw new Error('A sync output changed in Git.')
      if (before === null) {
        if (committed.length) throw new Error('A sync output changed in Git.')
      } else {
        const [, blob] = committed.toString().split(' ', 2)
        if (!committed.equals(Buffer.from('100644 ' + blob + ' 0\t' + path + '\0')))
          throw new Error('A sync output changed in Git.')
        const bytes = await git(['cat-file', 'blob', blob])
        if (archive ? !bytes.equals(Buffer.from(before)) : decodeGitBlob(bytes) !== before)
          throw new Error('A sync output changed in Git.')
        // Parsing consumes a leading BOM. The host needs every validated UTF-8 byte.
        if (!archive) originals.set(path, bytes.toString('utf8'))
      }
      if (!shouldCommit) continue
      signal?.throwIfAborted()
      const oid =
        after === null
          ? '0'.repeat(base.head.length)
          : (await git(['hash-object', '-w', '--stdin'], after)).toString().trim()
      entries += (after === null ? '0' : '100644') + ' ' + oid + '\t' + path + '\0'
    }
    if (!shouldCommit) {
      await checkBase()
      caller?.throwIfAborted()
      await prepare(undefined, originals)
      await verify()
      await checkBase()
      return
    }
    for (const update of [candidate, next])
      await update(['update-index', '-z', '--index-info'], entries)
    signal?.throwIfAborted()
    const tree = (await candidate(['write-tree'])).toString().trim()
    signal?.throwIfAborted()
    const commit = (
      await git([
        'commit-tree',
        tree,
        '-p',
        base.head,
        '-m',
        archive
          ? 'chore(records): archive verified records'
          : 'chore(records): refresh GitHub status and overviews',
      ])
    )
      .toString()
      .trim()
    await writeFile(lock, await readFile(nextIndex))
    await checkBase()
    caller?.throwIfAborted()
    await prepare(commit, originals)
    await checkBase()
    if (!(await readFile(index)).equals(original)) throw new Error('The Git index changed.')
    await verify()
    await checkBase()
    signal?.throwIfAborted()
    await git(['update-ref', '--no-deref', base.branch, commit, base.head])
    await rename(lock, index)
    locked = false
    const result = await repository(root)
    if (
      result.head !== commit ||
      result.branch !== base.branch ||
      !(await readFile(index)).equals(await readFile(nextIndex))
    )
      throw new Error('Check the saved Records commit.')
    return commit
  } finally {
    if (locked) await unlink(lock)
    await rm(scratch, { recursive: true, force: true })
  }
}
