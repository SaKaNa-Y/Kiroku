import { createHash } from 'node:crypto'
import { close, fstat, read, readFile } from 'node:fs'
import { lstat, realpath } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { isAbsolute, resolve } from 'node:path'
import { promisify } from 'node:util'

export interface SourceRoot {
  path: string
  identity: string
}

interface Entry {
  name: string
  identity: string
  kind: 'directory' | 'file' | 'link' | 'other'
}

interface Operations {
  directory: string
  list: Entry[]
  file: { fd: number; identity: string }
}

interface SourceAccess {
  accessEntry<K extends keyof Operations>(
    root: string,
    identity: string,
    path: string,
    operation: K,
  ): Promise<Operations[K]>
}

const release = promisify(close)
let native: SourceAccess | undefined

function deny(): never {
  throw Object.assign(new Error('Access denied'), { code: 'EACCES' })
}

function access<K extends keyof Operations>(root: SourceRoot, path: string, operation: K) {
  // The selected root is the only absolute path. Item names come from the
  // directory itself and can contain characters forbidden in declared paths.
  if (
    path.includes('\0') ||
    (path && path.split('/').some((part) => part === '' || part === '.' || part === '..'))
  )
    deny()
  // Resolve from src/main during tests and out/main in the Electron build.
  native ??= createRequire(import.meta.url)(
    resolve(import.meta.dirname, '../../out/native/source.node'),
  ) as SourceAccess
  return native.accessEntry(root.path, root.identity, path || '.', operation)
}

export async function authorizeRoot(path: string): Promise<SourceRoot> {
  if (!isAbsolute(path)) deny()
  const selected = await lstat(path, { bigint: true })
  if (!selected.isDirectory()) deny()
  const root = { path: await realpath(path), identity: `${selected.dev}:${selected.ino}` }
  await verifyRoot(root)
  return root
}

export function verifyRoot(root: SourceRoot) {
  return access(root, '', 'directory')
}

const excluded = new Set(['', '.', '..', '.git', '.venv', '__pycache__'])

export function validProjectPath(path: string) {
  return (
    !/[\\#\0]/.test(path) &&
    path.split('/').every((part) => !excluded.has(part.toLowerCase()) && !/^[A-Za-z]:/.test(part))
  )
}

export async function directoryChain(root: SourceRoot, path: string) {
  const chain: string[] = []
  let current = ''
  for (const part of path.split('/')) {
    current = current ? current + '/' + part : part
    chain.push(await access(root, current, 'directory'))
  }
  return chain
}

export async function listDirectory(root: SourceRoot, path: string) {
  const entries = await access(root, path, 'list')
  return entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
}

export async function readSourceFile(root: SourceRoot, path: string, signal?: AbortSignal) {
  signal?.throwIfAborted()
  const { fd, identity } = await access(root, path, 'file')
  try {
    const bytes = await new Promise<Buffer>((resolve, reject) => {
      readFile(fd, { signal }, (error, data) => (error ? reject(error) : resolve(data)))
    })
    return {
      identity,
      size: bytes.length,
      text: new TextDecoder('utf-8', { fatal: true }).decode(bytes),
      digest: createHash('sha256').update(bytes).digest('hex'),
    }
  } finally {
    await release(fd)
  }
}

const statFile = promisify(fstat)
const readChunk = promisify(read)

// The native opener pins the root and excludes symlinks. Check exact spelling
// too, since a case-insensitive volume can accept aliases the record never named.
export async function readBoundedFile(root: SourceRoot, path: string, limit: number) {
  const { fd, identity } = await access(root, path, 'file')
  try {
    const before = await statFile(fd, { bigint: true })
    const size = Number(before.size)
    const bytes = size <= limit ? Buffer.alloc(size) : undefined
    if (bytes) {
      let offset = 0
      while (offset < size) {
        const { bytesRead } = await readChunk(fd, bytes, offset, size - offset, offset)
        if (!bytesRead) return
        offset += bytesRead
      }
    }
    let parent = ''
    for (const part of path.split('/')) {
      const entry = (await access(root, parent, 'list')).find((item) => item.name === part)
      if (!entry) deny()
      parent = parent ? parent + '/' + part : part
      if (parent === path && entry.identity !== identity) return
    }
    const after = await statFile(fd, { bigint: true })
    if (
      before.size !== after.size ||
      before.mtimeNs !== after.mtimeNs ||
      before.ctimeNs !== after.ctimeNs
    )
      return
    return { size, bytes }
  } finally {
    await release(fd)
  }
}
