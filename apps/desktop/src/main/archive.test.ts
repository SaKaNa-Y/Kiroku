import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, unlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished, vi } from 'vitest'
import { authorizeRoot } from './source'
import { archiveAfterSave, checkArchive } from './archive'
import type { SavedSession } from './sync-queue'

const url = 'https://github.com/example/calendar/pull/1'
const path = 'calendar/findings/001-day'
const moved = 'calendar/archive/001-day'
async function setup(about = '[Day](findings/001-day/record.md)') {
  const dir = await mkdtemp(join(tmpdir(), 'calendar-archive-'))
  onTestFinished(() => rm(dir, { recursive: true, force: true }))
  const git = (...args: string[]) =>
    execFileSync('/usr/bin/git', args, {
      cwd: dir,
      encoding: 'utf8',
      env: { PATH: '/usr/bin:/bin', GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' },
    }).trim()
  git('init', '-q')
  git('config', 'user.name', 'Calendar')
  git('config', 'user.email', 'calendar@example.test')
  const root = await authorizeRoot(dir)
  const write = (path: string, text: string | Buffer) => writeFile(join(dir, path), text)
  await mkdir(join(dir, path), { recursive: true })
  await write(
    'records.json',
    JSON.stringify({
      type: 'records',
      schemaVersion: 1,
      id: 'sample',
      projects: [{ id: 'calendar', path: 'calendar' }],
    }),
  )
  await write('calendar/ABOUT.md', about)
  const id = crypto.randomUUID()
  const sha = 'b'.repeat(40)
  const entry = {
    state: 'merged' as const,
    mergedAt: '2026-03-01T12:00:00Z',
    observedAt: '2026-03-01T12:01:00Z',
    mergeCommit: sha,
  }
  await write(
    path + '/record.md',
    [
      '# Calendar',
      '## Current summary',
      '- **ID** `' + id + '`',
      '- **Assessment** `confirmed` Date is clipped.',
      '- **Delivery** `fix` `external` [Change](' + url + ').',
      '## 2026-03-01',
      '- **Decision** `selected` `id=display` Show the date.',
      '  - **Case** `day` Show the day.',
      '### `integrated` `for=display` [commit](https://github.com/example/calendar/commit/' +
        sha +
        ')',
      '- **Check** Show all dates.',
      '  - `passed` `covers=day`',
      '',
      '![Proof](proof.png)',
    ].join('\n'),
  )
  await write(path + '/proof.png', Buffer.from([0, 255, 31]))
  await write(
    'calendar/github-status.json',
    JSON.stringify({ schemaVersion: 1, targets: { [url]: entry } }),
  )
  git('add', '.')
  git('commit', '-qm', 'Save status')
  await write('note', 'staged')
  git('add', 'note')
  await write('note', 'pending')
  const session: SavedSession = {
    ...root,
    sourceId: 'sample',
    connection: 'id',
    account: 'calendar',
    generation: 'g',
    confirmed: true,
    attempts: 0,
    manual: true,
    observations: { [url]: { entry, visibility: 'public' } },
    state: {
      stage: 'saving',
      pending: 0,
      folder: dir,
      grants: {
        managed: true,
        read: true,
        write: true,
        commit: true,
        archive: true,
        frequency: 'off',
        privateSources: [],
      },
    },
  }
  const revision = git('rev-parse', 'HEAD')
  const journal = vi.fn()
  const branch = git('symbolic-ref', 'HEAD')
  const run = (authorize = async () => {}) =>
    archiveAfterSave(session, revision, branch, [url], authorize, journal)
  return { run, git, write, session, journal, id, dir }
}

// Replanning and recovery run several Git transactions against the same repository.
it('replans an archive when HEAD advances at lock acquisition', async () => {
  const { run, git, journal, id } = await setup()
  let checks = 0
  const result = await run(async () => {
    if (++checks === 2) git('commit', '--allow-empty', '--only', '-qm', 'advance')
  })
  expect(result?.commit).toBe(git('rev-parse', 'HEAD'))
  expect(git('log', '-1', '--format=%s', 'HEAD^')).toBe('advance')
  expect(git('show', 'HEAD:' + moved + '/record.md')).toContain(id)
  expect(journal).toHaveBeenCalledOnce()
  expect(git('status', '--porcelain')).toBe('AM note')
}, 15000)

it('moves verified evidence with its binary attachment in one separate commit', async () => {
  const { run, git, session, journal, id, dir } = await setup()
  expect(await run()).toMatchObject({ count: 1, commit: git('rev-parse', 'HEAD') })
  expect(journal).toHaveBeenCalledOnce()
  expect(await checkArchive(session, async () => {})).toBe(true)
  expect(session.archivePlan?.commit).toBe(git('rev-parse', 'HEAD'))
  expect(git('rev-list', '--count', 'HEAD')).toBe('2')
  expect(git('show', 'HEAD:' + moved + '/record.md')).toContain(id)
  expect(git('show', 'HEAD:' + moved + '/record.md')).toContain('**Archive**')
  expect(git('show', 'HEAD:calendar/ABOUT.md')).toContain('archive/001-day')
  expect(await readFile(join(dir, moved, 'proof.png'))).toEqual(Buffer.from([0, 255, 31]))
  expect(git('show', ':note')).toBe('staged')
  expect(git('status', '--porcelain')).toBe('AM note')
  expect(await run()).toBeUndefined()
})

it('preserves Markdown link text when retrying and verifying an archive', async () => {
  const before = '[Day](findings/001&#45;day/record.md?x=1&amp;y=2 "findings/001-day/record.md")'
  const after = '[Day](archive/001-day/record.md?x=1&amp;y=2 "findings/001-day/record.md")'
  const { run, git, session, journal, dir } = await setup(before)
  const inspect = () => checkArchive(JSON.parse(JSON.stringify(session)), async () => {})
  journal.mockImplementationOnce(() => {
    throw new Error('interrupted')
  })
  await expect(run()).rejects.toThrow('interrupted')
  expect(await inspect()).toBe(false)
  expect(await readFile(join(dir, 'calendar/ABOUT.md'), 'utf8')).toBe(before)

  await run()
  expect(git('show', 'HEAD:calendar/ABOUT.md')).toBe(after)
  expect(await readFile(join(dir, 'calendar/ABOUT.md'), 'utf8')).toBe(after)
  expect(await inspect()).toBe(true)
  expect(await inspect()).toBe(true)
  expect(git('rev-list', '--count', 'HEAD')).toBe('2')
  expect(git('status', '--porcelain')).toBe('AM note')
}, 15000)

it('checks the original attachment when an archive stops before the move', async () => {
  const { run, session, journal, write, git } = await setup()
  journal.mockImplementationOnce(() => {
    throw new Error('interrupted')
  })
  await expect(run()).rejects.toThrow('interrupted')
  const inspect = () => checkArchive(session, async () => {})
  expect(await inspect()).toBe(false)

  await write(path + '/proof.png', Buffer.from([0, 254, 31]))
  await expect(inspect()).rejects.toThrow()
  expect(git('rev-list', '--count', 'HEAD')).toBe('1')
  expect(git('show', ':note')).toBe('staged')
})

it('keeps an untracked edit and the status commit when archive is unsafe', async () => {
  const { run, git, write, journal } = await setup()
  await write(path + '/working.md', 'draft')
  await expect(run()).rejects.toThrow()
  expect(journal).not.toHaveBeenCalled()
  expect(git('rev-list', '--count', 'HEAD')).toBe('1')
})
it('requires a separate grant and excludes private observations', async () => {
  const { run, session, git } = await setup()
  session.state.grants.archive = false
  await expect(run()).rejects.toThrow()
  session.state.grants.archive = true
  session.observations[url].visibility = 'private'
  expect(await run()).toBeUndefined()
  expect(git('rev-list', '--count', 'HEAD')).toBe('1')
})

it('rejects another branch at the same status commit', async () => {
  const { git, run, journal } = await setup()
  git('checkout', '-qb', 'other')
  await expect(run()).rejects.toThrow('archive-stale')
  expect(journal).not.toHaveBeenCalled()
})

it('reevaluates the original records after an unrelated commit on the same branch', async () => {
  const { git, run, write } = await setup()
  await write('another', 'text')
  git('add', 'another')
  git('commit', '-qm', 'More work', '--', 'another')
  await write('another', 'editing')
  expect(await run()).toMatchObject({ count: 1 })
  expect(git('status', '--porcelain')).toContain('M another')
})

for (const directory of [path, moved]) {
  it('blocks an index-only attachment under ' + directory + ' before moving files', async () => {
    const { git, run, journal, write, dir } = await setup()
    const file = directory + '/notes.md'
    if (directory === moved) await mkdir(join(dir, moved), { recursive: true })
    await write(file, 'draft')
    git('add', file)
    if (directory === moved) await rm(join(dir, moved), { recursive: true })
    else await unlink(join(dir, file))
    await expect(run()).rejects.toThrow('pending Git edits')
    expect(journal).not.toHaveBeenCalled()
    expect(git('show', ':' + file)).toBe('draft')
    expect(git('rev-list', '--count', 'HEAD')).toBe('1')
  })
}

it('names the case without a pass on the merge commit', async () => {
  const { git, run, session, write } = await setup()
  const file = path + '/record.md'
  await write(file, git('show', 'HEAD:' + file).replace('b'.repeat(40), 'a'.repeat(40)))
  git('commit', '-qm', 'Change the tested commit', '--', file)
  const revision = git('rev-parse', 'HEAD')
  await archiveAfterSave(
    session,
    revision,
    git('symbolic-ref', 'HEAD'),
    [url],
    async () => {},
    vi.fn(),
  )
  expect(session.state.archiveNotes).toEqual([
    { path: file, reason: 'cases', cases: ['display/day'] },
  ])
  expect(git('rev-parse', 'HEAD')).toBe(revision)
  expect(await run()).toBeUndefined()
})

it('stops before moving a record when an untracked draft occupies a new overview', async () => {
  const { run, write, journal, dir } = await setup()
  await write('README.md', 'draft')
  await expect(run()).rejects.toThrow()
  expect(journal).not.toHaveBeenCalled()
  expect(await readFile(join(dir, 'README.md'), 'utf8')).toBe('draft')
  expect(await readFile(join(dir, path, 'record.md'), 'utf8')).not.toContain('**Archive**')
})

it('requires fresh evidence only while the original record remains active', async () => {
  const { run, session, git, journal } = await setup()
  session.observations = {}
  await expect(run()).rejects.toThrow('archive-unverified')
  git('rm', '-qr', path)
  git('commit', '-qm', 'Remove the record', '--', path)
  expect(await run()).toBeUndefined()
  expect(journal).not.toHaveBeenCalled()
})

it('counts duplicate attachments toward 64 MiB and recovers a larger archive', async () => {
  const { run, git, journal, write, dir, session } = await setup()
  const limit = 64 * 1024 * 1024
  const treeBytes = () =>
    git('ls-tree', '-r', '--format=%(objectsize)', 'HEAD')
      .split('\n')
      .reduce((total, size) => total + Number(size), 0)
  const proof = await readFile(join(dir, path, 'proof.png'))
  await write(path + '/copy.png', proof)
  await write(path + '/padding.bin', Buffer.alloc(limit - treeBytes() - proof.length))
  await write(path + '/extra.bin', 'x')
  git('add', '--', path)
  git('commit', '--only', '-qm', 'Exceed the limit by one byte', '--', path)
  const before = git('rev-parse', 'HEAD')
  await expect(run()).rejects.toThrow('conflict')
  expect(journal).not.toHaveBeenCalled()
  expect(git('rev-parse', 'HEAD')).toBe(before)

  git('rm', '-q', '--', path + '/extra.bin')
  git('commit', '--only', '-qm', 'Fit the archive limit exactly', '--', path)
  expect(treeBytes()).toBe(limit)
  expect(await run()).toMatchObject({ count: 1 })
  expect(journal).toHaveBeenCalledOnce()

  const archived = git('rev-parse', 'HEAD')
  expect(treeBytes()).toBeGreaterThan(limit)
  expect(await checkArchive(session, async () => {})).toBe(true)
  expect(git('rev-parse', 'HEAD')).toBe(archived)
  for (const file of ['proof.png', 'copy.png'])
    expect(await readFile(join(dir, moved, file))).toEqual(proof)
  expect(git('status', '--porcelain')).toBe('AM note')
}, 15000)

it('writes only the verified reuse from the Calendar example and preserves its archive on recovery', async () => {
  const { session, git, journal, write } = await setup()
  const markdown = await readFile(
    new URL('../../../../examples/records/archive-reuse.md', import.meta.url),
    'utf8',
  )
  const sample = markdown.split('````markdown\n')[1].split('````')[0]
  const sameTree = vi.fn(async () => false)
  const run = async (text: string) => {
    await write(path + '/record.md', text)
    git('commit', '--only', '--allow-empty', '-qm', 'Save reuse evidence', path + '/record.md')
    return archiveAfterSave(
      session,
      git('rev-parse', 'HEAD'),
      git('symbolic-ref', 'HEAD'),
      [url],
      async () => {},
      journal,
      sameTree,
    )
  }
  for (const changed of [
    sample.replace('"target": "local:b"', '"target": "local:c"'),
    sample.replace('"mergeCommit": "b', '"mergeCommit": "e'),
    sample.replace('id=original', 'id=other'),
    sample
      .replace('covers=month', 'covers=day,month')
      .replace('`passed` `covers=day,month`', '`failed` `covers=day,month`'),
    sample.replace('## Compare', '## Missing'),
    sample.replace('## Compare', '## Compare\n\n## Compare!'),
    sample.replace(/The assessor compared.+/, ''),
    sample.replace('"evidence": "compare"', '"evidence": "missing"'),
    sample.replace(', "evidence": "compare"', ''),
    sample.replace('(#compare)', '(#unrelated)'),
    sample.replace('## Reuse evidence', '## No evidence'),
  ])
    expect(await run(changed)).toBeUndefined()
  expect(sameTree).not.toHaveBeenCalled()
  expect(await run(sample)).toBeUndefined()
  expect(sameTree).toHaveBeenCalledWith(url, 'a'.repeat(40), 'b'.repeat(40))
  expect(journal).not.toHaveBeenCalled()
  sameTree.mockResolvedValue(true)
  expect(await run(sample)).toMatchObject({ count: 1 })
  const saved = git('show', 'HEAD:' + moved + '/record.md')
  expect(saved).toContain('[Archive evidence](#archive-evidence)')
  const used = JSON.parse(saved.split('## Archive evidence\n\n```json\n')[1].split('```')[0])
  expect(used.reused).toMatchObject([
    {
      decisionId: 'display',
      caseId: 'day',
      from: 'original',
      merge: { delivery: url, mergeCommit: 'b'.repeat(40) },
    },
  ])
  expect(await checkArchive(session, async () => {})).toBe(true)
  expect(git('status', '--porcelain')).toBe('AM note')
}, 20000)
