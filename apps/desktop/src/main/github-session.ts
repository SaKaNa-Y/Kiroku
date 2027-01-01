import { isWorkThrottled, type verifyCliAccount } from '@kiroku/github-sync'
import type { TokenStorage } from './token-storage'
import type { InboxThread } from '../shared/inbox'
import type { WorkScope } from '../shared/bridge'
import type { Account } from '../shared/accounts'

// Main-process capability. Never accept raw paths, methods or GraphQL from the renderer.
// Responses are the decoded JSON payload or null for a successful empty response.
export interface GitHubSession {
  /** Request order assigned by this frame's main process, never supplied by the renderer. */
  readOrder?: number
  denied?(scope: WorkScope): void
  foreground?(): boolean
  hasDraft?(thread: InboxThread): Promise<boolean | undefined>
  account: Account
  /** Cancellation for the active request. */
  signal: AbortSignal
  /** Aborted when the frame or credential changes, including CLI rotation. */
  lifetime: AbortSignal
  current(): boolean
  read(path: string, permitted?: () => boolean): Promise<unknown>
  /** Keep response headers in the main process for reads that require fresh evidence. */
  readPage?(path: string, permitted?: () => boolean): Promise<{ data: unknown; headers: Headers }>
  graphql(
    query: string,
    variables: Record<string, unknown>,
    permitted?: () => boolean,
  ): Promise<unknown>
  storage?: TokenStorage
  poll?(
    path: string,
    etag?: string,
    permitted?: () => boolean,
  ): Promise<{ data?: unknown; etag?: string; interval?: number; unchanged?: boolean }>
  verifyLog(path: string): Promise<void>
  stream(path: string, signal?: AbortSignal): Promise<ReadableStream<Uint8Array>>
  /** A single attempt. A failed transport after dispatch leaves the effect unknown. */
  write(
    method: 'POST' | 'PUT' | 'PATCH' | 'DELETE',
    path: string,
    body?: unknown,
    permitted?: () => boolean,
  ): Promise<unknown>
  /** Chromium userData directory. Use encrypted per-account storage for private work. */
  directory: string
}

// The message never includes a request URL, user data, credential or response.
export class GitHubFailure extends Error {
  constructor(
    readonly status: number,
    readonly dispatched = false,
  ) {
    super('GitHub request failed.')
  }
}

type Exchange = NonNullable<Awaited<ReturnType<typeof verifyCliAccount>>['exchange']>
type Resource = 'graphql' | 'core'
type SessionOptions = Pick<
  GitHubSession,
  'account' | 'storage' | 'directory' | 'current' | 'lifetime'
> & {
  exchange: Exchange
  blocked(resource: Resource): boolean
  limit(resource: Resource, until: number): Promise<void>
  retireRejected(): Promise<void>
}

// These JSON endpoints return one page at a time. The stream reader applies
// its own byte budget to plain logs, including content decoded by fetch.
const maxPage = 12 * 1024 * 1024

async function discard(response: Response) {
  await response.body?.cancel().catch(() => {})
}

async function decode(response: Response, maxBytes = maxPage): Promise<unknown> {
  if (!response.body) return null
  if (Number(response.headers.get('content-length')) > maxBytes) {
    await discard(response)
    throw new GitHubFailure(0, true)
  }
  const reader = response.body.getReader()
  const decoder = new TextDecoder('utf-8', { fatal: true })
  let data = ''
  let total = 0
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      total += value.byteLength
      if (total > maxBytes) throw new GitHubFailure(0, true)
      data += decoder.decode(value, { stream: true })
    }
    data += decoder.decode()
    return data.trim() ? JSON.parse(data) : null
  } finally {
    await reader.cancel().catch(() => {})
  }
}

export function deadline(response: Response) {
  const { headers, status } = response
  const raw = headers.get('retry-after')
  const after = raw && /^\d+$/.test(raw) ? Date.now() + Number(raw) * 1000 : Date.parse(raw ?? '')
  const reset = Number(headers.get('x-ratelimit-reset')) * 1000
  const exhausted = headers.get('x-ratelimit-remaining') === '0'
  const valid = (time: number) => (Number.isSafeInteger(time) && time > Date.now() ? time : 0)
  return (
    Math.max(valid(after), exhausted ? valid(reset) : 0) ||
    (status === 429 || exhausted ? Date.now() + 60000 : 0)
  )
}

function logLocation(response: Response) {
  const raw = response.headers.get('location')
  if (response.status !== 302 || !raw || raw.length > 16384 || !URL.canParse(raw)) return
  const url = new URL(raw)
  if (url.protocol !== 'https:' || url.username || url.password || url.port || url.hash) return
  if (
    !/^(?:[a-z0-9-]+\.blob\.core\.windows\.net|[a-z0-9-]+\.actions\.githubusercontent\.com)$/.test(
      url.hostname,
    )
  )
    return
  return url
}

