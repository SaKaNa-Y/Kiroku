import { expect, it } from 'vitest'
import { resolveInventory } from '@kiroku/records'
import { parseRecord } from '@kiroku/records'

const summary = [
  '# Travel day',
  '',
  '## Current summary',
  '',
  '- **ID** `5b668870-d75b-49b9-b3be-447fdb9d5148`',
  '- **Assessment** `confirmed` Two tickets show different dates.',
  '',
].join('\n')

function parse(body: string) {
  return parseRecord({
    recordRef: 'ticket',
    number: '001',
    directory: 'findings',
    text: summary + '\n' + body,
  })
}

function resolveBody(...lines: string[]) {
  const records = [parse(['## Undated', '', ...lines].join('\n'))]
  return resolveInventory('tickets', [{ projectId: 'web', records }]).projects[0].records[0]
}

const action = '- **Next action** `now` Compare both tickets.'

it.each([
  ['quoted', '> ' + action, 0],
  ['fenced', '```md\n' + action + '\n```', 0],
  ['nested', '- Example\n  ' + action, 0],
  ['top-level', action, 1],
] as const)('reads the %s action only in a top-level item', (_, body, count) => {
  const facts = parse(body)
  expect(facts.diagnostics).toEqual([])
  expect(facts.nextActions).toHaveLength(count)
})

it('stops attributes at prose and links, and preserves the original citation range', () => {
  const text =
    '\uFEFF' +
    [
      summary,
      '- **Delivery** `fix` `ours` 🗓️ www.example.org `example` [change][patch] [details](#notes)',
      '- **Next action** `now` [steps](#notes) `after-merge`',
      '',
      '[patch]: #first',
      '[patch]: #later',
    ]
      .join('\n')
      .replaceAll('\n', '\r\n')
  const input = { recordRef: 'ticket', number: '001', directory: 'findings', text } as const
  const record = parseRecord(Object.freeze(input))
  expect(record.diagnostics).toEqual([])
  expect(record.deliveries).toMatchObject([
    {
      values: ['fix', 'ours'],
      target: { url: '#first', label: 'change' },
      links: [{ url: '#first' }, { url: '#notes' }],
    },
  ])
  expect(record.nextActions[0].values).toEqual(['now'])
  const { start, end } = record.links[0].at
  expect(text.slice(start, end)).toBe('[change][patch]')
  expect(record).not.toHaveProperty('text')
  expect(JSON.parse(JSON.stringify(record))).toEqual(record)
})

it('ends a group at the next level two or three heading', () => {
  const commit = 'https://github.com/example/travel/commit/' + 'a'.repeat(40)
  const body = [
    '## Undated',
    '',
    '### `baseline` [revision](' + commit + ')',
    '',
    '- **Check**',
    '  - `passed` `tool=print`',
    '',
    '### Notes',
    '',
    '- **Check** [print](#print)',
    '  - `failed` `tool=print`',
    '',
    '### `release`',
    '',
    '## 2001-03-17',
    '',
    '- **Check** [print](#print)',
    '  - `blocked` `tool=print`',
  ].join('\n')
  const record = parse(body)
  expect(record.checks[0].group).toMatchObject({
    day: 'Undated',
    phase: 'baseline',
    commit: { url: commit },
  })
  expect(record.checks.slice(1).map((c) => c.group)).toEqual([undefined, undefined])
  expect(record.diagnostics.map((d) => d.code)).toEqual(['missing-group', 'missing-group'])
})

it('keeps shared names inside their project and rejects ambiguous or repeated references', () => {
  const day = '## Undated\n\n'
  const reference = '- **Shared result** `layout`'
  const tool = '  - `passed` `tool=print` `share=layout`'
  const check = day + '### `patch`\n\n- **Check** [report](#report)\n' + tool
  const owner = parse(check)
  const other = parseRecord({
    recordRef: 'other',
    directory: 'findings',
    number: '001',
    text: summary.replace('5b668870', 'a1668870') + '\n' + day + reference,
  })
  const separated = resolveInventory('tickets', [
    { projectId: 'web', records: [owner] },
    { projectId: 'mobile', records: [other] },
  ])
  expect(separated.projects[1].records[0].sharedResults[0].owner).toBeUndefined()
  expect(separated.projects[1].records[0].diagnostics).toMatchObject([{ code: 'missing-owner' }])
  for (const [source, code] of [
    [check + '\n' + tool + '\n' + reference, 'duplicate-owner'],
    [check + '\n' + reference, 'self-reference'],
    [check + '\n' + reference + '\n' + reference, 'duplicate-reference'],
  ] as const) {
    const [record] = resolveInventory('tickets', [{ projectId: 'web', records: [parse(source)] }])
      .projects[0].records
    expect(record.diagnostics.map((d) => d.code)).toContain(code)
    expect(record.sharedResults.every((ref) => !ref.owner)).toBe(true)
  }
})

