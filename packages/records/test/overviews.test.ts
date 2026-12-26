import assert from 'node:assert/strict'
import test from 'node:test'
import remarkParse from 'remark-parse'
import { unified } from 'unified'
import { readCollection, type CollectionSource } from '@kiroku/records'
import { canReplaceOverview, renderOverviews } from '@kiroku/records/sync'

const date = '2026-04-07T09:08:07Z'
const pr = 'https://github.com/example/calendar/pull/101'
const issue = 'https://github.com/example/calendar/issues/101'
const project = 'apps/travel (web)'
const page = project + '/README.md'
const first = project + '/findings/001-cost #1/record.md'

function source() {
  const paths = new Map([
    [
      'records.json',
      JSON.stringify({
        type: 'records',
        schemaVersion: 1,
        id: 'example',
        projects: [
          { id: 'web', path: project, name: 'Travel | [web](fake)' },
          { id: 'empty', path: 'empty' },
        ],
      }),
    ],
    ['empty/.gitkeep', ''],
    [first, record('fix')],
    [project + '/improvements/002-cost/record.md', record('reproduction')],
    [project + '/archive/003-cost/record.md', record('reference', true)],
  ])
  const reader: CollectionSource = {
    label: 'offline',
    async directoryChain(path) {
      return [path]
    },
    async listDirectory(path) {
      const prefix = path ? path + '/' : ''
      const children = new Set(
        [...paths.keys()]
          .filter((key) => key.startsWith(prefix))
          .map((key) => key.slice(prefix.length).split('/')[0]),
      )
      return [...children].map((name) => ({
        name,
        identity: prefix + name,
        kind: paths.has(prefix + name) ? 'file' : 'directory',
      }))
    },
    async readSourceFile(path) {
      const text = paths.get(path)!
      return { text, identity: path, digest: text, size: text.length }
    },
  }
  return { reader, paths }
}

function record(role: string, archived = false) {
  return [
    '# Cost <img src=x> for [trains](ignored)',
    '## Current summary',
    '- **ID** `' + crypto.randomUUID() + '`',
    '- **Assessment** `confirmed` Check costs.',
    archived && '- **Archive** `finding` `unresolved` No tests.',
    '- **Delivery** `' + role + '` `external` [Change](' + pr + '#issuecomment-10).',
    role === 'fix' && '- **Next action** `after-merge` Check [another change](' + pr + '2).',
  ]
    .filter(Boolean)
    .join('\n')
}

function snapshots(merged: boolean) {
  return new Map<string, string | null>([
    ['empty', null],
    [
      'web',
      JSON.stringify({
        schemaVersion: 1,
        targets: {
          [pr]: merged
            ? { state: 'merged', observedAt: date, mergedAt: date }
            : { state: 'open', observedAt: date, isDraft: true },
          [pr + '2']: { state: 'closed', observedAt: date, closedAt: date },
          [issue]: { state: 'open', observedAt: date },
        },
      }),
    ],
  ])
}

test('rebuild both levels offline from shared facts without changing the record outcomes', async () => {
  const { reader } = source()
  const collection = await readCollection(reader)
  assert.deepEqual(collection.report.diagnostics, [])
  const original = structuredClone(collection)
  const introductions = new Set(['web'])
  const before = renderOverviews(collection, snapshots(false), introductions)
  const after = renderOverviews(collection, snapshots(true), introductions)
  assert.deepEqual(collection, original)
  assert.deepEqual(
    after,
    renderOverviews(await readCollection(reader), snapshots(true), introductions),
  )
  assert.deepEqual([...after.keys()].sort(), ['README.md', page, 'empty/README.md'])
  assert.match(before.get(page)!, /open draft/)
  assert.match(before.get('README.md')!, /1 open, 0 merged, 1 closed/)
  assert.match(after.get('README.md')!, /1 \| 1 \| 0 \| 1 \| 0 open, 1 merged, 1 closed/)
  assert.ok(
    after
      .get('README.md')!
      .includes('[Travel \\| \\[web\\](fake)](apps/travel%20%28web%29/README.md)'),
  )
  assert.doesNotMatch(after.get('empty/README.md')!, /ABOUT.md|merged/)
  const text = after.get(page)!
  assert.ok(text.includes('[All projects](../../README.md)'))
  assert.ok(text.includes('[Introduction](ABOUT.md)'))
  assert.ok(text.includes('findings/001-cost%20%231/record.md'))
  const tree = unified().use(remarkParse).parse(text)
  assert.doesNotMatch(
    JSON.stringify(tree.children.slice(1)),
    /"type":"(?:html|image)"|ignored|issues\/101/,
  )
  assert.equal(text.split('merged at ' + date).length - 1, 3)
  assert.match(text, /\(fix, required merge\)/)
  assert.match(text, /\(required merge\) · closed/)
  assert.match(text, /\(reproduction\) · merged/)
  assert.match(text, /archive\/003-cost\/record.md\) · unresolved\n  - .*\(reference\) · merged/)
})

