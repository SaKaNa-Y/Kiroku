import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished, vi } from 'vitest'
import { authorizeRoot } from './source'
import type { SavedSession } from './sync-queue'
import { reconcile } from './sync-recovery'

const allow = async () => {}
const status = 'calendar/github-status.json'
const overview = 'README.md'

async function fixture() {
  const dir = await mkdtemp(join(tmpdir(), 'kiroku-recovery-'))
  onTestFinished(() => rm(dir, { recursive: true, force: true }))
  const root = await authorizeRoot(dir)
  const write = (path: string, text: string) => writeFile(join(dir, path), text)
  const git = (...args: string[]) =>
    execFileSync('/usr/bin/git', args, {
      cwd: dir,
      encoding: 'utf8',
      env: { PATH: '/usr/bin:/bin', GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' },
    }).trim()
  git('init', '-q')
  git('config', 'user.name', 'Calendar')
  git('config', 'user.email', 'calendar@example.test')
  await write(
    'records.json',
    JSON.stringify({
      type: 'records',
      schemaVersion: 1,
      id: 'sample',
      projects: [{ id: 'app', path: 'calendar' }],
    }),
  )
  await mkdir(join(dir, 'calendar'))
  await write('calendar/ABOUT.md', 'Calendar')
  await write(overview, 'old')
  git('add', '.')
  git('commit', '-qm', 'initial')
  const session: SavedSession = {
    ...root,
    connection: 'local',
    account: 'test',
    sourceId: 'sample',
    generation: 'one',
    attempts: 0,
    observations: {},
    manual: true,
    confirmed: true,
    state: {
      folder: 'sample',
      stage: 'saving',
      pending: 1,
      grants: {
        managed: true,
        read: true,
        write: true,
        commit: false,
        frequency: 'off',
        privateSources: [],
      },
    },
    pending: {
      branch: git('symbolic-ref', 'HEAD'),
      head: git('rev-parse', 'HEAD'),
      changes: [
        { path: status, before: null, after: '{}', projectId: 'app', targets: [] },
        { path: overview, before: 'old', after: 'new', projectId: '', targets: [] },
      ],
    },
  }
  return { dir, write, git, session }
}

it('retries only intact batches and never replays a partial write', async () => {
  const { dir, git, write, session } = await fixture()
  expect(await reconcile(session, allow)).toBe('retry')
  git('checkout', '-qb', 'other')
  expect(await reconcile(session, allow)).toBe('blocked')
  git('checkout', '-q', '-')
  await write(status, '{}')
  expect(await reconcile(session, allow)).toBe('blocked')
  expect(await readFile(join(dir, overview), 'utf8')).toBe('old')
  await write(overview, 'new')
  expect(await reconcile(session, allow)).toBe('completed')
  const revoke = vi
    .fn(allow)
    .mockResolvedValueOnce(undefined)
    .mockRejectedValueOnce(new Error('revoked'))
  expect(await reconcile(session, revoke)).toBe('blocked')
  await write('records.json', 'edited')
  expect(await reconcile(session, allow)).toBe('blocked')
})

it('requires the expected commit, clean output entries and no outstanding index lock', async () => {
  const { dir, write, git, session } = await fixture()
  session.state.grants.commit = true
  session.pending!.commit = ''
  expect(await reconcile(session, allow)).toBe('blocked')
  session.pending!.commit = 'a'.repeat(40)
  expect(await reconcile(session, allow)).toBe('retry')
  await write(status, '{}')
  await write(overview, 'new')
  expect(await reconcile(session, allow)).toBe('blocked')
  git('add', '.')
  git('commit', '-qm', 'snapshot')
  expect(await reconcile(session, allow)).toBe('blocked')
  session.pending!.commit = git('rev-parse', 'HEAD')
  await write('note', 'staged')
  git('add', 'note')
  await write('note', 'draft')
  expect(await reconcile(session, allow)).toBe('completed')
  expect(git('show', ':note')).toBe('staged')
  expect(await readFile(join(dir, 'note'), 'utf8')).toBe('draft')
  await write('.git/index.lock', 'other writer')
  expect(await reconcile(session, allow)).toBe('blocked')
  expect(await readFile(join(dir, '.git/index.lock'), 'utf8')).toBe('other writer')
  await rm(join(dir, '.git/index.lock'))
  git('restore', '--source=HEAD^', '--staged', overview)
  expect(await reconcile(session, allow)).toBe('blocked')
  expect(git('show', ':README.md')).toBe('old')
})

it('rejects an unexpected extra change in the saved commit', async () => {
  const { write, git, session } = await fixture()
  await write(status, '{}')
  await write(overview, 'new')
  await write('extra', 'draft')
  git('add', '.')
  git('commit', '-qm', 'other')
  session.state.grants.commit = true
  session.pending!.commit = git('rev-parse', 'HEAD')
  expect(await reconcile(session, allow)).toBe('blocked')
})

it('rebuilds only untouched batches after an unrelated commit on the original branch', async () => {
  const { write, git, session } = await fixture()
  await write('note', 'independent')
  git('add', 'note')
  git('commit', '-qm', 'note')
  expect(await reconcile(session, allow)).toBe('retry')
  await write(status, '{}')
  await write(overview, 'new')
  expect(await reconcile(session, allow)).toBe('blocked')
  git('add', '.')
  git('commit', '-qm', 'other save')
  git('revert', '--no-edit', 'HEAD')
  expect(await reconcile(session, allow)).toBe('blocked')
})