it('leaves a cycle unresolved while preserving the predecessor in another scope', () => {
  const record = resolveBody(
    '- **Decision** `selected` `id=a` `replaces=b` Show dates.',
    '- **Decision** `selected` `id=b` `replaces=a` Hide dates.',
    '- **Decision** `selected` `id=c` `scope=print` Print one copy.',
    '- **Decision** `selected` `id=d` `scope=print` `replaces=c` Print two copies.',
  )
  expect(record.diagnostics.map((d) => d.code)).toContain('replacement-cycle')
  const [a, b, c, d] = record.decisions
  expect(a.predecessor).toBeUndefined()
  expect(b.predecessor).toBeUndefined()
  expect(d.predecessor).toEqual(c.at)
})

it('keeps a pass as written without resolving a malformed coverage claim', () => {
  const record = resolveBody(
    '- **Decision** `selected` `id=trip` Show the date.',
    '  - **Case** `date` Both dates match.',
    '',
    '### `patch` `for=trip`',
    '',
    '- **Check** [report](#report)',
    '  - `passed` `covers=date,date`',
    '  - `passed` `covers=date`',
  )
  expect(record.diagnostics).toMatchObject([{ code: 'invalid-coverage' }])
  const [invalid, valid] = record.checks[0].results
  expect(invalid.status).toBe('passed')
  expect(invalid.resolvedCases).toEqual([])
  expect(valid.resolvedCases).toEqual([record.decisions[0].cases[0].at])
})

it('does not count a tool row as a case when the tool attribute is empty or repeated', () => {
  const record = resolveBody(
    '- **Decision** `selected` `id=trip` Show the date.',
    '  - **Case** `day` The date matches.',
    '',
    '### `patch` `for=trip`',
    '',
    '- **Check** [report](#report)',
    '  - `passed` `covers=day` `tool=print` `tool=scan`',
    '  - `passed` `covers=day` `tool=`',
    '  - `passed` `covers=day` `tool=print`',
    '  - `passed` `covers=day`',
  )
  const rows = record.checks[0].results
  expect(rows[0].values).toEqual(['passed', 'covers=day', 'tool=print', 'tool=scan'])
  expect(rows.map((row) => row.resolvedCases.length)).toEqual([0, 0, 0, 1])
  expect(record.diagnostics.filter((d) => d.code === 'invalid-coverage').map((d) => d.at)).toEqual(
    rows.slice(0, 3).map((r) => r.at),
  )
})

it('rejects malformed shared owners and keeps an independent unscoped reference', () => {
  const owner = parse(
    [
      '## Undated',
      '',
      '### `patch`',
      '',
      '- **Check** [report](#report)',
      '  - `passed` `tool=print` `share=bad` `covers=day` `covers=day`',
      '  - `passed` `tool=print` `share=empty` `covers=`',
      '  - `passed` `tool=print` `share=layout`',
    ].join('\n'),
  )
  const other = parseRecord({
    recordRef: 'other',
    directory: 'findings',
    number: '002',
    text: [
      summary.replace('5b668870', 'a1668870'),
      '## Undated',
      '',
      '- **Shared result** `bad`',
      '- **Shared result** `empty`',
      '- **Shared result** `layout` `for=BAD`',
      '- **Shared result** `layout` `for=day` `for=trip`',
      '- **Shared result** `layout`',
    ].join('\n'),
  })
  const [source, receiver] = resolveInventory('tickets', [
    { projectId: 'web', records: [owner, other] },
  ]).projects[0].records
  expect(receiver.sharedResults.map((r) => r.owner?.recordRef)).toEqual([
    undefined,
    undefined,
    undefined,
    undefined,
    'ticket',
  ])
  expect(source.diagnostics.filter((d) => d.code === 'invalid-coverage')).toHaveLength(2)
  expect(receiver.diagnostics.map((d) => d.code)).not.toContain('duplicate-reference')
})

