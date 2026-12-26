import { mkdtemp, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished, vi } from 'vitest'
import { AvatarCache } from './avatar'

const owner = { id: 7, avatarUrl: 'https://avatars.githubusercontent.com/u/7?v=4' }
const png =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='
const image = 'data:image/png;base64,' + png

async function setup() {
  const dir = await mkdtemp(join(tmpdir(), 'kiroku-avatar-'))
  const fetch = vi.fn<typeof globalThis.fetch>(
    async () =>
      new Response(Buffer.from(png, 'base64'), {
        headers: { 'content-type': 'image/png', etag: '"v1"' },
      }),
  )
  vi.stubGlobal('fetch', fetch)
  onTestFinished(async () => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
    await rm(dir, { recursive: true, force: true })
  })
  return { dir, fetch, cache: new AvatarCache(dir) }
}

it('restores a remembered image and conditionally checks it after a day or on demand', async () => {
  const { dir, cache, fetch } = await setup()
  const now = vi.spyOn(Date, 'now').mockReturnValue(0)
  expect(await cache.get(owner, 'refresh')).toBe(image)
  const [url, options] = fetch.mock.calls[0]
  expect(url).toBe(owner.avatarUrl)
  expect(options).toMatchObject({ credentials: 'omit', redirect: 'error' })
  expect([...new Headers(options?.headers)]).toEqual([])
  const restart = new AvatarCache(dir)
  now.mockReturnValue(86_399_999)
  expect(await restart.get(owner, 'refresh')).toBe(image)
  now.mockReturnValue(86_400_000)
  expect(await restart.get(owner, 'cached')).toBe(image)
  expect(fetch).toHaveBeenCalledTimes(1)
  fetch.mockResolvedValueOnce(new Response(null, { status: 304 }))
  expect(await restart.get(owner, 'refresh')).toBe(image)
  expect(new Headers(fetch.mock.calls[1][1]?.headers).get('if-none-match')).toBe('"v1"')
  await restart.get(owner, 'refresh')
  expect(fetch).toHaveBeenCalledTimes(2)
  await restart.get(owner, 'manual')
  expect(fetch).toHaveBeenCalledTimes(3)
  await restart.clear()
  expect(await readdir(dir)).toEqual([])
})

it('isolates session images, refuses unrelated URLs and discards a late download on sign-out', async () => {
  const { dir, cache, fetch } = await setup()
  for (const avatarUrl of [
    'http://avatars.githubusercontent.com/u/7',
    'https://avatars.githubusercontent.com.example.org/u/7',
    'https://me@avatars.githubusercontent.com/u/7',
    'https://avatars.githubusercontent.com/u/70',
    'https://avatars.githubusercontent.com/u/7?token=sentinel',
  ])
    expect(await cache.get({ ...owner, avatarUrl }, 'refresh')).toBeUndefined()
  expect(fetch).not.toHaveBeenCalled()
  const session = { ...owner, sessionOnly: true }
  expect(await cache.get(session, 'refresh')).toBe(image)
  expect(await cache.get(session, 'cached')).toBe(image)
  expect(await cache.get({ ...session, id: 8 }, 'cached')).toBeUndefined()
  expect(await readdir(dir)).toEqual([])
  await cache.clear()
  expect(await cache.get(session, 'cached')).toBeUndefined()
  let start!: () => void
  const started = new Promise<void>((done) => {
    start = done
  })
  let finish!: (response: Response) => void
  const reply = new Promise<Response>((done) => {
    finish = done
  })
  fetch.mockImplementationOnce(() => {
    start()
    return reply
  })
  const pending = cache.get(owner, 'refresh')
  await started
  await cache.clear()
  expect(fetch.mock.calls[1][1]?.signal?.aborted).toBe(true)
  finish(new Response(Buffer.from(png, 'base64'), { headers: { 'content-type': 'image/png' } }))
  expect(await pending).toBeUndefined()
  expect(await readdir(dir)).toEqual([])
})

it('keeps the last good avatar on changed URLs with unsafe, oversized or unavailable content', async () => {
  const { cache, fetch } = await setup()
  await cache.get(owner, 'refresh')
  const changed = { ...owner, avatarUrl: 'https://avatars.githubusercontent.com/u/7?v=5' }
  const headers = { 'content-type': 'image/png' }
  fetch
    .mockResolvedValueOnce(new Response('<svg/>', { headers: { 'content-type': 'image/svg+xml' } }))
    .mockResolvedValueOnce(new Response('invalid', { headers }))
    .mockResolvedValueOnce(new Response(new Uint8Array(2 * 1024 * 1024 + 1), { headers }))
    .mockRejectedValueOnce(new Error('offline'))
  for (let i = 0; i < 4; i++) {
    expect(await cache.get(changed, 'refresh')).toBe(image)
    expect([...new Headers(fetch.mock.calls[i + 1][1]?.headers)]).toEqual([])
  }
  expect(await cache.get(owner, 'cached')).toBe(image)
})
