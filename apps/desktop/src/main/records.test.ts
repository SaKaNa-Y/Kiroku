import { globSync, readFileSync } from 'node:fs'
import { expect, it } from 'vitest'
import type { RecordInput } from '../shared/records/facts'
import { resolveInventory } from '../shared/records/inventory'
import { parseRecord } from '../shared/records/parser'
import { progressFor, statusFor } from '../shared/records/progress'
import { evidenceDirectory } from './evidence'
import { hasConflict, hasReviewHold, projectReading } from '../shared/records/reading'

const examples = new URL('../../../../examples/records/', import.meta.url)
function read(path: string) {
  return readFileSync(new URL(path, examples), 'utf8')
}

it('keeps the hold on the failed compact attempt when Calendar 002 passes on retry', () => {
  const recordRef = 'calendar/findings/002-lost-scroll-position/record.md'
  const record = parseRecord({
    recordRef,
    directory: 'findings',
    number: '002',
    text: read('records/' + recordRef),
  })
  expect(record.diagnostics).toEqual([])
  expect(record.checks).toMatchObject([
    {
      at: { line: 21 },
      group: { phase: 'patch', decisionId: 'restore', day: '2001-03-13' },
      results: [
        { at: { line: 22 }, status: 'passed', covers: ['wide'], dispositions: [] },
        {
          at: { line: 23 },
          status: 'failed',
          covers: ['compact'],
          dispositions: [
            {
              at: { line: 24 },
              stage: 'review',
              action: 'hold',
              reason: 'intermittent-reset',
              by: 'maintainer',
              on: '2001-03-13',
              basis: { url: 'attachments/scroll-replay.md#review-note' },
            },
          ],
        },
      ],
    },
    {
      at: { line: 25 },
      results: [{ at: { line: 26 }, status: 'passed', covers: ['compact'], dispositions: [] }],
    },
  ])
})

function fixtures(root: string) {
  const declaration: { id: string; projects: { id: string; path: string }[] } = JSON.parse(
    read(root + '/records.json'),
  )
  const projects = declaration.projects.map(({ id, path }) => {
    const refs = globSync(path + '/{findings,improvements,explorations,archive}/*/record.md', {
      cwd: new URL(root + '/', examples),
    })
    const records = refs.sort().map((recordRef) => {
      const [directory, item] = recordRef.slice(path.length + 1).split('/')
      return parseRecord({
        recordRef,
        number: item.split('-')[0],
        directory: directory as RecordInput['directory'],
        text: read(root + '/' + recordRef),
      })
    })
    return { projectId: id, records }
  })
  return { sourceId: declaration.id, projects }
}

function records(root: string) {
  const { sourceId, projects } = fixtures(root)
  return resolveInventory(sourceId, projects).projects[0].records
}

it('keeps the eight Calendar records and their original attempts', () => {
  const calendar = records('records').sort((a, b) => a.number.localeCompare(b.number))
  const [reminder, agenda, travel, print, today, trip, week, platforms] = calendar
  expect(calendar.map((r) => r.directory)).toEqual([
    'findings',
    'findings',
    'findings',
    'improvements',
    'improvements',
    'explorations',
    'archive',
    'archive',
  ])
  expect(calendar.flatMap((r) => r.diagnostics)).toEqual([])
  expect(new Set(calendar.flatMap((r) => r.uuid ?? [])).size).toBe(8)
  expect(calendar.flatMap((r) => r.links)).toHaveLength(23)
  const checks = calendar.flatMap((r) => r.checks)
  expect(checks).toHaveLength(7)
  expect(checks.flatMap((check) => check.results)).toHaveLength(9)
  expect(calendar.flatMap((r) => r.sharedResults)).toHaveLength(1)
  expect(reminder.assessment).toMatchObject({ recommendation: 'no-change', scope: 'notifications' })
  expect(reminder.decisions).toMatchObject([
    { choice: 'selected', id: 'calendar', cases: [{ id: 'single' }] },
  ])
  expect(agenda.work?.decisionId).toBe('restore')
  expect(agenda.checks[1].results[0].resolvedCases).toEqual([agenda.decisions[0].cases[1].at])
  expect(travel.checks).toMatchObject([
    { at: { line: 16 }, results: [{ at: { line: 17 }, status: 'failed' }] },
    { at: { line: 18 }, results: [{ at: { line: 19 }, status: 'passed' }] },
  ])
  expect(travel.checks[0].links[0].url).toBe(travel.checks[1].links[0].url)
  for (const check of [...agenda.checks, ...travel.checks]) {
    expect(check.group?.commit).toBeUndefined()
    expect(check.values).toEqual([])
    for (const result of check.results)
      expect(result.values).toEqual([result.status, 'covers=' + result.covers[0]])
  }
  expect(print.checks).toEqual([])
  expect(today.decisions).toMatchObject([{ choice: 'pending', cases: [] }])
  expect(trip.decisions).toEqual([])
  expect(trip.links.map((link) => link.label)).toEqual([
    'travel notes',
    'booking date',
    'printed time zone',
  ])
  expect(week.archive).toMatchObject({ kind: 'finding', outcome: 'resolved' })
  expect(week.checks.map((check) => check.group?.phase)).toEqual(['baseline', 'integrated'])
  expect(platforms.archive).toMatchObject({
    kind: 'improvement',
    outcome: 'unresolved',
    on: '2001-03-18',
  })
})

