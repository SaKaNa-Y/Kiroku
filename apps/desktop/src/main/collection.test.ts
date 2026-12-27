import type { ImportReport, Progress } from '../shared/bridge'
import type { ParseBatch } from './collection'
import { renameSync } from 'node:fs'
import {
  copyFile,
  cp,
  link,
  mkdir,
  mkdtemp,
  readFile,
  rename,
  rm,
  stat,
  symlink,
  writeFile,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { expect, it, onTestFinished, vi } from 'vitest'
import { parseRecord } from '@kiroku/records'
import { importCollection } from './collection'
import { savedStatus } from './saved-status'
import { declaration } from '@kiroku/records'
import * as source from './source'
import { authorizeRoot, readSourceFile } from './source'
import { Workspace } from './workspace'

const examples = resolve(import.meta.dirname, '../../../../examples/records')
const parse: ParseBatch = async (batch) => batch.map((input) => parseRecord(input))
const silent = () => {}
const open = async (path: string, parser = parse, progress: (update: Progress) => void = silent) =>
  importCollection(await authorizeRoot(path), parser, new AbortController().signal, progress)

async function copy(fixture = 'records') {
  const temp = await mkdtemp(join(tmpdir(), 'kiroku-open-'))
  onTestFinished(() => rm(temp, { force: true, recursive: true }))
  const path = join(temp, 'selected')
  await cp(join(examples, fixture), path, { recursive: true })
  return path
}

it('publishes the Calendar report and one file locator per record without sending bodies or machine paths', async () => {
  const updates: Progress[] = []
  const root = await copy()
  await writeFile(join(root, 'README.md'), 'ignored marker')
  const collection = await open(root, parse, (update) => updates.push(update))
  const { view, inventory, files } = collection
  expect(view).toMatchObject({
    collection: { sourceId: 'example-workspace' },
    projects: [{ projectId: 'example-calendar', label: 'calendar', recordCount: 8 }],
    report: {
      version: 1,
      type: 'records',
      counts: { projects: 1, findings: 3, improvements: 2, explorations: 1, archive: 2 },
      diagnostics: [],
    },
  })
  expect(view.report.ignored).toContainEqual({ path: 'README.md', reason: 'not-primary' })
  expect(JSON.stringify(view)).not.toMatch(/Lost scroll position|ignored marker|recordRef/)
  expect(JSON.stringify(view)).not.toContain(root)
  const { records } = inventory.projects[0]
  expect(files.size).toBe(8)
  expect(new Set(records.map((record) => files.get(record.recordRef)?.path)).size).toBe(8)
  expect(updates).toEqual([
    { stage: 'parsing', processed: 0, total: 8 },
    { stage: 'parsing', processed: 8, total: 8 },
    { stage: 'checking' },
  ])
  expect(await readFile(join(root, 'README.md'), 'utf8')).toBe('ignored marker')
})

it('finds saved status for a mixed-case delivery link in an archived record', async () => {
  const root = await copy()
  const file = join(root, 'calendar/archive/007-last-day/record.md')
  const text = await readFile(file, 'utf8')
  const url = 'https://github.com/Example/Calendar/pull/42'
  await writeFile(file, text.replace('(#calendar-print-build-c)', `(${url}#issuecomment-123)`))
  const entry = { state: 'open', isDraft: true, observedAt: '2026-05-01T12:00:00Z' }
  await writeFile(
    join(root, 'calendar/github-status.json'),
    JSON.stringify({ schemaVersion: 1, targets: { [url.toLowerCase()]: entry } }),
  )
  const active = await open(root)
  const { projectId, records } = active.inventory.projects[0]
  const archived = records.find((record) => record.number === '007')!
  expect(await savedStatus(active, projectId, archived.recordRef)).toEqual([
    { repo: 'example/calendar', kind: 'pull_request', number: '42', ...entry },
  ])
})

it('keeps legacy IDs, the empty project, duplicate numbers and separate file identities', async () => {
  const active = await open(join(examples, 'projects/mixed'))
  expect(active.inventory.projects.map((p) => p.records.map((r) => r.number))).toEqual([
    ['001'],
    ['001'],
    [],
  ])
  expect(active.view.projects.map((project) => project.recordCount)).toEqual([1, 1, 0])
  expect(active.files.size).toBe(2)
  expect(active.view.projects[1].repositoryUrl).toBe('git@github.com:example-transit/planner.git')
  const duplicate = await open(join(examples, 'invalid/duplicate-id'))
  const issues = duplicate.view.report.diagnostics.filter((d) => d.reason === 'duplicate-id')
  expect(new Set(issues.map((d) => d.file)).size).toBe(2)
  expect(issues.every((d) => d.line && d.field === 'ID')).toBe(true)
})

it('warns once per invalid project field and omits the sensitive value from the report and labels', async () => {
  const { view } = await open(join(examples, 'projects/warnings'))
  expect(view.report.diagnostics.map((d) => d.field)).toEqual(['repositoryUrl', 'name'])
  expect(view.projects[0].label).toBe('Journey Planner')
  expect(view.projects[0]).not.toHaveProperty('repositoryUrl')
  expect(view.projects[1]).toMatchObject({
    label: 'notes',
    repositoryUrl: 'ssh://git@code.example:2222/team/apps/notes.git',
  })
  expect(JSON.stringify(view)).not.toMatch(/example-user|example-only/)
})

it.each([
  ['unknown-case', 'unknown-case', 'recurring'],
  ['unknown-predecessor', 'unknown-predecessor', 'shortcut'],
  ['missing-shared-result', 'missing-owner', 'print-layout'],
])('names the unresolved reference in %s', async (folder, reason, reference) => {
  const { view } = await open(join(examples, 'invalid', folder))
  expect(view.report.diagnostics).toContainEqual(
    expect.objectContaining({ code: 'RECORD_FIELD', reason, reference }),
  )
})

it('keeps arbitrary field values out of the import report', async () => {
  const root = await copy()
  const file = join(root, 'calendar/findings/001-duplicate-reminder/record.md')
  const text = await readFile(file, 'utf8')
  await writeFile(file, text.replace('**Assessment**', '**Assessment** `private-value`'))
  const { view } = await open(root)
  expect(view.report.diagnostics.some((d) => d.reason === 'invalid-value')).toBe(true)
  expect(JSON.stringify(view)).not.toContain('private-value')
})

it('stops on structural errors before parsing and preserves the last view until valid v1 replaces it', async () => {
  const parseBatch = vi.fn(parse)
  const workspace = new Workspace(parseBatch)
  const choose = (name: string) => async () => join(examples, name)
  const first = await workspace.open('one', choose('records'), silent)
  expect(first.status).toBe('ok')
  const previous = workspace.current
  parseBatch.mockClear()
  for (const [folder, code] of [
    ['missing-manifest', 'MISSING_DECLARATION'],
    ['unsupported-version', 'UNSUPPORTED_VERSION'],
    ['outside-project', 'INVALID_PATH'],
  ]) {
    const result = await workspace.open(folder, choose('invalid/' + folder), silent)
    expect(result).toMatchObject({
      status: 'error',
      error: { code: 'IMPORT_FAILED', report: { diagnostics: [{ code, file: 'records.json' }] } },
    })
    if (folder === 'unsupported-version')
      expect(result).toMatchObject({
        error: { report: { diagnostics: [{ declaredVersion: 2, supportedVersion: 1 }] } },
      })
    expect(workspace.current).toBe(previous)
  }
  expect(parseBatch).not.toHaveBeenCalled()
  expect(await workspace.open('cancel', async () => undefined, silent)).toEqual({
    status: 'canceled',
  })
  expect(workspace.current).toBe(previous)
  expect(await workspace.open('empty', choose('projects/empty'), silent)).toMatchObject({
    status: 'ok',
    data: { projects: [], report: { counts: { projects: 0 } } },
  })
  expect(workspace.current?.view.viewId).not.toBe(previous?.view.viewId)
})

it('rejects malformed JSON, escaped duplicate keys, invalid identifiers and path components', () => {
  const read = (text: string) =>
    declaration(text, { root: 'selected', diagnostics: [], ignored: [] })
  const json = (projects: unknown[]) =>
    JSON.stringify({ id: 'example', type: 'records', schemaVersion: 1, projects })
  expect(() => read('{/*comment*/}')).toThrow('INVALID_DECLARATION')
  expect(() => read(String.raw`{"extra":{"id":true,"i\u0064":false}}`)).toThrow('DUPLICATE_KEY')
  expect(() => read(json([{ id: ' blank ', path: 'p' }]))).toThrow('INVALID_ID')
  expect(() =>
    read(
      json([
        { id: 'p', path: 'a' },
        { id: 'p', path: 'b' },
      ]),
    ),
  ).toThrow('DUPLICATE_PROJECT')
  for (const path of [
    '/tmp',
    'a//b',
    'a/./b',
    'a/../b',
    'a/.git/b',
    '.venv',
    'x/__pycache__',
    'a#b',
    'C:drive',
    'a\\b',
    '',
  ]) {
    expect(() => read(json([{ id: 'p', path }]))).toThrow('INVALID_PATH')
  }
})

it('keeps secrets out of serializable output even for malformed URL forms', () => {
  for (const repositoryUrl of [
    'https://token@host.example/team/project',
    'ssh://token@host.example/team/project',
    'https://host.example/team/app?token',
    'git@alias:team/token',
    'https://host.example/team/app#token',
  ]) {
    const report: ImportReport = { root: 'selected', diagnostics: [], ignored: [] }
    const data = declaration(
      JSON.stringify({
        id: 'example',
        type: 'records',
        schemaVersion: 1,
        projects: [{ id: 'p', path: 'a', repositoryUrl }],
      }),
      report,
    )
    expect(report.diagnostics).toMatchObject([{ code: 'INVALID_REPOSITORY' }])
    expect(JSON.stringify({ data, report })).not.toContain('token')
  }
})

it('refuses overlap in either order before visiting record folders', async () => {
  const root = await copy()
  const manifest = join(root, 'records.json')
  const projects = [
    { id: 'a', path: 'calendar' },
    { id: 'b', path: 'calendar/findings' },
  ]
  for (const order of [projects, projects.toReversed()]) {
    await writeFile(
      manifest,
      JSON.stringify({ type: 'records', id: 'example', schemaVersion: 1, projects: order }),
    )
    await expect(open(root)).rejects.toThrow('OVERLAPPING_PROJECTS')
  }
})

it.each([
  ['records.json', 'UNREADABLE'],
  ['calendar', 'INVALID_PATH'],
  ['calendar/findings', 'UNSAFE_PATH'],
  ['calendar/findings/001-duplicate-reminder', 'UNSAFE_PATH'],
  ['calendar/findings/001-duplicate-reminder/record.md', 'UNSAFE_PATH'],
])('does not read through a redirect at %s', async (path, code) => {
  const root = await copy()
  const outside = join(root, '../outside')
  const target = join(root, path)
  await rename(target, outside)
  await symlink(outside, target)
  await expect(open(root)).rejects.toThrow(code)
})

it('rejects a root replaced since authorization and a record redirected before the next read', async () => {
  const selected = await copy()
  const root = await authorizeRoot(selected)
  const path = 'calendar/findings/001-duplicate-reminder/record.md'
  const original = join(selected, path)
  await rename(original, join(selected, '../outside'))
  await symlink(join(selected, '../outside'), original)
  await expect(readSourceFile(root, path)).rejects.toMatchObject({ code: 'EACCES' })
  await rename(selected, join(selected, '../moved'))
  await mkdir(selected)
  await writeFile(join(selected, 'records.json'), 'unexpected')
  await expect(readSourceFile(root, 'records.json')).rejects.toMatchObject({ code: 'EACCES' })
})

it('rejects a duplicated record in a batch even when the total still matches', async () => {
  const wrong: ParseBatch = async (inputs) => {
    const facts = await parse(inputs)
    facts[1] = facts[0]
    return facts
  }
  await expect(open(join(examples, 'records'), wrong)).rejects.toThrow('INCONSISTENT_INVENTORY')
})

it('retries a changed source and discards a second unstable snapshot', async () => {
  const root = await copy()
  const target = join(root, 'calendar/findings/001-duplicate-reminder/record.md')
  let edits = 0
  const edit: ParseBatch = async (inputs) => {
    await writeFile(target, '# Edited ' + ++edits)
    return parse(inputs)
  }
  await expect(open(root, edit)).rejects.toThrow('SOURCE_CHANGED')
  expect(edits).toBe(2)
  const recovered = await open(root)
  expect(
    recovered.inventory.projects[0].records.find((record) => record.number === '001')?.title,
  ).toBe('Edited 2')
})

it('accepts a hash in an actual record folder without relaxing declared project paths', async () => {
  const root = await copy()
  const folder = 'calendar/findings/001-#520'
  await rename(join(root, 'calendar/findings/001-duplicate-reminder'), join(root, folder))
  const { files, view } = await open(root)
  expect(view.report.counts?.findings).toBe(3)
  expect(Array.from(files.values()).map((f) => f.path)).toContain(folder + '/record.md')
  expect(view.report.ignored.some((entry) => entry.path === folder)).toBe(false)
})

it('rejects a fractional schema version before project access even if it rounds to 1', async () => {
  const root = await copy()
  const manifest = join(root, 'records.json')
  const text = await readFile(manifest, 'utf8')
  await writeFile(
    manifest,
    text.replace('"schemaVersion": 1', '"schemaVersion": 1.0000000000000001'),
  )
  const check = vi.spyOn(source, 'directoryChain')
  try {
    await expect(open(root)).rejects.toThrow('INVALID_DECLARATION')
    expect(check).not.toHaveBeenCalled()
  } finally {
    check.mockRestore()
  }
})

it('uses the final scan for new and removed missing record folders and skipped paths', async () => {
  const root = await copy()
  const before = join(root, 'calendar/findings/009-before')
  await mkdir(before)
  const changed = vi.fn(parse)
  changed.mockImplementationOnce(async (batch) => {
    await rename(before, join(root, 'calendar/findings/010-after'))
    await writeFile(join(root, 'README.md'), 'Generated overview')
    return parse(batch)
  })
  const imported = await open(root, changed)
  const reopened = await open(root)
  expect(imported.view.report).toEqual(reopened.view.report)
})

it('retries a directory renamed during enumeration but stops on a persistent access error', async () => {
  const root = await copy()
  const list = source.listDirectory
  let moved = false
  const spy = vi.spyOn(source, 'listDirectory').mockImplementation(async (selected, path) => {
    const entries = await list(selected, path)
    if (path === 'calendar/findings' && !moved) {
      moved = true
      await rename(join(root, path, '001-duplicate-reminder'), join(root, path, '001-moved'))
    }
    return entries
  })
  try {
    const retry = await open(root)
    expect(Array.from(retry.files.values()).some((file) => file.path.includes('001-moved'))).toBe(
      true,
    )
    spy.mockClear().mockRejectedValue(Object.assign(new Error('denied'), { code: 'EACCES' }))
    await expect(open(root)).rejects.toThrow('UNREADABLE')
    expect(spy).toHaveBeenCalledTimes(1)
  } finally {
    spy.mockRestore()
  }
})

it('identifies the selected directory by filesystem identity on case-insensitive volumes', async ({
  skip,
}) => {
  const root = await copy()
  if (!(await stat(join(root, 'Calendar')).catch(() => undefined))) return skip()
  const manifest = join(root, 'records.json')
  await writeFile(manifest, (await readFile(manifest, 'utf8')).replace('"calendar"', '"Calendar"'))
  const { view } = await open(root)
  expect(view.report.counts?.findings).toBe(3)
  expect(view.report.ignored).not.toContainEqual({ path: 'calendar', reason: 'not-primary' })
})

it('accepts uppercase HTTPS and applies GitHub path rules regardless of host case', () => {
  const report: ImportReport = { root: 'selected', diagnostics: [], ignored: [] }
  const projects = [
    { id: 'a', path: 'a', repositoryUrl: 'HTTPS://GITHUB.COM/user/repo' },
    { id: 'b', path: 'b', repositoryUrl: 'ssh://git@GitHub.com/user/repo/pull/2' },
    { id: 'c', path: 'c', repositoryUrl: 'ssh://git@Code.Example/team/apps/planner.git' },
  ]
  const data = declaration(
    JSON.stringify({ type: 'records', schemaVersion: 1, id: 's', projects }),
    report,
  )
  expect(report.diagnostics).toMatchObject([{ projectId: 'b', code: 'INVALID_REPOSITORY' }])
  expect(data.projects.map((p) => p.repositoryUrl)).toEqual([
    projects[0].repositoryUrl,
    undefined,
    projects[2].repositoryUrl,
  ])
})

it('refuses redirects in intermediate directories when listing, checking identity and reading', async () => {
  const root = await copy()
  const selected = await authorizeRoot(root)
  const directory = 'calendar/findings'
  const file = directory + '/001-duplicate-reminder/record.md'
  expect((await source.listDirectory(selected, directory)).length).toBe(3)
  const project = join(root, 'calendar')
  const outside = join(root, '../outside')
  await rename(project, outside)
  await symlink(outside, project)
  await expect(source.listDirectory(selected, directory)).rejects.toMatchObject({ code: 'EACCES' })
  await expect(source.directoryChain(selected, directory)).rejects.toMatchObject({ code: 'EACCES' })
  await expect(source.readSourceFile(selected, file)).rejects.toMatchObject({ code: 'EACCES' })
  await expect(source.listDirectory(selected, '../outside')).rejects.toMatchObject({
    code: 'EACCES',
  })
})

it('fails closed and retains the open collection if the native reader cannot load', async () => {
  const workspace = new Workspace(parse)
  const choose = async () => join(examples, 'records')
  await workspace.open('initial', choose, silent)
  const previous = workspace.current
  expect(previous).toBeDefined()
  const load = vi
    .spyOn(source, 'authorizeRoot')
    .mockRejectedValueOnce(Object.assign(new Error('private path'), { code: 'ERR_DLOPEN_FAILED' }))
  try {
    const result = await workspace.open('retry', choose, silent)
    expect(result).toMatchObject({
      error: { code: 'IMPORT_FAILED', report: { diagnostics: [{ code: 'READER_UNAVAILABLE' }] } },
    })
    expect(JSON.stringify(result)).not.toContain('private path')
    expect(workspace.current).toBe(previous)
  } finally {
    load.mockRestore()
  }
})

it.each([
  ['records.json', 'MISSING_DECLARATION'],
  ['calendar', 'INVALID_PATH'],
])('retries a missing %s only after seeing it in the first pass', async (name, code) => {
  const root = await copy()
  const path = join(root, name)
  const saved = join(root, '../saved')
  const move = vi.fn(parse).mockImplementationOnce(async (batch) => {
    await rename(path, saved)
    return parse(batch)
  })
  const result = await open(root, move, (update) => {
    if (update.stage === 'scanning') renameSync(saved, path)
  })
  expect(move).toHaveBeenCalledTimes(2)
  expect(result.view.report.counts?.findings).toBe(3)

  move.mockImplementationOnce(async (batch) => {
    await rename(path, saved)
    return parse(batch)
  })
  const progress = vi.fn()
  await expect(open(root, move, progress)).rejects.toThrow(code)
  expect(progress.mock.calls.filter(([event]) => event.stage === 'scanning')).toHaveLength(1)
  progress.mockClear()
  await expect(open(root, parse, progress)).rejects.toThrow(code)
  expect(progress).not.toHaveBeenCalled()
})

it('retries a known file if its parent temporarily becomes a regular file', async () => {
  const root = await copy()
  const parent = 'calendar/findings/001-duplicate-reminder'
  const folder = join(root, parent)
  const saved = join(root, '../saved')
  let switched = false
  const original = source.readSourceFile
  const spy = vi
    .spyOn(source, 'readSourceFile')
    .mockImplementation(async (selected, path, signal) => {
      if (switched || path !== parent + '/record.md') return original(selected, path, signal)
      switched = true
      await rename(folder, saved)
      await writeFile(folder, 'temporary')
      try {
        return await original(selected, path, signal)
      } finally {
        await rm(folder)
        await rename(saved, folder)
      }
    })
  try {
    const progress = vi.fn()
    expect((await open(root, parse, progress)).view.report.counts?.findings).toBe(3)
    expect(progress.mock.calls.filter(([event]) => event.stage === 'scanning')).toHaveLength(1)
  } finally {
    spy.mockRestore()
  }
})

it('rejects a project redirected during parsing without a retry', async () => {
  const root = await copy()
  const project = join(root, 'calendar')
  const outside = join(root, '../outside')
  const progress = vi.fn()
  await expect(
    open(
      root,
      async (batch) => {
        await rename(project, outside)
        await symlink(outside, project)
        return parse(batch)
      },
      progress,
    ),
  ).rejects.toThrow('INVALID_PATH')
  expect(progress).not.toHaveBeenCalledWith({ stage: 'scanning' })
})

it('distinguishes a declaration from a separate file whose name differs only in case', async () => {
  const root = await copy()
  const manifest = join(root, 'records.json')
  const variant = join(root, 'Records.json')
  const insensitive = await stat(variant).catch(() => undefined)
  if (insensitive) await rename(manifest, variant)
  else await writeFile(variant, 'unrelated')
  const { view } = await open(root)
  expect(view.report.ignored.some((entry) => entry.path === 'Records.json')).toBe(!insensitive)
})

it.for(['records.json', 'Records.json'])(
  'lists the other paths when %s has a hard link and a copy',
  async (name, { skip }) => {
    const root = await copy('projects/empty')
    const manifest = join(root, name)
    if (name !== 'records.json') {
      if (!(await stat(manifest).catch(() => undefined))) return skip()
      await rename(join(root, 'records.json'), manifest)
    }
    await link(manifest, join(root, 'backup.json'))
    await copyFile(manifest, join(root, 'copy.json'))
    const { view } = await open(root)
    expect(view.report.ignored).toEqual([
      { path: 'backup.json', reason: 'not-primary' },
      { path: 'copy.json', reason: 'not-primary' },
    ])
  },
)

it('keeps valid IPv6 repository addresses and hides controls, aliases and malformed hosts', () => {
  const report: ImportReport = { root: 'selected', diagnostics: [], ignored: [] }
  const valid = [
    'https://[2001:db8::1]:8443/team/apps/planner',
    'ssh://git@[2001:db8::1]:2222/team/apps/planner.git',
  ]
  const invalid = [
    'https://github.com/user/repo\0',
    'https://github.com/user/\u001frepo',
    'ssh://git@alias/team/project',
    'https://[invalid]/team/project',
  ]
  const projects = [...valid, ...invalid].map((repositoryUrl, i) => ({
    id: String(i),
    path: String(i),
    repositoryUrl,
  }))
  const result = declaration(
    JSON.stringify({ type: 'records', schemaVersion: 1, id: 's', projects }),
    report,
  )
  expect(result.projects.map((p) => p.repositoryUrl)).toEqual([
    ...valid,
    ...invalid.map(() => undefined),
  ])
  expect(report.diagnostics).toHaveLength(invalid.length)
  expect(JSON.stringify({ result, report })).not.toMatch(/github|alias|invalid/)
})

async function reader(root: string) {
  const workspace = new Workspace(parse)
  const opened = await workspace.open('read', async () => root, silent)
  if (opened.status !== 'ok') throw new Error('Fixture import failed')
  const { viewId, projects } = opened.data
  async function list(index = 0) {
    const result = await workspace.listRecords({ viewId, projectId: projects[index].projectId })
    if (result.status !== 'ok') throw new Error(result.error.code)
    return result.data
  }
  return { workspace, viewId, list }
}

it('revokes the view when the source changes while reading an introduction', async () => {
  const root = await copy()
  const { workspace, viewId } = await reader(root)
  const manifest = join(root, 'records.json')
  const original = await readFile(manifest, 'utf8')
  const read = source.readBoundedFile
  const spy = vi.spyOn(source, 'readBoundedFile').mockImplementation(async (...args) => {
    if (args[1] === 'calendar/ABOUT.md') {
      await writeFile(manifest, original.replace('example-workspace', 'replacement'))
      await writeFile(join(root, args[1]), 'Replacement introduction')
    }
    return read(...args)
  })
  try {
    expect(await workspace.refresh('refresh', viewId, silent)).toMatchObject({
      error: {
        code: 'IMPORT_FAILED',
        report: { diagnostics: [{ code: 'SOURCE_CHANGED', field: 'id' }] },
      },
    })
    expect(workspace.current).toBeUndefined()
  } finally {
    spy.mockRestore()
  }
})

it('opens introduction links only while the verified introduction is current', async () => {
  const root = await copy()
  const path = join(root, 'calendar/ABOUT.md')
  const text = 'Read [details](details.md) and [invalid](../../outside.md)'
  await writeFile(path, text)
  await writeFile(join(root, 'calendar/details.md'), '# Calendar')
  const { workspace, viewId, list } = await reader(root)
  const project = workspace.current!.view.projects[0]
  expect(project.introduction).toBe(text)
  expect(project.introductionLinks).toHaveLength(1)
  expect(await list()).toHaveLength(8)
  const link = project.introductionLinks![0]
  const request = {
    viewId,
    recordRef: link.recordRef!,
    target: { kind: 'citation' as const, citationId: link.citationId },
  }
  expect(await workspace.openEvidence(request)).toMatchObject({
    status: 'ok',
    data: { text: '# Calendar' },
  })
  await writeFile(path, 'changed')
  expect(await workspace.openEvidence(request)).toMatchObject({
    status: 'error',
    error: { code: 'STALE_VIEW' },
  })
})

it('projects current work only when requested and keeps conditional steps separate', async () => {
  const { workspace, viewId } = await reader(await copy())
  const reply = await workspace.listRecords({ viewId, projectId: 'example-calendar', work: true })
  if (reply.status !== 'ok') throw new Error(reply.error.code)
  const get = (number: string) => reply.data.find((row) => row.number === number)!.work!
  expect(get('004').now).toEqual(['Identify the pull request for each local change.'])
  expect(get('004').waiting).toEqual([expect.stringContaining('print the itinerary')])
  expect(get('004').date).toMatch(/03-17$/)
  expect(get('002').verification).toBe('—')
  expect(get('003').verification).toBe('—')
  expect(get('007').now).toEqual([])
  expect(get('005').attention.length).toBeGreaterThan(0)
})

it.each(['', 'preview-c'])('scopes work to the requested build "%s"', async (target) => {
  const root = await copy()
  const path = join(root, 'calendar/findings/002-lost-scroll-position/record.md')
  const annotated = (await readFile(path, 'utf8'))
    .replaceAll('**Check**', '**Check** `build=preview-b`')
    .replaceAll('`covers=compact`', '`covers=compact` `conditions=compact-replay`')
  await writeFile(path, target ? annotated.replace('`now`', '`now` `build=preview-c`') : annotated)
  const { workspace, viewId } = await reader(root)
  const reply = await workspace.listRecords({ viewId, projectId: 'example-calendar', work: true })
  if (reply.status !== 'ok') throw new Error(reply.error.code)
  const row = reply.data.find((record) => record.number === '002')!
  if (target) {
    expect(row.conflict).toBeFalsy()
    expect(row.work?.attention).toEqual([])
    expect(row.work?.verification).toBe('0/2 · preview-c')
  } else {
    expect(row.conflict).toBe(true)
    expect(row.work?.attention).toEqual([expect.stringContaining('compact window')])
    expect(row.work).toMatchObject({ unknown: 'target', verification: '1/2 · preview-b' })
  }
})

it('lists only summary fields and reads the exact original Markdown on demand', async () => {
  const root = await copy()
  const { workspace, viewId, list } = await reader(root)
  const rows = await list()
  expect(rows.map((row) => row.number)).toEqual([
    '008',
    '007',
    '006',
    '005',
    '004',
    '003',
    '002',
    '001',
  ])
  expect(rows[0]).toMatchObject({
    type: 'improvement',
    lifecycle: 'archived',
    archiveOutcome: 'unresolved',
  })
  expect(rows[1]).toMatchObject({
    type: 'finding',
    lifecycle: 'archived',
    archiveOutcome: 'resolved',
  })
  expect(rows.filter((row) => row.decisionPending).map((row) => row.number)).toEqual(['005'])
  const { recordRef } = rows[6]
  expect(rows[6]).toEqual({
    recordRef,
    number: '002',
    type: 'finding',
    lifecycle: 'active',
    assessment: 'confirmed',
    uuid: 'e8f47452-595f-476b-a3ee-cb134b16fcc0',
    title: 'The agenda jumps to the morning after a visit to the month view',
    decisionPending: false,
    reviewHold: true,
  })
  const path = join(root, 'calendar/findings/002-lost-scroll-position/record.md')
  const text = await readFile(path, 'utf8')
  const input = { viewId, recordRef }
  expect(await workspace.getRecord(input)).toEqual({
    status: 'ok',
    data: {
      recordRef,
      text,
      outline: expect.objectContaining({
        decisions: [
          expect.objectContaining({ id: 'restore', choice: 'selected', effective: true, line: 13 }),
        ],
      }),
      citations: expect.arrayContaining([
        expect.objectContaining({ label: 'Review note', line: 24 }),
      ]),
      diagnostics: [],
      reading: expect.objectContaining({
        cases: [
          expect.objectContaining({ reviewHold: false }),
          expect.objectContaining({ reviewHold: true }),
        ],
      }),
    },
  })
  await writeFile(path, text.replace('agenda', 'screen'))
  expect(await workspace.getRecord(input)).toEqual({
    status: 'error',
    error: { code: 'STALE_VIEW' },
  })
  await rename(path, path + '.original')
  expect(await workspace.getRecord(input)).toEqual({
    status: 'error',
    error: { code: 'RECORD_MISSING' },
  })
  await symlink(path + '.original', path)
  expect(await workspace.getRecord(input)).toEqual({
    status: 'error',
    error: { code: 'ACCESS_DENIED' },
  })
})

it('keeps both 001s and the empty project distinct, and revokes in-flight reads', async () => {
  const { workspace, viewId, list } = await reader(join(examples, 'projects/mixed'))
  const [[rail], [mobile], empty] = await Promise.all([list(), list(1), list(2)])
  expect(empty).toEqual([])
  expect(rail.number).toBe('001')
  expect(mobile.number).toBe('001')
  expect(rail.recordRef).not.toBe(mobile.recordRef)
  const read = (recordRef: string) => workspace.getRecord({ viewId, recordRef })
  expect(await read(rail.recordRef)).toMatchObject({
    data: { text: expect.stringContaining('Oak Street') },
  })
  expect(await read(mobile.recordRef)).toMatchObject({
    data: { text: expect.stringContaining('return fare') },
  })
  expect(await read(rail.uuid!)).toMatchObject({ error: { code: 'INVALID_REQUEST' } })
  expect(await workspace.listRecords({ viewId, projectId: 'Journey Planner' })).toMatchObject({
    error: { code: 'INVALID_REQUEST' },
  })
  const pending = read(rail.recordRef)
  workspace.reset()
  expect(await pending).toEqual({ status: 'error', error: { code: 'STALE_VIEW' } })
  expect(await read(mobile.recordRef)).toMatchObject({ error: { code: 'STALE_VIEW' } })
})

it('keeps duplicate UUIDs out of summaries but shows each record’s own diagnostic', async () => {
  const { workspace, viewId, list } = await reader(join(examples, 'invalid/duplicate-id'))
  const rows = await list()
  expect(rows).toHaveLength(2)
  for (const row of rows) {
    expect(row).not.toHaveProperty('uuid')
    const { recordRef } = row
    expect(await workspace.getRecord({ viewId, recordRef })).toMatchObject({
      data: {
        recordRef,
        diagnostics: [{ reason: 'duplicate-id' }],
        duplicates: [
          { record: { recordRef }, path: expect.stringMatching(/^calendar\//) },
          {
            record: { recordRef: rows.find((other) => other !== row)!.recordRef },
            path: expect.stringMatching(/^calendar\//),
          },
        ],
      },
    })
  }
})

it('keeps the last good view on failed and canceled refresh, publishing new references only on success', async () => {
  const root = await copy()
  const { workspace, viewId, list } = await reader(root)
  const { recordRef } = (await list())[6]
  const active = workspace.current
  const manifest = join(root, 'records.json')
  const original = await readFile(manifest, 'utf8')
  await writeFile(manifest, '{')
  expect(await workspace.refresh('bad', viewId, silent)).toMatchObject({
    error: { code: 'IMPORT_FAILED' },
  })
  expect(workspace.current).toBe(active)
  await writeFile(manifest, original)
  const canceled = await workspace.refresh('stop', viewId, ({ stage, importId }) => {
    if (stage === 'checking') expect(workspace.cancel(importId)).toBe(true)
  })
  expect(canceled).toMatchObject({ error: { code: 'IMPORT_CANCELED' } })
  expect(workspace.current).toBe(active)
  expect((await workspace.getRecord({ viewId, recordRef })).status).toBe('ok')
  const path = join(root, active!.files.get(recordRef)!.path)
  await writeFile(path, (await readFile(path, 'utf8')).replace('agenda', 'evening list'))
  const pending = workspace.refresh('fresh', viewId, silent)
  expect(await workspace.refresh('overlap', viewId, silent)).toMatchObject({
    error: { code: 'IMPORT_BUSY' },
  })
  expect(await workspace.open('open', async () => root, silent)).toMatchObject({
    error: { code: 'IMPORT_BUSY' },
  })
  const result = await pending
  if (result.status !== 'ok') throw new Error(result.error.code)
  expect(result.data.viewId).not.toBe(viewId)
  expect(workspace.cancel('fresh')).toBe(false)
  expect(await workspace.refresh('old', viewId, silent)).toMatchObject({
    error: { code: 'STALE_VIEW' },
  })
  expect(await workspace.getRecord({ viewId, recordRef })).toMatchObject({
    error: { code: 'STALE_VIEW' },
  })
  expect(workspace.current?.files.has(recordRef)).toBe(false)
  expect(
    workspace.current?.inventory.projects[0].records.find((item) => item.number === '002')?.title,
  ).toContain('evening list')
})

it.each(['source', 'folder', 'missing'] as const)(
  'suspends stale reads before scanning a replacement %s',
  async (scenario) => {
    const root = await copy()
    const { workspace, viewId, list } = await reader(root)
    const { recordRef } = (await list())[6]
    const record = await workspace.getRecord({ viewId, recordRef })
    if (record.status !== 'ok') throw new Error(record.error.code)
    if (scenario === 'source') {
      const manifest = join(root, 'records.json')
      await writeFile(
        manifest,
        (await readFile(manifest, 'utf8')).replace('example-workspace', 'other'),
      )
    } else {
      await rename(root, root + '-moved')
      if (scenario === 'folder') await cp(root + '-moved', root, { recursive: true })
    }
    const read = vi.spyOn(source, 'readSourceFile')
    const directories = vi.spyOn(source, 'listDirectory')
    try {
      const result = await workspace.refresh('refresh', viewId, silent)
      expect(result).toMatchObject({
        error: {
          code: 'IMPORT_FAILED',
          report: {
            diagnostics: [
              scenario === 'source'
                ? { code: 'SOURCE_CHANGED', field: 'id' }
                : { code: 'ROOT_UNAVAILABLE' },
            ],
          },
        },
      })
      expect(await workspace.getRecord({ viewId, recordRef })).toMatchObject({
        error: { code: 'STALE_VIEW' },
      })
      expect(
        await workspace.openEvidence({
          viewId,
          recordRef,
          target: { kind: 'citation', citationId: record.data.citations[0].citationId },
        }),
      ).toMatchObject({ error: { code: 'STALE_VIEW' } })
      expect(read.mock.calls.map((args) => args[1])).toEqual(
        scenario === 'source' ? ['records.json'] : [],
      )
      expect(directories).not.toHaveBeenCalled()
    } finally {
      read.mockRestore()
      directories.mockRestore()
    }
  },
)

it('revokes the old view when the source changes during the last pass', async () => {
  const root = await copy()
  const manifest = join(root, 'records.json')
  const original = await readFile(manifest, 'utf8')
  let pass = 0
  const workspace = new Workspace(async (batch) => {
    if (pass === 1) await writeFile(manifest, original + ' ')
    if (pass === 2) await writeFile(manifest, original.replace('example-workspace', 'replacement'))
    return parse(batch)
  })
  await workspace.open('first', async () => root, silent)
  const { viewId } = workspace.current!.view
  const recordRef = Array.from(workspace.current!.files.keys())[0]
  const result = await workspace.refresh('last', viewId, ({ stage }) => {
    if (stage === 'scanning') pass++
  })
  expect(pass).toBe(2)
  expect(result).toMatchObject({
    error: { report: { diagnostics: [{ code: 'SOURCE_CHANGED', field: 'id' }] } },
  })
  expect(await workspace.getRecord({ viewId, recordRef })).toMatchObject({
    error: { code: 'STALE_VIEW' },
  })
})

it('rechecks source ownership on a scan retry and never republishes after navigation', async () => {
  const root = await copy()
  const manifest = join(root, 'records.json')
  const original = await readFile(manifest, 'utf8')
  let change = false
  const workspace = new Workspace(async (batch) => {
    if (change) await writeFile(manifest, original.replace('example-workspace', 'replacement'))
    return parse(batch)
  })
  await workspace.open('first', async () => root, silent)
  change = true
  const result = await workspace.refresh('retry', workspace.current!.view.viewId, silent)
  expect(result).toMatchObject({
    error: {
      code: 'IMPORT_FAILED',
      report: { diagnostics: [{ code: 'SOURCE_CHANGED', field: 'id' }] },
    },
  })
  expect(workspace.current).toBeUndefined()

  change = false
  await workspace.open('again', async () => root, silent)
  const pending = workspace.refresh('late', workspace.current!.view.viewId, ({ stage }) => {
    if (stage === 'checking') workspace.reset()
  })
  expect(await pending).toMatchObject({ error: { code: 'IMPORT_CANCELED' } })
  expect(workspace.current).toBeUndefined()
})

it.each(['final read', 'cancel', 'worker failure', 'preview'] as const)(
  'stops reading a replaced source during %s',
  async (stage) => {
    const root = await copy()
    const path = join(root, 'records.json')
    const manifest = await readFile(path, 'utf8')
    const replace = () => writeFile(path, manifest.replace('example-workspace', 'replacement'))
    let refreshing = false
    const workspace = new Workspace(async (batch) => {
      if (refreshing && stage === 'worker failure') {
        await replace()
        throw new Error('Worker stopped')
      }
      return parse(batch)
    })
    await workspace.open('open', async () => root, silent)
    const { view, inventory } = workspace.current!
    const { recordRef } = inventory.projects[0].records.find((item) => item.number === '002')!
    const request = { viewId: view.viewId, recordRef }
    const record = await workspace.getRecord(request)
    if (record.status !== 'ok') throw new Error(record.error.code)
    const citation = record.data.citations.find((item) => item.label === 'Review note')!
    const preview = () =>
      workspace.openEvidence({
        ...request,
        target: { kind: 'citation', citationId: citation.citationId },
      })
    expect((await preview()).status).toBe('ok')
    await writeFile(join(root, citation.path), '## Review note\nReplacement text.')
    if (stage === 'cancel' || stage === 'preview') await replace()
    if (stage !== 'preview') {
      let checking = false
      let switched = false
      const read = source.readSourceFile
      const spy = vi
        .spyOn(source, 'readSourceFile')
        .mockImplementation(async (selected, file, signal) => {
          if (stage === 'final read' && checking && !switched && file.endsWith('/record.md')) {
            switched = true
            await replace()
          }
          return read(selected, file, signal)
        })
      try {
        refreshing = true
        const result = await workspace.refresh('refresh', view.viewId, (event) => {
          if (event.stage === 'checking') checking = true
          if (stage === 'cancel' && event.stage === 'scanning') workspace.cancel(event.importId)
        })
        if (stage === 'final read') expect(switched).toBe(true)
        expect(result).toMatchObject(
          stage === 'cancel'
            ? { error: { code: 'IMPORT_CANCELED' } }
            : {
                error: {
                  code: 'IMPORT_FAILED',
                  report: { diagnostics: [{ code: 'SOURCE_CHANGED', field: 'id' }] },
                },
              },
        )
        expect(workspace.current).toBeUndefined()
      } finally {
        spy.mockRestore()
      }
    }
    expect(await preview()).toMatchObject({ error: { code: 'STALE_VIEW' } })
    expect(await workspace.getRecord(request)).toMatchObject({ error: { code: 'STALE_VIEW' } })
  },
)

it.each([
  ['missing-archive', 'missing-field'],
  ['missing-delivery-link', 'missing-target'],
  ['missing-list-marker', 'missing-list-marker'],
  ['missing-result', 'missing-result'],
  ['missing-shared-result', 'missing-owner'],
  ['scope-without-advice', 'scope-without-advice'],
  ['unknown-case', 'unknown-case'],
  ['unknown-predecessor', 'unknown-predecessor'],
])('keeps %s readable and locates its diagnostic in the record', async (folder, reason) => {
  const { workspace, viewId, list } = await reader(join(examples, 'invalid', folder))
  const [row] = await list()
  const result = await workspace.getRecord({ viewId, recordRef: row.recordRef })
  if (result.status !== 'ok') throw new Error(result.error.code)
  const issue = result.data.diagnostics.find((d) => d.reason === reason)
  expect(issue?.line).toBeGreaterThan(0)
  expect(result.data.text.split('\n')[issue!.line! - 1]).toBeTruthy()
})
