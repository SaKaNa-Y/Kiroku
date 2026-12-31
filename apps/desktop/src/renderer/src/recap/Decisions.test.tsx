import { parseRecord, resolveInventory } from '@kiroku/records'
import { renderToStaticMarkup } from 'react-dom/server'
import { I18nextProvider } from 'react-i18next'
import { expect, it } from 'vitest'
import { isReferenceReason, type RecordDetail } from '../../../shared/bridge'
import { projectOutline } from '../../../shared/records/outline'
import { projectReading } from '../../../shared/records/reading'
import { createTranslations } from '../i18n'
import { Decisions } from './Decisions'

async function summary(...entries: string[]) {
  const text = ['# Transit', '## Undated', ...entries].join('\n')
  const input = parseRecord({ text, number: '008', directory: 'findings', recordRef: 'walk' })
  const [record] = resolveInventory('transit', [{ projectId: 'planner', records: [input] }])
    .projects[0].records
  const detail: RecordDetail = {
    recordRef: record.recordRef,
    text,
    outline: projectOutline(record),
    reading: projectReading(record),
    citations: record.links.map(({ at, url, label }) => ({
      ...at,
      path: url,
      name: url,
      fileId: url,
      citationId: String(at.start),
      label,
    })),
    diagnostics: record.diagnostics.map(({ at, code, value, field }) => ({
      code: 'RECORD_FIELD',
      file: 'record.md',
      line: at.line,
      field,
      reason: code,
      reference: isReferenceReason(code) ? value : undefined,
    })),
  }
  return renderToStaticMarkup(
    <I18nextProvider i18n={await createTranslations('en')}>
      <Decisions source={{ detail, label: 'Planner', viewId: 'transit' }} full={false} />
    </I18nextProvider>,
  )
}

it('distinguishes an absent decision from rejected or malformed entries', async () => {
  expect(await summary()).toContain('No decision recorded')
  const rejected = await summary('- **Decision** `rejected` `id=short` Use four minutes.')
  expect(rejected).toContain('Rejected')
  expect(rejected).not.toContain('No decision recorded')
  const malformed = await summary('**Decision** `selected` `id=short` Use four minutes.')
  expect(malformed).toContain('Start the Decision item')
  expect(malformed).toContain('Line 3')
  expect(malformed).not.toContain('No decision recorded')
})

it('explains duplicate IDs and unresolved predecessors beside the independent decision', async () => {
  const html = await summary(
    '- **Decision** `selected` `id=walk` Use four minutes.',
    '- **Decision** `selected` `id=walk` Use seven minutes.',
    '- **Decision** `selected` `id=extra` `replaces=walk` Add a minute.',
    '- **Decision** `selected` `id=display` `scope=guide` Show the platform.',
  )
  expect(html).toContain('Several decisions share this ID')
  expect(html).toContain('Use four minutes.')
  expect(html).toContain('Use seven minutes.')
  expect(html).toContain('cannot replace “walk”')
  expect(html).toContain('Add a minute.')
  expect(html).toContain('Show the platform.')
  expect(html.match(/· Current/g)).toHaveLength(1)
})

it('keeps the observation accessible without substituting its label for a reason', async () => {
  const html = await summary(
    '- **Decision** `selected` `id=walk` [Closure](notes.md#closure)',
    '  - **Case** `origin` [Station map](notes.md#map)',
  )
  expect(html).toContain('No explanation recorded')
  expect(html).toContain('>Closure</button>')
  expect(html).not.toContain('Station map')
})

it('renders trailing citations only once and preserves a repeated word in prose', async () => {
  for (const body of [
    'The platform changed.\n  [Closure](note.md)',
    'The platform changed.[Closure](note.md)',
  ]) {
    const html = await summary('- **Decision** `selected` `id=walk` ' + body)
    expect(html.match(/Closure/g)).toHaveLength(1)
    expect(html).toContain('The platform changed.')
  }
  const html = await summary(
    '- **Decision** `selected` `id=walk` Read [Closure](note.md) before reporting Closure',
  )
  expect(html).toContain('before reporting Closure')
})