it('keeps both citations of the itinerary and resolves the archived owner in either order', () => {
  const { sourceId, projects } = fixtures('records')
  const raw = projects[0].records
  for (const entries of [raw, raw.toReversed()]) {
    const resolved = resolveInventory(sourceId, [{ ...projects[0], records: entries }]).projects[0]
      .records
    const print = resolved.find((record) => record.number === '004')!
    const owner = resolved.find((record) => record.number === '007')!
    expect(print.deliveries).toMatchObject([
      { at: { line: 7 }, target: { url: '#page-header-change' } },
      { at: { line: 8 }, target: { url: '#time-zone-label-change' } },
    ])
    expect(print.nextActions).toMatchObject([{ when: 'now' }, { when: 'after-merge' }])
    const body = read('records/' + print.recordRef)
    const citations = print.links.filter((link) => link.url.endsWith('#printed-itinerary'))
    expect(citations.map((link) => link.at.line)).toEqual([6, 7])
    expect(citations.map(({ at }) => body.slice(at.start, at.end))).toEqual([
      '[printed itinerary](../../evidence/travel/README.md#printed-itinerary)',
      '[print sample](../../evidence/travel/README.md#printed-itinerary)',
    ])
    expect(print.sharedResults).toMatchObject([
      {
        at: { line: 20 },
        name: 'print-layout',
        decisionId: 'zone-header',
        owner: { recordRef: owner.recordRef, at: { line: 26 } },
      },
    ])
    expect(owner.checks[1].results[1]).toMatchObject({
      tool: 'print-margins',
      share: 'print-layout',
    })
  }
  expect(raw.find((r) => r.number === '004')?.sharedResults[0].owner).toBeUndefined()
})

it('preserves two 001 records and the empty project in Mixed', () => {
  const { sourceId, projects } = fixtures('projects/mixed')
  const view = resolveInventory(sourceId, projects)
  expect(view.sourceId).toBe('example-transit')
  expect(view.projects).toMatchObject([
    {
      projectId: 'github.com/example-transit/planner',
      records: [{ number: '001', title: 'The weekend train skips Oak Street', nextActions: [] }],
    },
    {
      projectId: 'github.com:79ebea66-1101-4d51-b5cd-bb1e11b23cee',
      records: [{ number: '001', title: 'The return ticket costs twice as much' }],
    },
    { projectId: 'local:040b6b60-2925-45c0-9205-b19a520fa686', records: [] },
  ])
  expect(view.projects[0].records[0].uuid).not.toBe(view.projects[1].records[0].uuid)
})