test('keep separate observations of the same pull request in each project', async () => {
  const { reader, paths } = source()
  paths.set('empty/findings/001-other/record.md', record('reference'))
  const collection = await readCollection(reader)
  const files = snapshots(true)
  const earlier = '2026-04-06T09:08:07Z'
  files.set(
    'empty',
    JSON.stringify({
      schemaVersion: 1,
      targets: { [pr]: { state: 'open', isDraft: true, observedAt: earlier } },
    }),
  )

  const views = renderOverviews(collection, files, new Set())
  assert.ok(views.get(page)!.includes(`(${pr}) (reference) · merged at ${date}`))
  assert.ok(
    views.get('empty/README.md')!.includes(`(${pr}) (reference) · open draft at ${earlier}`),
  )
  const root = views.get('README.md')!
  assert.match(root, /Travel .*0 open, 1 merged, 1 closed/)
  assert.match(root, /\[empty\].*1 open, 0 merged, 0 closed/)
})

test('protect authored, edited, moved and foreign pages', async () => {
  const collection = await readCollection(source().reader)
  const views = renderOverviews(collection, snapshots(true), new Set())
  for (const [path, text] of views) {
    assert.equal(canReplaceOverview(path, null), true)
    assert.equal(canReplaceOverview(path, text), true)
    assert.equal(canReplaceOverview(path, text + 'A note'), false)
    assert.equal(canReplaceOverview('other/README.md', text), false)
    assert.equal(canReplaceOverview(path, '# Introduction'), false)
    assert.equal(canReplaceOverview(path, '<!-- Generated elsewhere -->\n\n# Records'), false)
  }
  assert.equal(canReplaceOverview('../README.md', null), false)
  assert.equal(canReplaceOverview('ABOUT.md', null), false)
})

test('do not publish incomplete views for inaccessible, damaged or newer data', async () => {
  const { reader, paths } = source()
  const collection = await readCollection(reader)
  const files = snapshots(true)
  const render = () => renderOverviews(collection, files, new Set())
  files.delete('web')
  assert.throws(render, /Missing snapshot/)
  for (const invalid of ['{', '{"schemaVersion":2}']) {
    files.set('web', invalid)
    assert.throws(render, /damaged or unsupported/)
  }
  files.set('web', null)
  assert.doesNotMatch(render().get(page)!, /github-status|merged|ABOUT.md/)
  paths.set(first, '# Missing fields')
  const incomplete = await readCollection(reader)
  assert.throws(() => renderOverviews(incomplete, files, new Set()), /diagnostics/)
  collection.files.clear()
  assert.throws(render, /inventory/)
})

test('keep existing project detail warnings and use the declared path as the label', async () => {
  const { reader, paths } = source()
  const declaration = JSON.parse(paths.get('records.json')!)
  Object.assign(declaration.projects[1], { name: '   ', repositoryUrl: 'invalid' })
  paths.set('records.json', JSON.stringify(declaration))
  const collection = await readCollection(reader)
  assert.deepEqual(collection.report.diagnostics.map((d) => d.code).sort(), [
    'INVALID_NAME',
    'INVALID_REPOSITORY',
  ])
  const views = renderOverviews(collection, snapshots(true), new Set())
  assert.match(views.get('README.md')!, /\[empty\]\(empty\/README.md\)/)
  assert.match(views.get(page)!, /merged/)
})
