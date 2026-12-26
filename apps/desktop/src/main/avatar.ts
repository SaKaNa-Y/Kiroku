import { lstat, readFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import writeFileAtomic from 'write-file-atomic'
import * as z from 'zod/mini'
import { inspectImage } from './image'

const maxBytes = 2 * 1024 * 1024
const day = 24 * 60 * 60 * 1000
const entry = z.strictObject({
  url: z.string(),
  checkedAt: z.int(),
  etag: z.optional(z.string()),
  modified: z.optional(z.string()),
  mime: z.enum(['image/png', 'image/jpeg', 'image/webp']),
  image: z.base64(),
})
type Entry = z.infer<typeof entry>
type Owner = { id: number; sessionOnly?: boolean; avatarUrl?: string }

// Accept only the public avatar for this numeric identity. Never forward
// arbitrary query parameters or credentials from a supplied profile URL.
function allowed(url: string, id: number) {
  const base = 'https://avatars.githubusercontent.com/u/' + id
  return url === base || (url.startsWith(base) && /^\?v=\d+$/.test(url.slice(base.length)))
}

function valid(bytes: Buffer, mime: string) {
  if (!bytes.length || bytes.length > maxBytes) return false
  const result = inspectImage('avatar.' + mime.slice(6), bytes)
  return result.kind === 'image' && result.mime === mime
}

async function download(url: string, previous: Entry | undefined, signal: AbortSignal) {
  const headers = new Headers()
  if (previous?.etag) headers.set('If-None-Match', previous.etag)
  else if (previous?.modified) headers.set('If-Modified-Since', previous.modified)
  const response = await fetch(url, {
    credentials: 'omit',
    redirect: 'error',
    signal: AbortSignal.any([signal, AbortSignal.timeout(10_000)]),
    headers,
  })
  if (response.status === 304 && previous) return { ...previous, checkedAt: Date.now() }
  const mime = response.headers.get('content-type')?.split(';')[0].trim().toLowerCase()
  if (
    response.status !== 200 ||
    !response.body ||
    (mime !== 'image/png' && mime !== 'image/jpeg' && mime !== 'image/webp') ||
    Number(response.headers.get('content-length')) > maxBytes
  ) {
    await response.body?.cancel()
    return
  }
  const chunks: Uint8Array[] = []
  let size = 0
  for await (const chunk of response.body) {
    size += chunk.byteLength
    if (size > maxBytes) return
    chunks.push(chunk)
  }
  const bytes = Buffer.concat(chunks)
  if (!valid(bytes, mime)) return
  return entry.parse({
    url,
    checkedAt: Date.now(),
    etag: response.headers.get('etag') ?? undefined,
    modified: response.headers.get('last-modified') ?? undefined,
    mime,
    image: bytes.toString('base64'),
  })
}

function data(value?: Entry) {
  if (value) return 'data:' + value.mime + ';base64,' + value.image
}

export class AvatarCache {
  private readonly path: string
  private memory?: Entry
  private pending?: AbortController
  private writes = Promise.resolve()

  constructor(profile: string) {
    this.path = join(profile, 'github-avatar.json')
  }

  private async read() {
    await this.writes
    const file = await lstat(this.path)
    if (!file.isFile() || file.size > 3 * 1024 * 1024) return
    const value = entry.parse(JSON.parse(await readFile(this.path, 'utf8')))
    if (valid(Buffer.from(value.image, 'base64'), value.mime)) return value
  }

  async get(owner: Owner, mode: 'cached' | 'refresh' | 'manual'): Promise<string | undefined> {
    const { id, sessionOnly, avatarUrl } = owner
    const request = new AbortController()
    if (mode !== 'cached') {
      this.pending?.abort()
      this.pending = request
    }
    const saved = sessionOnly ? this.memory : await this.read().catch(() => undefined)
    const current = saved && allowed(saved.url, id) ? saved : undefined
    if (request.signal.aborted) return
    if (mode === 'cached' || !avatarUrl || !allowed(avatarUrl, id)) return data(current)
    const previous = current?.url === avatarUrl ? current : undefined
    if (previous && mode !== 'manual' && Date.now() - previous.checkedAt < day)
      return data(previous)
    const next = await download(avatarUrl, previous, request.signal).catch(() => undefined)
    if (request.signal.aborted) return
    if (!next) return data(current)
    if (sessionOnly) this.memory = next
    else {
      this.writes = this.writes
        .then(async () => {
          const file = await lstat(this.path).catch((error: NodeJS.ErrnoException) => {
            if (error.code !== 'ENOENT') throw error
          })
          if (!file || file.isFile())
            await writeFileAtomic(this.path, JSON.stringify(next), { mode: 0o600 })
        })
        .catch(() => {})
      await this.writes
    }
    if (!request.signal.aborted) return data(next)
  }

  // Invalidate late responses immediately. A write that already started
  // must finish before removal, even if the fetch ignored cancellation.
  clear() {
    this.pending?.abort()
    this.memory = undefined
    const cleanup = this.writes.then(() => rm(this.path, { force: true }))
    this.writes = cleanup.catch(() => {})
    return cleanup
  }
}