it('keeps both paths but withholds a duplicate identity across the source', () => {
  const { sourceId, projects } = fixtures('invalid/duplicate-id')
  const [a, b] = projects[0].records
  for (const input of [
    projects,
    [
      { projectId: 'one', records: [a] },
      { projectId: 'two', records: [b] },
    ],
  ]) {
    const resolved = resolveInventory(sourceId, input).projects.flatMap((p) => p.records)
    expect(resolved.map((r) => r.recordRef)).toEqual([
      'calendar/findings/001-sunday/record.md',
      'calendar/improvements/002-header/record.md',
    ])
    for (const row of resolved) {
      expect(row.uuid).toBeUndefined()
      expect(row.diagnostics).toMatchObject([
        {
          code: 'duplicate-id',
          field: 'ID',
          at: { line: 5 },
          value: '9f9e9042-5798-40d8-bf52-f301d94afb26',
        },
      ])
    }
  }
  expect(a.uuid).toBeDefined()
})

it.each([
  ['missing-list-marker', 'Assessment', 'missing-list-marker', 7],
  ['scope-without-advice', 'Assessment', 'scope-without-advice', 6],
  ['missing-delivery-link', 'Delivery', 'missing-target', 7],
  ['unknown-case', 'Result', 'unknown-case', 16],
  ['missing-result', 'Check', 'missing-result', 15],
  ['unknown-predecessor', 'Decision', 'unknown-predecessor', 10],
  ['missing-shared-result', 'Shared result', 'missing-owner', 10],
  ['missing-archive', 'Archive', 'missing-field', 3],
] as const)(
  'preserves the source location and unrelated facts for %s',
  (name, field, code, line) => {
    const [record] = records('invalid/' + name)
    expect(record.diagnostics).toMatchObject([{ field, code, at: { line } }])
    const { at } = record.diagnostics[0]
    const text = read('invalid/' + name + '/' + record.recordRef)
    expect(text.slice(at.start, at.end).trim()).toBe(text.split('\n')[line - 1].trim())
    expect(record.title).toBeTruthy()
    expect(record.uuid).toBeTruthy()
    if (name !== 'missing-list-marker') expect(record.assessment?.status).toBeDefined()
    if (name === 'missing-list-marker') expect(record.assessment).toBeUndefined()
    if (name === 'scope-without-advice') expect(record.assessment?.recommendation).toBeUndefined()
    if (name === 'missing-delivery-link') expect(record.deliveries[0].target).toBeUndefined()
    if (name === 'missing-result')
      expect(record.checks).toMatchObject([
        { results: [], links: [{ url: '#calendar-preview-a' }] },
      ])
    if (name === 'unknown-case')
      expect(record.checks[0].results).toMatchObject([
        { status: 'passed', covers: ['recurring'], resolvedCases: [] },
      ])
    if (name === 'unknown-predecessor') {
      expect(record.decisions[0].replaces).toBe('shortcut')
      expect(record.decisions[0].predecessor).toBeUndefined()
    }
    if (name === 'missing-shared-result') expect(record.sharedResults[0].owner).toBeUndefined()
    if (name === 'missing-archive') expect(record.archive).toBeUndefined()
  },
)

it('projects only the recorded Calendar observations and keeps a retry separate from a hold', () => {
  const calendar = records('records').sort((a, b) => a.number.localeCompare(b.number))
  expect(calendar.filter(hasReviewHold).map((record) => record.number)).toEqual(['002'])
  const [, agenda, travel, print, today, , week] = calendar.map((record) => projectReading(record))
  expect(agenda).toMatchObject({
    assessment: { line: 6, text: expect.stringMatching(/^A reader looking/) },
    implementation: [
      {
        role: 'fix',
        ownership: 'ours',
        text: expect.stringMatching(/^Calendar preview B restores/),
      },
      { text: expect.stringMatching(/^Ada added/) },
    ],
    nextActions: [{ line: 9, when: 'now', text: expect.stringMatching(/^Capture the order/) }],
    builds: [],
    cases: [
      { id: 'wide', reviewHold: false, attempts: [{ status: 'passed' }] },
      {
        id: 'compact',
        text: 'The evening train stays at the top in a compact window.',
        reviewHold: true,
        attempts: [
          {
            line: 23,
            day: '2001-03-13',
            phase: 'patch',
            status: 'failed',
            reviewHold: true,
            dispositions: [{ reason: 'intermittent-reset', text: 'Review note', line: 24 }],
          },
          { line: 26, status: 'passed', reviewHold: false, dispositions: [] },
        ],
      },
    ],
  })
  expect(agenda.currentBuild).toBeUndefined()
  expect(travel.builds).toEqual([])
  expect(travel.cases[0].attempts.map(({ status, build }) => [status, build])).toEqual([
    ['failed', undefined],
    ['passed', undefined],
  ])
  expect(print.cases.map((item) => item.attempts)).toEqual([[], []])
  expect(today.cases).toEqual([])
  expect(week.builds.map(({ label }) => label)).toEqual([
    'Calendar print build C',
    'Original print build',
  ])
  expect(week.currentBuild).toBe(week.builds[0].id)
  expect(week.cases[0].attempts).toMatchObject([
    { build: week.builds[1].id, phase: 'baseline', status: 'failed' },
    { build: week.currentBuild, phase: 'integrated', status: 'passed' },
  ])
})