it.each(['`scope=INVALID`', '`scope=`', '`scope=a` `scope=b`'])(
  'keeps %s separate from an omitted scope',
  (attribute) => {
    const record = resolveBody(
      '- **Decision** `selected` `id=a` Show dates.',
      '- **Decision** `selected` `id=b` ' + attribute + ' `replaces=a` Hide dates.',
      '- **Decision** `selected` `id=c` `replaces=b` Print a date.',
    )
    expect(record.decisions.map((d) => d.predecessor)).toEqual([undefined, undefined, undefined])
    expect(record.diagnostics.length).toBeGreaterThan(0)
  },
)

it.each([
  ['paused', 'selected', 'product-commit'],
  ['selected', 'resumed', 'display'],
  ['selected', 'resumed', 'product-commit'],
])('rejects an invalid replacement from %s to %s in %s', (first, second, scope) => {
  const record = resolveBody(
    '- **Decision** `' + first + '` `id=a` `scope=' + scope + '` First choice.',
    '- **Decision** `' + second + '` `id=b` `scope=' + scope + '` `replaces=a` Second choice.',
  )
  expect(record.decisions[1].predecessor).toBeUndefined()
  expect(record.diagnostics.length).toBeGreaterThan(0)
  expect(record.decisions.map((d) => d.choice)).toEqual([first, second])
})

it('requires an explicit pause before a resumption', () => {
  const record = resolveBody(
    '- **Decision** `resumed` `id=undo` `scope=product-commit` Resume changes.',
    '- **Decision** `paused` `id=hold` `scope=product-delivery` Keep changes local.',
    '- **Decision** `resumed` `id=resume` `scope=product-delivery` `replaces=hold` End the hold.',
  )
  expect(record.diagnostics).toMatchObject([{ field: 'Decision', at: record.decisions[0].at }])
  expect(record.decisions[2].predecessor).toEqual(record.decisions[1].at)
})

it('reports competing choices in one scope and preserves earlier attempts in another', () => {
  const record = resolveBody(
    '- **Decision** `selected` `id=a` `scope=print` Print dates.',
    '- **Decision** `selected` `id=b` `scope=print` Hide dates.',
    '- **Decision** `selected` `id=c` Show dates.',
    '  - **Case** `day` The date matches.',
    '- **Decision** `selected` `id=d` `replaces=c` Show times.',
    '',
    '### `patch` `for=c`',
    '',
    '- **Check** [report](#report)',
    '  - `failed` `covers=day`',
  )
  const [a, b, c, d] = record.decisions
  expect(record.diagnostics).toMatchObject([
    { code: 'competing-decisions', at: a.at },
    { code: 'competing-decisions', at: b.at },
  ])
  expect(d.predecessor).toEqual(c.at)
  expect(record.checks[0].results[0]).toMatchObject({
    status: 'failed',
    resolvedCases: [c.cases[0].at],
  })
})

it.each([
  'file:///tmp/example',
  'mailto:test@example.org',
  '/tmp/example',
  '//example.org',
  'data:text/plain,sample',
])('keeps a citation without treating %s as a delivery target', (url) => {
  const record = parse('- **Delivery** `fix` `ours` [target](' + url + ') [notes](#notes)')
  expect(record.deliveries[0].links.map((c) => c.url)).toEqual([url, '#notes'])
  expect(record.deliveries[0].target).toBeUndefined()
  expect(record.diagnostics).toMatchObject([{ field: 'Delivery', code: 'invalid-target' }])
})

it('flags a second PR only when the first target is a different PR', () => {
  const pr = 'https://github.com/example/travel/pull/14'
  const next = 'https://github.com/example/travel/pull/15'
  const delivery = '- **Delivery** `fix` `ours` '
  const record = parse(
    [
      delivery + '[change](' + pr + ') [files](' + pr + '/files) [notes](#notes)',
      delivery + '[patch](../changes/a.patch) [discussion](' + next + ')',
      delivery + '[change](' + pr + ') [other](' + next + ')',
    ].join('\n'),
  )
  expect(record.diagnostics).toMatchObject([
    { code: 'multiple-pull-requests', at: record.deliveries[2].at },
  ])
  expect(record.deliveries[0].target?.url).toBe(pr)
  expect(record.deliveries[1].target?.url).toBe('../changes/a.patch')
  expect(record.deliveries[2].links.map((link) => link.url)).toEqual([pr, next])
})

