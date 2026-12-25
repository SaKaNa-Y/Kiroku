import { cp, mkdtemp, rename, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { expect, it, onTestFinished } from 'vitest'
import { parseRecord } from '../shared/records/parser'
import { findHeading } from '../shared/records/heading'
import { evidenceDirectory } from './evidence'
import { Workspace } from './workspace'

const calendar = resolve(import.meta.dirname, '../../../../examples/records/records')
const owner = 'calendar/findings/002-lost-scroll-position/record.md'

async function setup() {
  const root = await mkdtemp(join(tmpdir(), 'kiroku-evidence-'))
  onTestFinished(() => rm(root, { recursive: true, force: true }))
  await cp(calendar, root, { recursive: true })
  const workspace = new Workspace(async (batch) => batch.map((input) => parseRecord(input)))
  await workspace.open(
    'calendar',
    async () => root,
    () => {},
  )
  const { view, inventory } = workspace.current!
  async function record(number: string) {
    const recordRef = inventory.projects[0].records.find(
      (item) => item.number === number,
    )!.recordRef
    const request = { viewId: view.viewId, recordRef }
    const reply = await workspace.getRecord(request)
    if (reply.status !== 'ok') throw new Error(reply.error.code)
    return { request, detail: reply.data }
  }
  const { request, detail } = await record('002')
  const note = detail.citations.find((item) => item.label === 'Review note')!
  const target = { kind: 'citation', citationId: note.citationId } as const
  const preview = () => workspace.openEvidence({ ...request, target })
  return {
    root,
    workspace,
    record,
    request,
    detail,
    note,
    preview,
    path: join(root, note.path),
    target,
  }
}

it('opens the disposition and both checks by exact occurrence in the verified record', async () => {
  const { workspace, request, detail, note, record } = await setup()
  expect(detail.text.slice(note.start, note.end)).toBe(
    '[Review note](attachments/scroll-replay.md#review-note)',
  )
  expect((await record('002')).detail.citations).toEqual(detail.citations)
  const [failure, retry] = detail.reading.cases[1].attempts
  expect(failure.dispositions[0].citationIds).toEqual([note.citationId])
  for (const [citationId, title] of [
    [failure.citationIds![0], 'First run'],
    [retry.citationIds![0], 'Compact retry'],
    [note.citationId, 'Review note'],
  ]) {
    const reply = await workspace.openEvidence({
      ...request,
      target: { kind: 'citation', citationId },
    })
    if (reply.status !== 'ok' || reply.data.kind !== 'markdown')
      throw new Error('Expected Markdown')
    const { text, heading } = reply.data
    expect(text.slice(heading!.start, heading!.end)).toBe('## ' + title)
    expect(text).toContain('## First run')
    expect(text).toContain('## Compact retry')
  }
})

it('scopes identical destinations to their own record, file and view', async () => {
  const { workspace, target, note, record, preview } = await setup()
  const { request, detail } = await record('004')
  const [a, b] = detail.citations.filter((item) => item.fragment === 'printed-itinerary')
  expect(a.fileId).toBe(b.fileId)
  expect(a.citationId).not.toBe(b.citationId)
  const file = { kind: 'file', fileId: a.fileId } as const
  expect(
    await workspace.openEvidence({ ...request, target: { ...file, atCitationId: b.citationId } }),
  ).toMatchObject({ status: 'ok', data: { heading: { line: expect.any(Number) } } })
  for (const wrong of [target, { ...file, atCitationId: note.citationId }])
    expect(await workspace.openEvidence({ ...request, target: wrong })).toMatchObject({
      error: { code: 'INVALID_REQUEST' },
    })
  const pending = preview()
  workspace.reset()
  expect(await pending).toMatchObject({ error: { code: 'STALE_VIEW' } })
})

it('rejects stale owners and distinguishes absent headings, absent files and denied symlinks', async () => {
  const { root, workspace, note, request, preview, path } = await setup()
  await writeFile(path, '# Other')
  expect(await preview()).toMatchObject({ error: { code: 'PASSAGE_NOT_FOUND' } })
  expect(
    await workspace.openEvidence({ ...request, target: { kind: 'file', fileId: note.fileId } }),
  ).toMatchObject({ data: { text: '# Other' } })
  await rename(path, path + '.saved')
  expect(await preview()).toMatchObject({ error: { code: 'EVIDENCE_MISSING' } })
  await symlink(path + '.saved', path)
  expect(await preview()).toEqual({ status: 'error', error: { code: 'ACCESS_DENIED' } })
  await writeFile(join(root, owner), 'changed')
  expect(await preview()).toMatchObject({ error: { code: 'STALE_VIEW' } })
})

it('limits bytes before decoding and never treats source fallback as a missing passage', async () => {
  const { preview, path } = await setup()
  for (const [content, expected] of [
    ['## Review note\n'.padEnd(65536), { kind: 'markdown' }],
    ['x'.repeat(65537), { kind: 'source' }],
    ['|'.repeat(4097), { kind: 'source' }],
    ['x'.repeat(262144), { kind: 'source' }],
    ['x'.repeat(262145), { kind: 'details', reason: 'too-large' }],
    [Buffer.from([255]), { kind: 'details', reason: 'invalid-encoding' }],
  ] as const) {
    await writeFile(path, content)
    const reply = await preview()
    expect(reply).toMatchObject({ data: expected })
    if (reply.status === 'ok' && reply.data.kind === 'details')
      expect(reply.data).not.toHaveProperty('text')
  }
})

it('does not issue IDs for external, outside, hidden metadata or ambiguous targets', () => {
  const links = [
    '../../../../private.md',
    '/root.md',
    'file:///test.md',
    'https://example.org/test.md',
    '%2e%2e/test.md',
    'a%2Fb.md',
    'a%5Cb.md',
    '.git/test.md',
    'a.md?x',
    'note%20file.md#hello',
  ].map((url) => ({ url, label: 'link', at: { start: 0, end: 1, line: 1 } }))
  expect(evidenceDirectory(owner, links)).toMatchObject([
    { name: 'note file.md', fragment: 'hello' },
  ])
})

it('locates duplicate Markdown headings using full-document positions and ignores fenced samples', () => {
  const text = '~~~\n## Review note\n~~~\n## **Review** note!\n## Review note'
  expect(findHeading(text, 'review-note-1')).toEqual({
    title: 'Review note',
    line: 5,
    start: text.lastIndexOf('##'),
    end: text.length,
  })
})

it('does not disclose a case alias or follow a symlink through a parent directory', async () => {
  const { path, preview } = await setup()
  const alias = join(dirname(path), 'SCROLL-REPLAY.md')
  await rename(path, alias)
  const result = await preview()
  expect(result.status).toBe('error')
  if (result.status === 'error')
    expect(['ACCESS_DENIED', 'EVIDENCE_MISSING']).toContain(result.error.code)
  await rename(alias, path)
  const parent = dirname(path)
  await rename(parent, parent + '-saved')
  await symlink(parent + '-saved', parent)
  expect(await preview()).toEqual({ status: 'error', error: { code: 'ACCESS_DENIED' } })
})
