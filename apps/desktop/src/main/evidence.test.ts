import { appendFile, cp, mkdtemp, rename, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { expect, it, onTestFinished } from 'vitest'
import { parseRecord } from '../shared/records/parser'
import { findHeading } from '../shared/records/heading'
import { evidenceDirectory } from './evidence'
import { Workspace } from './workspace'

const calendar = resolve(import.meta.dirname, '../../../../examples/records/records')
const owner = 'calendar/findings/002-lost-scroll-position/record.md'

async function setup(attachments: string[] = []) {
  const root = await mkdtemp(join(tmpdir(), 'kiroku-evidence-'))
  onTestFinished(() => rm(root, { recursive: true, force: true }))
  await cp(calendar, root, { recursive: true })
  for (const name of attachments)
    await appendFile(join(root, owner), '\n\n[' + name + '](attachments/' + name + ')')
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
    ['x'.repeat(262145), { kind: 'excerpt' }],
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

it('keeps two complete UTF-8 ranges around an unavailable passage and preserves the last failure', async () => {
  const { preview, path } = await setup()
  const head = 'Started\r\n'.padEnd(131071, 'a')
  const tail = 'Failure\r\n'.padStart(131069, 'b')
  await writeFile(path, head + '🚀\n## Review note\n🚀' + tail)
  const reply = await preview()
  expect(reply).toMatchObject({ status: 'ok', data: { kind: 'excerpt', head, tail } })
  if (reply.status === 'ok') expect(reply.data).not.toHaveProperty('text')
  await writeFile(path, Buffer.concat([Buffer.alloc(300000, 97), Buffer.from([0xc2])]))
  expect(await preview()).toMatchObject({ data: { kind: 'details', reason: 'invalid-encoding' } })
})

it('keeps markup and logs inert and returns only details for unsupported or oversized files', async () => {
  const names = ['view.svg', 'page.html', 'run.log', 'doc.pdf', 'large.png']
  const { workspace, request, detail, root } = await setup(names)
  const text = '<script>example()</script>\t\r\n\u001b[32m'
  for (const name of names) {
    const { path, citationId } = detail.citations.find((item) => item.name === name)!
    const content = name === 'large.png' ? Buffer.alloc(8388609) : text
    await writeFile(join(root, path), content)
    const reply = await workspace.openEvidence({
      ...request,
      target: { kind: 'citation', citationId },
    })
    const reason =
      name === 'doc.pdf' ? 'unsupported' : name === 'large.png' ? 'too-large' : undefined
    if (reason)
      expect(reply).toEqual({
        status: 'ok',
        data: { name, fileId: expect.any(String), size: content.length, kind: 'details', reason },
      })
    else expect(reply).toMatchObject({ data: { kind: 'source', text } })
  }
})

it('only returns image bytes for a matching, structurally complete static raster', async () => {
  const { workspace, request, detail, root } = await setup(['week.PNG', 'photo.jpg', 'chart.webp'])
  async function open(name: string, bytes: Buffer) {
    const { path, citationId } = detail.citations.find((item) => item.name === name)!
    await writeFile(join(root, path), bytes)
    const result = await workspace.openEvidence({
      ...request,
      target: { kind: 'citation', citationId },
    })
    if (result.status !== 'ok') throw new Error(result.error.code)
    return result.data
  }
  const png = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
    'base64',
  )
  const webp = Buffer.from('UklGRiIAAABXRUJQVlA4IBYAAAAwAQCdASoBAAEADsD+JaQAA3AAAAAA', 'base64')
  // One gray pixel with constant quantization and single-symbol Huffman tables.
  const table = '01' + '00'.repeat(16)
  const jpeg = Buffer.from(
    'ffd8ffdb004300' +
      '01'.repeat(64) +
      'ffc0000b080001000101011100ffc4002600' +
      table +
      '10' +
      table +
      'ffda0008010100003f003fffd9',
    'hex',
  )
  for (const [name, bytes, mime] of [
    ['week.PNG', png, 'image/png'],
    ['photo.jpg', jpeg, 'image/jpeg'],
    ['chart.webp', webp, 'image/webp'],
    [
      'chart.webp',
      Buffer.from('UklGRhoAAABXRUJQVlA4TA0AAAAvAAAAEAcQERGIiP4HAA==', 'base64'),
      'image/webp',
    ],
  ] as const) {
    expect(await open(name, bytes)).toMatchObject({
      kind: 'image',
      mime,
      width: 1,
      height: 1,
      bytes,
    })
    const truncated = await open(name, bytes.subarray(0, -1))
    expect(truncated).toMatchObject({ kind: 'details', reason: 'invalid-image' })
    expect(truncated).not.toHaveProperty('bytes')
  }
  expect(await open('photo.jpg', png)).toMatchObject({ reason: 'invalid-image' })
  // A PNG animation control chunk before the first image.
  const control = Buffer.from('000000086163544c0000000200000000f38d9370', 'hex')
  expect(
    await open('week.PNG', Buffer.concat([png.subarray(0, 33), control, png.subarray(33)])),
  ).toMatchObject({ reason: 'animated' })
  png[44] ^= 1
  expect(await open('week.PNG', png)).toMatchObject({ reason: 'invalid-image' })
  const animation = Buffer.concat([
    webp.subarray(0, 12),
    Buffer.from('565038580a00000002000000000000000000', 'hex'),
    webp.subarray(12),
  ])
  animation.writeUInt32LE(animation.length - 8, 4)
  expect(await open('chart.webp', animation)).toMatchObject({ reason: 'animated' })
  animation[20] = 0
  animation[24] = 1
  expect(await open('chart.webp', animation)).toMatchObject({ reason: 'invalid-image' })
  webp.writeUInt16LE(8193, 26)
  expect(await open('chart.webp', webp)).toMatchObject({ reason: 'dimensions' })
  webp.writeUInt16LE(4097, 26)
  webp.writeUInt16LE(4096, 28)
  expect(await open('chart.webp', webp)).toMatchObject({ reason: 'dimensions' })
})