it('keeps cases and local work out of action limits', () => {
  const records = [
    parse(
      [
        '- **Work** `for=hold` Start work.',
        '',
        '## Undated',
        '',
        '- **Decision** `paused` `id=hold` `scope=product-delivery` Keep changes local.',
        '  - **Case** `day` The date matches.',
        '',
        '### `patch` `for=hold`',
        '',
        '- **Check** [report](#report)',
        '  - `passed` `covers=day`',
      ].join('\n'),
    ),
  ]
  const [record] = resolveInventory('tickets', [{ projectId: 'web', records }]).projects[0].records
  expect(record.diagnostics.map((d) => d.field)).toEqual(
    expect.arrayContaining(['Decision', 'Work']),
  )
  expect(record.checks[0].results[0].resolvedCases).toEqual([])
})

it('links only the resumption for the PR named in the pause and delivery', () => {
  const pr = 'https://github.com/example/travel/pull/'
  const records = [
    parse(
      [
        '- **Delivery** `fix` `ours` [date](' + pr + '14)',
        '- **Delivery** `fix` `ours` [time](' + pr + '15)',
        '',
        '## Undated',
        '',
        '- **Decision** `paused` `id=hold` `scope=pr-changes` [date](' + pr + '14)',
        '- **Decision** `resumed` `id=wrong` `scope=pr-changes` `replaces=hold` [time](' +
          pr +
          '15)',
        '- **Decision** `resumed` `id=resume` `scope=pr-changes` `replaces=hold` [date](' +
          pr +
          '14/files)',
      ].join('\n'),
    ),
  ]
  const [record] = resolveInventory('tickets', [{ projectId: 'web', records }]).projects[0].records
  const [hold, wrong, resume] = record.decisions
  expect(record.diagnostics).toMatchObject([{ code: 'invalid-replacement', at: wrong.at }])
  expect(wrong.predecessor).toBeUndefined()
  expect(resume.predecessor).toEqual(hold.at)
})

it('keeps competing replacements unresolved even when one appears before the original', () => {
  const record = resolveBody(
    '- **Decision** `selected` `id=next` `replaces=start` Show dates.',
    '- **Decision** `selected` `id=start` Show times.',
    '- **Decision** `selected` `id=another` `replaces=start` Show times and dates.',
  )
  expect(record.diagnostics.map((d) => d.code)).toEqual([
    'competing-replacements',
    'competing-replacements',
  ])
  expect(record.decisions.every((d) => !d.predecessor)).toBe(true)
})

it.each([
  ['resumed', 'a', 'invalid-replacement'],
  ['selected', 'missing', 'unknown-predecessor'],
])(
  'keeps the earlier choice when a later chain has a %s decision with a broken link',
  (choice, prior, code) => {
    const lines = [
      '- **Decision** `selected` `id=a` Show dates.',
      '- **Decision** `' + choice + '` `id=b` `replaces=' + prior + '` Hide dates.',
      '- **Decision** `selected` `id=c` `replaces=b` Show times.',
      '  - **Case** `time` Show the departure time.',
      '- **Decision** `selected` `id=print` `scope=paper` Print a copy.',
    ]
    const record = resolveBody(
      ...lines,
      '',
      '### `patch` `for=c`',
      '',
      '- **Check** [report](#report)',
      '  - `failed` `covers=time`',
    )
    const [a, b, c] = record.decisions
    expect(record.diagnostics).toMatchObject([{ code, at: b.at }])
    expect(c.predecessor).toEqual(b.at)
    expect(record.checks[0].results[0].resolvedCases).toEqual([c.cases[0].at])

    const other = resolveBody(...lines, '- **Decision** `selected` `id=other` Show both.')
    expect(
      other.diagnostics.filter((d) => d.code === 'competing-decisions').map((d) => d.at),
    ).toEqual([a.at, other.decisions.at(-1)?.at])
  },
)

it('reports only the last choice in a valid chain when another choice competes', () => {
  const chain = Array.from({ length: 64 }, (_, i) => {
    const replaces = i ? ' `replaces=d' + (i - 1) + '`' : ''
    return '- **Decision** `selected` `id=d' + i + '`' + replaces + ' Show date ' + i + '.'
  })
  const record = resolveBody(
    ...chain.reverse(),
    '- **Decision** `selected` `id=other` Hide all dates.',
  )
  expect(record.diagnostics).toMatchObject([
    { code: 'competing-decisions', at: record.decisions[0].at },
    { code: 'competing-decisions', at: record.decisions.at(-1)?.at },
  ])
})

