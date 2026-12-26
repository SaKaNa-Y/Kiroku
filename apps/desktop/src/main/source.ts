import { createHash } from 'node:crypto'
import { close, fstat, read, readFile, writeFile } from 'node:fs'
import { lstat, realpath } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { isAbsolute, join, resolve } from 'node:path'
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
  mkdir: string
  create: { fd: number; identity: string }
  directory: string
  list: Entry[]
  file: { fd: number; identity: string }
}

interface SourceAccess {
  accessEntry(
    root: string,
    identity: string,
    name: string,
    operation: 'publish' | 'archive-edit' | 'archive-move',
    original: string,
    before: string | null,
    after: string | null,
  ): Promise<void>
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
  return binding().accessEntry(root.path, root.identity, path || '.', operation)
}

function binding() {
  // Resolve from src/main during tests and out/main in the Electron build.
  native ??= createRequire(import.meta.url)(
    resolve(import.meta.dirname, '../../out/native/source.node'),
  ) as SourceAccess
  return native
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
  return access(root, path, 'list')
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

async function readRange(fd: number, start: number, length: number) {
  const bytes = Buffer.alloc(length)
  let offset = 0
  while (offset < length) {
    const { bytesRead } = await readChunk(fd, bytes, offset, length - offset, start + offset)
    if (!bytesRead) return
    offset += bytesRead
  }
  return bytes
}

// The native opener pins the root and excludes symlinks. Check exact spelling
// too, since a case-insensitive volume can accept aliases the record never named.
export async function readBoundedFile(
  root: SourceRoot,
  path: string,
  limit: number,
  overflow: 'details' | 'excerpt' = 'details',
) {
  const { fd, identity } = await access(root, path, 'file')
  try {
    const before = await statFile(fd, { bigint: true })
    const size = Number(before.size)
    let bytes, excerpt
    if (size <= limit) {
      bytes = await readRange(fd, 0, size)
      if (!bytes) return
    } else if (overflow === 'excerpt') {
      const length = Math.floor(limit / 2)
      const head = await readRange(fd, 0, length)
      const tail = await readRange(fd, size - length, length)
      if (!head || !tail) return
      excerpt = { head, tail }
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
    return { size, bytes, excerpt }
  } finally {
    await release(fd)
  }
}

export async function createChild(parent: SourceRoot, name: string): Promise<SourceRoot> {
  const identity = await access(parent, name, 'mkdir')
  return { path: join(parent.path, name), identity }
}

const write = promisify(writeFile)

export async function createText(parent: SourceRoot, name: string, text: string) {
  const { fd } = await access(parent, name, 'create')
  try {
    await write(fd, text)
  } finally {
    await release(fd)
  }
}

export async function checkSyncEntry(
  parent: SourceRoot,
  name: string,
  identity: string,
  digest: string,
) {
  const opened = await access(parent, name, 'file')
  try {
    const before = await statFile(opened.fd, { bigint: true })
    if (opened.identity !== identity || before.nlink !== 1n || before.mode & 0o111n) deny()
    // A working file may have grown since the Git scan. Bound both memory
    // and the read range even if another process keeps appending to it.
    const hash = createHash('sha256')
    const chunk = Buffer.alloc(65536)
    let offset = 0
    while (offset < before.size) {
      const length = Math.min(chunk.length, Number(before.size) - offset)
      const { bytesRead } = await readChunk(opened.fd, chunk, 0, length, offset)
      if (!bytesRead) deny()
      hash.update(chunk.subarray(0, bytesRead))
      offset += bytesRead
    }
    const after = await statFile(opened.fd, { bigint: true })
    if (
      before.ctimeNs !== after.ctimeNs ||
      before.size !== after.size ||
      hash.digest('hex') !== digest
    )
      deny()
  } finally {
    await release(opened.fd)
  }
}

export function publishSyncEntry(
  parent: SourceRoot,
  name: string,
  original: string,
  before: string | null,
  after: string | null,
) {
  return binding().accessEntry(
    parent.path,
    parent.identity,
    name,
    'publish',
    original,
    before,
    after,
  )
}

export function moveToArchive(
  project: SourceRoot,
  category: string,
  name: string,
  original: string,
  destination: string,
) {
  return binding().accessEntry(
    project.path,
    project.identity,
    name,
    'archive-move',
    original,
    category,
    destination,
  )
}

export function editArchiveLink(
  parent: SourceRoot,
  name: string,
  original: string,
  before: string,
  after: string,
) {
  return binding().accessEntry(
    parent.path,
    parent.identity,
    name,
    'archive-edit',
    original,
    before,
    after,
  )
}