function annotated(number: string, folder: string, edit: (text: string) => string) {
  const recordRef = 'calendar/findings/' + number + '-' + folder + '/record.md'
  const input = parseRecord({
    recordRef,
    directory: 'findings',
    number,
    text: edit(read('records/' + recordRef)),
  })
  return resolveInventory('examples', [{ projectId: 'calendar', records: [input] }]).projects[0]
    .records[0]
}

it('identifies the compact conflict on preview B without selecting it as the task', () => {
  const record = annotated('002', 'lost-scroll-position', (text) =>
    text
      .replaceAll('**Check**', '**Check** `build=preview-b`')
      .replaceAll('`covers=compact`', '`covers=compact` `conditions=compact-replay`'),
  )
  expect(record.diagnostics).toEqual([])
  expect(hasConflict(record)).toBe(true)
  const { cases, currentBuild } = projectReading(record)
  expect(currentBuild).toBeUndefined()
  expect(cases[1].reviewHold).toBe(true)
  expect(statusFor(cases[1])).toBe('conflict')
  expect(progressFor(cases, 'local:preview-b')).toEqual({
    passed: 1,
    reused: 0,
    failed: 0,
    conflict: 1,
  })
})

function comparisonRecord(file: string) {
  const record = annotated(
    '001',
    'duplicate-reminder',
    (text) =>
      text
        .replace(
          '## Current summary',
          '## Current summary\n\n- **Next action** `now` `build=preview-b` Verify the reminder.',
        )
        .replace('`covers=single`', '`covers=single` `id=reminder-a`') +
      [
        '',
        '## 2001-03-12',
        '',
        '### `patch` `for=calendar`',
        '',
        '- **Reuse** `build=preview-b`',
        '  - `covers=single` `from=reminder-a`',
        '  - [Comparison](attachments/' + file + ')',
      ].join('\n'),
  )
  expect(record.diagnostics).toEqual([])
  const citations = evidenceDirectory(record.recordRef, record.links)
  return { record, citations }
}

it.each(['comparison.log', 'comparison.png'])(
  'keeps %s available without counting it as a comparison',
  (file) => {
    const { record, citations } = comparisonRecord(file)
    expect(citations.find((c) => c.label === 'Comparison')?.name).toBe(file)
    const { cases, currentBuild } = projectReading(record, citations)
    expect(cases[0].reuses).toEqual([])
    expect(cases[0].reuseGaps).toEqual([{ target: currentBuild, reason: 'comparison' }])
  },
)

it.each(['comparison.md', 'comparison.MARKDOWN#scope'])(
  'ties %s to its own citation and to the original Calendar check',
  (file) => {
    const { record, citations } = comparisonRecord(file)
    const { cases, currentBuild } = projectReading(record, citations)
    expect(currentBuild).toBe('local:preview-b')
    expect(statusFor(cases[0], currentBuild)).toBe('noCheck')
    expect(cases[0].reuses[0].pending).toBe(true)
    expect(cases[0].reuses[0]).toMatchObject({
      sourceLine: cases[0].attempts[0].line,
      citationIds: [citations.find((c) => c.label === 'Comparison')?.citationId],
    })
    expect(statusFor(projectReading(record, []).cases[0], currentBuild)).toBe('noCheck')
  },
)
