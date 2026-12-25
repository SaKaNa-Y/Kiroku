import type { WebContents } from 'electron'
import { Diagnostics } from './diagnostics'
import { registerPreferences } from './preference-ipc'
import * as atomic from 'write-file-atomic'
import { mkdtemp, readFile, symlink, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi, onTestFinished } from 'vitest'
import { Preferences, preferenceRequest } from './preferences'

vi.mock('write-file-atomic', { spy: true })

async function setup() {
  const profile = await mkdtemp(join(tmpdir(), 'kiroku-preferences-'))
  onTestFinished(() => rm(profile, { recursive: true, force: true }))
  const store = new Preferences(profile)
  const path = join(profile, 'workspace', 'preferences.json')
  await store.run({ kind: 'read' })
  return { store, path, profile }
}

it('merges queued language and appearance changes and loads them in a new session', async () => {
  const { store, path, profile } = await setup()
  const revisions: number[] = []
  store.subscribe(({ revision }) => revisions.push(revision))
  const language = store.run({ kind: 'set', language: 'zh-Hans' })
  const appearance = store.run({ kind: 'set', appearance: 'dark' })
  await store.drain()
  expect(revisions).toEqual([(await language).revision, (await appearance).revision])
  const values = { language: 'zh-Hans', appearance: 'dark' }
  expect(JSON.parse(await readFile(path, 'utf8'))).toEqual({ version: 1, ...values })
  expect((await new Preferences(profile).run({ kind: 'read' })).values).toEqual(values)
})

it('refuses an unknown schema and requests with unrelated fields', async () => {
  const { store, path } = await setup()
  const text = '{"version":2,"extra":true}'
  await writeFile(path, text)
  expect((await store.run({ kind: 'set', language: 'en' })).problem).toBe('newer')
  expect(await readFile(path, 'utf8')).toBe(text)
  expect(preferenceRequest.safeParse({ kind: 'set', language: 'en', layout: {} }).success).toBe(
    false,
  )
  expect(preferenceRequest.safeParse({ kind: 'set', appearance: 'unspecified' }).success).toBe(
    false,
  )
})

it('resets only confirmed damage and protects a replacement or inaccessible path', async () => {
  const { store, path } = await setup()
  const other = join(path, '..', 'connections.json')
  await writeFile(other, 'workspace marker')
  await writeFile(path, 'not json')
  expect((await store.run({ kind: 'read' })).problem).toBe('damaged')
  expect((await store.run({ kind: 'set', appearance: 'dark' })).problem).toBe('damaged')
  expect(await readFile(path, 'utf8')).toBe('not json')
  await writeFile(path, '{"version":4}')
  expect((await store.run({ kind: 'reset' })).problem).toBe('newer')
  expect(await readFile(path, 'utf8')).toBe('{"version":4}')
  await writeFile(path, '{')
  await store.run({ kind: 'read' })
  expect((await store.run({ kind: 'reset' })).problem).toBeUndefined()
  expect(JSON.parse(await readFile(path, 'utf8'))).toEqual({
    version: 1,
    language: 'system',
    appearance: 'system',
  })
  await rm(path)
  await symlink(other, path)
  expect((await store.run({ kind: 'reset' })).problem).toBe('denied')
  expect(await readFile(other, 'utf8')).toBe('workspace marker')
})

it('keeps confirmed preferences on repeated write failures and supports retry', async () => {
  const { store, path } = await setup()
  await store.run({ kind: 'set', language: 'zh-Hans' })
  const change = { kind: 'set', appearance: 'dark' } as const
  const write = vi.mocked(atomic.default)
  try {
    write
      .mockRejectedValueOnce(new Error('test path'))
      .mockRejectedValueOnce(new Error('test path'))
    for (let i = 0; i < 2; i++) {
      const failed = await store.run(change)
      expect(failed).toMatchObject({
        problem: 'write',
        retry: change,
        values: { language: 'zh-Hans', appearance: 'system' },
      })
      expect(await store.run({ kind: 'read' })).toMatchObject({ problem: 'write', retry: change })
      expect(JSON.parse(await readFile(path, 'utf8')).appearance).toBe('system')
    }
    expect((await store.run(change)).values).toEqual({ language: 'zh-Hans', appearance: 'dark' })
  } finally {
    write.mockReset()
  }
})

it('keeps notification failures in main for both Settings requests', async () => {
  const { store } = await setup()
  const mainFrame = {
    url: 'file:///test',
    send() {
      throw new Error('private fixture path')
    },
  }
  const handle = vi.fn()
  const contents = {
    mainFrame,
    isDestroyed: () => false,
    once: vi.fn(),
    ipc: { handle },
  } as unknown as WebContents
  registerPreferences(contents, mainFrame.url, store)
  new Diagnostics('test').register(contents, mainFrame.url)
  const event = { sender: contents, senderFrame: mainFrame }
  const failure = { status: 'error', error: { code: 'INTERNAL' } }
  expect(await handle.mock.calls[0][1](event, { kind: 'read' })).toEqual(failure)
  expect(await handle.mock.calls[1][1](event, { action: 'clear' })).toEqual(failure)
})
