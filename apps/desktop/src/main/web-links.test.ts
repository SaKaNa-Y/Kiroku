import { appendFile, cp, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { it, expect, vi, onTestFinished } from 'vitest'
import { displayLinks } from '../shared/records/markdown'
import { parseRecord } from '../shared/records/parser'
import { webDestination } from './web-links'
import { Workspace } from './workspace'

it('accepts only absolute web destinations without authority credentials', () => {
  expect(webDestination('https://EXAMPLE.org')).toBe('https://example.org/')
  expect(webDestination('http://example.org/path?q=1#part')).toBe(
    'http://example.org/path?q=1#part',
  )
  for (const suffix of ['?q=@team', '#@team']) {
    const href = 'https://example.org/' + suffix
    expect(webDestination('https://example.org' + suffix)).toBe(href)
    expect(webDestination(href)).toBe(href)
  }
  for (const raw of [
    'file:///etc',
    'javascript:alert(1)',
    'data:text/plain,x',
    '//example.org',
    'https://user@host',
    'http://user:pass@host',
    'https://@host',
    'https://host\n/',
    'https://',
    'https:///host',
    'https://host\\path',
  ])
    expect(webDestination(raw)).toBeUndefined()
})

it('binds confirmation to a verified record or attachment and rechecks access before handoff', async () => {
  const root = await mkdtemp(join(tmpdir(), 'kiroku-link-'))
  onTestFinished(() => rm(root, { recursive: true, force: true }))
  await cp(resolve(import.meta.dirname, '../../../../examples/records/records'), root, {
    recursive: true,
  })
  const dir = join(root, 'calendar/findings/002-lost-scroll-position')
  const doc = join(dir, 'record.md')
  const report = join(dir, 'attachments/scroll-replay.md')
  const external = { open: vi.fn(async (_url: string) => {}), reveal: vi.fn() }
  const w = new Workspace(
    async (batch) => batch.map(parseRecord),
    undefined,
    undefined,
    undefined,
    undefined,
    external,
  )
  const text =
    '\n\n[Docs][d] ![remote](https://example.org/img) [blocked](https://user@example.org)\n\n[d]: https://example.org/notes'
  await appendFile(doc, text)
  await writeFile(report, text)
  await w.open(
    'test',
    async () => root,
    () => {},
  )
  const { view, inventory } = w.current!
  const recordRef = inventory.projects[0].records.find((r) => r.number === '002')!.recordRef
  const scope = { recordRef, viewId: view.viewId }
  const record = await w.getRecord(scope)
  if (record.status !== 'ok') throw new Error(record.error.code)
  expect(record.data.webLinks).toHaveLength(1)
  const link = record.data.webLinks![0]
  const fileId = record.data.citations[0].fileId
  const reply = await w.openEvidence({ ...scope, target: { kind: 'file', fileId } })
  if (reply.status !== 'ok' || reply.data.kind !== 'markdown') throw new Error('Missing report')
  const note = reply.data.webLinks![0]
  expect(note.request.linkId).not.toBe(link.request.linkId)
  expect(await w.openWebLink({ ...link.request, fileId })).toMatchObject({
    error: { code: 'INVALID_REQUEST' },
  })
  expect(external.open).not.toHaveBeenCalled()
  expect((await w.openWebLink(note.request)).status).toBe('ok')
  expect(external.open).toHaveBeenCalledWith('https://example.org/notes')
  await writeFile(report, '[Docs](https://example.org/new)')
  expect((await w.openWebLink(note.request)).status).toBe('error')
  const dense = '[d] '.repeat(8000) + '\n\n[d]: https://example.org/' + 'a'.repeat(32000)
  await writeFile(report, dense)
  expect(await w.openEvidence({ ...scope, target: { kind: 'file', fileId } })).toMatchObject({
    data: { kind: 'source', text: dense },
  })
  await rm(report)
  expect(await w.revealEvidence({ ...scope, fileId })).toMatchObject({
    error: { code: 'EVIDENCE_MISSING' },
  })
  await symlink(doc, report)
  expect((await w.revealEvidence({ ...scope, fileId })).status).toBe('error')
  expect(external.reveal).not.toHaveBeenCalled()
  await appendFile(doc, ' changed')
  expect((await w.openWebLink(link.request)).status).toBe('error')
  await rm(doc)
  expect(await w.revealEvidence({ ...scope, fileId })).toMatchObject({
    error: { code: 'RECORD_MISSING' },
  })
  expect(external.reveal).not.toHaveBeenCalled()
  w.reset()
  expect((await w.openWebLink(note.request)).status).toBe('error')
  expect(external.open).toHaveBeenCalledTimes(1)
})

it('keeps headings and repeated image definitions out of expanded display replies', () => {
  const heading = '# ' + 'a'.repeat(45000) + '\n\n' + '[d] '.repeat(3200) + '\n\n[d]: https://e.co'
  const actions = displayLinks(heading, true)!
  expect(actions).toHaveLength(3200)
  expect(actions[0].at).not.toHaveProperty('section')
  const images = '![d] '.repeat(8000) + '[end](notes.md)\n\n[d]: ' + 'a'.repeat(32000)
  const record = displayLinks(images, false)!
  expect(record.length).toBeLessThan(12)
  expect(record.at(-1)?.url).toBe('notes.md')
  const short = '![d] '.repeat(4000) + '[end](notes.md)\n\n[d]: x.png'
  expect(displayLinks(short, false)?.at(-1)?.url).toBe('notes.md')
  expect(displayLinks(images, true)).toHaveLength(1)
})
