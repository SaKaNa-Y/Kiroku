import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished } from 'vitest'
import { Preferences, preferenceRequest } from './preferences'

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