export function githubSession(options: SessionOptions): GitHubSession {
  const { lifetime, account, storage, directory } = options
  const current = () => !lifetime.aborted && options.current()
  const signal = AbortSignal.any([lifetime, AbortSignal.timeout(60_000)])
  async function send(
    request: Omit<Parameters<Exchange>[0], 'dispatch'>,
    permitted?: () => boolean,
  ) {
    const resource = request.path === '/graphql' ? 'graphql' : 'core'
    let dispatched = false
    const check = () => {
      if (!current() || request.signal.aborted || permitted?.() === false)
        throw new GitHubFailure(401)
      if (options.blocked(resource)) throw new GitHubFailure(429)
    }
    check()
    let response: Response
    try {
      response = await options.exchange({
        ...request,
        dispatch: () => {
          check()
          dispatched = true
        },
      })
    } catch {
      await options.retireRejected()
      throw new GitHubFailure(
        dispatched
          ? 0
          : !current() || permitted?.() === false
            ? 401
            : options.blocked(resource)
              ? 429
              : 0,
        dispatched,
      )
    }
    let until = deadline(response)
    if (!until && response.status === 403 && current() && !request.signal.aborted) {
      const detail = await decode(response, 64 * 1024).catch(() => undefined)
      if (isWorkThrottled(detail)) until = Date.now() + 60000
    }
    if (until) await options.limit(resource, until)
    if (response.status === 401) await options.retireRejected()
    if (
      !current() ||
      request.signal.aborted ||
      (!response.ok &&
        !(response.status === 302 && request.path.endsWith('/logs')) &&
        !(response.status === 304 && request.etag))
    ) {
      await discard(response)
      const status = response.status === 403 && until ? 429 : response.status
      throw new GitHubFailure(
        dispatched && request.mutation && (!current() || request.signal.aborted)
          ? 0
          : current()
            ? status
            : 401,
        dispatched,
      )
    }
    return response
  }
  async function json(
    request: Omit<Parameters<Exchange>[0], 'dispatch' | 'signal'>,
    permitted?: () => boolean,
  ) {
    const response = await send({ ...request, signal }, permitted)
    const data = await decode(response).catch(() => {
      throw new GitHubFailure(0, true)
    })
    if (request.mutation && request.path.endsWith('/rerun-failed-jobs') && response.status !== 201)
      throw new GitHubFailure(0, true)
    if (request.mutation && request.path.startsWith('/notifications/threads/')) {
      const expected = request.method === 'PATCH' ? 205 : 204
      if (response.status !== expected || data !== null) throw new GitHubFailure(0, true)
    }
    if (request.path === '/graphql' && isWorkThrottled(data))
      await options.limit('graphql', Date.now() + 60000)
    if (!current() || signal.aborted) throw new GitHubFailure(0, true)
    return { response, data }
  }

  function logRequest(path: string, signal: AbortSignal) {
    if (!/^\/repos\/[\w-]+\/[\w.-]+\/actions\/jobs\/[1-9]\d*\/steps\/[1-9]\d*\/logs$/.test(path))
      throw new GitHubFailure(400)
    return send({ path, method: 'GET', mutation: false, signal })
  }
  return {
    account,
    storage,
    directory,
    signal,
    lifetime,
    current,
    read: async (path, permitted) =>
      (await json({ path, method: 'GET', mutation: false }, permitted)).data,
    async readPage(path, permitted) {
      const { data, response } = await json({ path, method: 'GET', mutation: false }, permitted)
      return { data, headers: response.headers }
    },
    graphql: async (query, variables, permitted) =>
      (
        await json(
          {
            path: '/graphql',
            method: 'POST',
            body: { query, variables },
            mutation: false,
          },
          permitted,
        )
      ).data,
    write: async (method, path, body, permitted) =>
      (await json({ method, path, body, mutation: true }, permitted)).data,
    async poll(path, etag, permitted) {
      const { response, data } = await json(
        { path, method: 'GET', etag, mutation: false },
        permitted,
      )
      const interval = Number(response.headers.get('x-poll-interval'))
      const next = response.headers.get('etag')
      return {
        data,
        unchanged: response.status === 304,
        etag: next && next.length < 2048 ? next : undefined,
        interval: Number.isSafeInteger(interval) && interval > 0 ? interval : undefined,
      }
    },
    async verifyLog(path) {
      // Only ask GitHub for access. Never follow or retain the fresh signed
      // redirect when the reader already has the text.
      const response = await logRequest(path, signal)
      await discard(response)
      if (response.status !== 200 && !logLocation(response)) throw new GitHubFailure(502)
    },
    async stream(path, cancel) {
      // A reader may stay open for several minutes between user-approved
      // batches. Only time out establishing the stream, not the next scroll.
      const headers = new AbortController()
      const timer = setTimeout(() => headers.abort(), 60_000)
      timer.unref()
      const download = AbortSignal.any([lifetime, headers.signal, ...(cancel ? [cancel] : [])])
      try {
        let response = await logRequest(path, download)
        if (response.status === 302) {
          const url = logLocation(response)
          await discard(response)
          if (!url || !current() || download.aborted) throw new GitHubFailure(403)
          response = await fetch(url, {
            redirect: 'manual',
            credentials: 'omit',
            signal: download,
          }).catch(() => {
            throw new GitHubFailure(0)
          })
        }
        if (response.status !== 200 || !response.body || !current() || download.aborted) {
          await discard(response)
          throw new GitHubFailure(response.status)
        }
        return response.body
      } finally {
        clearTimeout(timer)
      }
    },
  }
}