it('flags an unmarked hold without applying it to the failure or retry', () => {
  const hold = '**Disposition** `review=hold` `reset` `by=reviewer` `on=2001-03-13` [note](#note)'
  const body = [
    '## Undated',
    '### `patch`',
    '- **Check** [first](#first)',
    '  - `failed` `tool=scroll`',
    '',
    '    ' + hold,
    '',
    '    > ' + hold,
    '',
    '    ~~~',
    '    ' + hold,
    '    ~~~',
    '- **Check** [retry](#retry)',
    '  - `passed` `tool=scroll`',
  ].join('\n')
  const record = parse(body)
  expect(record.diagnostics).toMatchObject([
    { field: 'Disposition', code: 'missing-list-marker', at: { line: 13 } },
  ])
  const { start, end } = record.diagnostics[0].at
  expect((summary + '\n' + body).slice(start, end)).toBe(hold)
  expect(record.checks.flatMap((check) => check.results)).toMatchObject([
    { status: 'failed', dispositions: [] },
    { status: 'passed', dispositions: [] },
  ])
})

it('flags a misplaced action under Work but leaves Options and ordinary lists alone', () => {
  const record = parse(
    [
      '- **Work** `for=trip` Compare the tickets.',
      '  ' + action,
      '  - Example',
      '- **Options** Alternatives',
      '  ' + action,
      action,
    ].join('\n'),
  )
  expect(record.diagnostics).toMatchObject([
    { code: 'invalid-child', field: 'Work', at: { line: 9 } },
  ])
  expect(record.nextActions).toMatchObject([{ when: 'now', at: { line: 13 } }])
  expect(record.work?.decisionId).toBe('trip')
})

it('reads shared references in the body without turning other prose sections into events', () => {
  const owner = parse(
    '## Undated\n### `patch`\n- **Check** [report](#report)\n  - `passed` `tool=print` `share=layout`',
  )
  const receiver = parseRecord({
    recordRef: 'other',
    directory: 'findings',
    number: '002',
    text: [
      summary.replace('5b668870', 'a1668870'),
      '- **Shared result** `summary-example`',
      '## Undated',
      '- **Decision** `selected` `id=paper` Print the date.',
      '## Related diagnostics',
      '- **Shared result** `layout` `for=paper`',
      '- **Decision** `pending` `id=example`',
      '- **Check** [example](#example)',
    ].join('\n'),
  })
  const resolve = (...records: (typeof owner)[]) =>
    resolveInventory('tickets', [{ projectId: 'web', records: [receiver, ...records] }]).projects[0]
      .records[0]
  const record = resolve(owner)
  expect(record.sharedResults).toMatchObject([
    {
      name: 'layout',
      decisionId: 'paper',
      owner: { recordRef: 'ticket', at: owner.checks[0].results[0].at },
    },
  ])
  expect(record.diagnostics).toEqual([])
  expect(record.decisions).toHaveLength(1)
  expect(record.checks).toEqual([])
  expect(resolve().diagnostics).toMatchObject([{ code: 'missing-owner', value: 'layout' }])
})

it.each(['commit/', 'pull/5/commits/'])(
  'recognizes full %s revisions with a query or fragment',
  (path) => {
    const base = 'https://github.com/example/travel/' + path
    const revision = base + 'a'.repeat(40)
    const check = (...urls: string[]) =>
      resolveBody(
        '### `patch` ' + urls.map((url) => '[revision](' + url + ')').join(' '),
        '- **Check**',
        '  - `passed` `tool=print`',
      )
    for (const suffix of ['#diff-abc', '?diff=split']) {
      const record = check(revision + suffix)
      expect(record.diagnostics).toEqual([])
      expect(record.checks[0].group?.commit?.url).toBe(revision + suffix)
    }
    for (const url of [base + 'abc#diff-abc', revision + '/other']) {
      expect(check(url).diagnostics).toMatchObject([{ code: 'missing-target' }])
    }
    const ambiguous = check(revision, base + 'b'.repeat(40) + '#diff-abc')
    expect(ambiguous.checks[0].group?.commit).toBeUndefined()
    expect(ambiguous.diagnostics.map((d) => d.code)).toContain('multiple-commits')
  },
)

it('diagnoses an unmarked case without adding it to the agreed cases', () => {
  const record = resolveBody(
    '- **Decision** `selected` `id=trip` Show dates.',
    '',
    '  **Case** `day` Both dates match.',
  )
  expect(record.diagnostics).toMatchObject([{ field: 'Case', code: 'missing-list-marker' }])
  expect(record.decisions[0].cases).toEqual([])
})
