import { createHash } from 'node:crypto'
import type { CollectionSource } from '#src/collection'

type Entry = Awaited<ReturnType<CollectionSource['listDirectory']>>[number]
const objectId = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/

export function decodeGitBlob(bytes: Buffer) {
  return new TextDecoder('utf-8', { fatal: true }).decode(bytes)
}

function kind(mode: string, type: string): Entry['kind'] {
  if (type === 'tree' && mode === '040000') return 'directory'
  if (type === 'blob') {
    if (mode === '100644' || mode === '100755') return 'file'
    if (mode === '120000') return 'link'
  }
  return 'other'
}

/** The host binds Git to the authorized root and disables lazy fetches and replacement objects. */
export async function gitSource(
  git: (args: string[]) => Promise<Buffer>,
  revision: string,
  label: string,
): Promise<CollectionSource> {
  if (!objectId.test(revision)) throw new Error('Expected a full Git object ID.')
  const tree = await git(['ls-tree', '-rtz', '--full-tree', revision])
  const entries = new TextDecoder('utf-8', { fatal: true }).decode(tree).split('\0')
  if (entries.pop() !== '') throw new Error('Incomplete Git tree.')
  const directories = new Map<string, Entry[]>([['', []]])
  const objects = new Map<string, { oid: string; item: Entry }>()
  for (const entry of entries) {
    const tab = entry.indexOf('\t')
    const [mode, type, oid] = entry.slice(0, tab).split(' ')
    const path = entry.slice(tab + 1)
    const slash = path.lastIndexOf('/')
    const parent = directories.get(slash === -1 ? '' : path.slice(0, slash))
    const name = path.slice(slash + 1)
    if (
      tab < 0 ||
      !objectId.test(oid) ||
      oid.length !== revision.length ||
      !parent ||
      path.startsWith('/') ||
      !name ||
      name === '.' ||
      name === '..' ||
      name.toLowerCase() === '.git' ||
      objects.has(path)
    )
      throw new Error('Invalid Git tree.')
    // Identical blobs and subtrees at different paths represent distinct source entries.
    const item = { name, kind: kind(mode, type), identity: revision + ':' + path }
    parent.push(item)
    objects.set(path, { oid, item })
    if (item.kind === 'directory') directories.set(path, [])
  }

  function directory(path: string) {
    const children = directories.get(path)
    if (!children) throw Object.assign(new Error('Missing directory.'), { code: 'ENOTDIR' })
    return children
  }

  // readCollection checks the same bytes twice. An immutable blob needs only one read.
  const blobs = new Map<string, Promise<{ text: string; digest: string; size: number }>>()
  async function readBlob(oid: string) {
    const bytes = await git(['cat-file', 'blob', oid])
    return {
      text: decodeGitBlob(bytes),
      digest: createHash('sha256').update(bytes).digest('hex'),
      size: bytes.length,
    }
  }
  return {
    label,
    async directoryChain(path) {
      let current = ''
      return path.split('/').map((part) => {
        if (!part) throw new Error('Invalid directory.')
        current = current ? current + '/' + part : part
        directory(current)
        return revision + ':' + current
      })
    },
    async listDirectory(path) {
      return directory(path).map((item) => ({ ...item }))
    },
    async readSourceFile(path, signal) {
      signal.throwIfAborted()
      const object = objects.get(path)
      if (!object) throw Object.assign(new Error('Missing file.'), { code: 'ENOENT' })
      const { oid, item } = object
      if (item.kind !== 'file') throw new Error('Expected a regular file.')
      const data = blobs.get(oid) ?? readBlob(oid)
      blobs.set(oid, data)
      const result = await data
      signal.throwIfAborted()
      return { ...result, identity: item.identity }
    },
  }
}
