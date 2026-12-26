import assert from 'node:assert/strict'
import test from 'node:test'
import { targetResolver } from '@kiroku/github-sync'
import { parseRecord, resolveInventory, type RecordFacts } from '@kiroku/records'
import { selectGitHubTargets } from '@kiroku/records/targets'

const resolve = targetResolver()
const pr = (n: number) => `https://github.com/example/calendar/pull/${n}`
const delivery = (role: string, url: string) =>
  `- **Delivery** \`${role}\` \`ours\` [change](${url})`
const wait = '- **Next action** `after-merge` Check Calendar.'
function record(recordRef: string, ...fields: string[]) {
  return parseRecord({
    recordRef,
    directory: 'findings',
    number: '001',
    text: ['# Calendar', '## Current summary', ...fields].join('\n'),
  })
}
function inventory(...records: RecordFacts[]) {
  return resolveInventory('source', [{ projectId: 'calendar', records }])
}

test('keep delivery roles and select only required PRs for background checks', () => {
  const a = record(
    'a',
    delivery('fix', pr(101)),
    delivery('alternative', pr(102)),
    delivery('reproduction', pr(103)),
    delivery('reference', 'https://github.com/example/calendar/issues/104'),
    delivery('fix', 'patch.diff') + ` [discussion](${pr(106)})`,
    `${wait} Also wait for [label](${pr(105)}). [Steps](notes.md)`,
    '',
    '## Undated',
    `See [history](${pr(107)}).`,
  )
  const b = record('b', delivery('reference', pr(101).replace('example', 'Example') + '/files'))
  const archived = record('old', delivery('fix', pr(108)), wait)
  archived.directory = 'archive'
  const { targets, unresolved } = selectGitHubTargets(inventory(a, b, archived), resolve)
  assert.deepEqual(unresolved, [])
  assert.deepEqual(
    targets.map((t) => t.ref.number),
    ['101', '102', '103', '104', '105'],
  )
  assert.equal(targets[3].ref.kind, 'issue')
  assert.deepEqual(
    targets[0].deliveries.map((d) => [d.recordRef, d.role]),
    [
      ['a', 'fix'],
      ['b', 'reference'],
    ],
  )
  assert.deepEqual(
    targets.filter((t) => t.waits.length).map((t) => t.ref.number),
    ['101', '105'],
  )
})

test('recompute active reasons and skip only saved merges for matching targets', () => {
  const a = record('a', delivery('fix', pr(101)), wait)
  const b = record('b', delivery('fix', pr(101)), delivery('alternative', pr(102)), wait)
  const select = () => selectGitHubTargets(inventory(a, b), resolve).targets
  assert.equal(select()[0].waits.length, 2)
  a.directory = 'archive'
  assert.equal(select()[0].waits.length, 1)
  b.directory = 'archive'
  assert.deepEqual(select(), [])
  b.directory = 'findings'
  const merged = resolve(pr(101))!
  assert.deepEqual(
    selectGitHubTargets(inventory(a, b), resolve, [merged]).targets.map((t) => t.ref.number),
    ['102'],
  )
  assert.equal(
    selectGitHubTargets(inventory(a, b), resolve, [{ ...merged, instance: 'other.example' }])
      .targets.length,
    2,
  )
})

test('do not guess between fixes or promote a reference to a merge condition', () => {
  const fixes = [delivery('fix', pr(101)), delivery('fix', pr(102))]
  const a = record('a', ...fixes, wait)
  const b = record('b', delivery('reference', pr(103)), wait)
  const c = record('c', ...fixes, `${wait} Wait for [this](${pr(102)}).`)
  const result = selectGitHubTargets(inventory(a, b, c), resolve, [resolve(pr(101))!])
  assert.deepEqual(
    result.unresolved.map((u) => u.reason),
    ['ambiguous-fixes', 'missing-fix'],
  )
  assert.deepEqual(
    result.targets.flatMap((t) => t.waits.map((w) => w.recordRef)),
    ['c'],
  )
})

test('distinguish PR links from revisions and steps in comments', () => {
  const revision = pr(102) + '/commits/' + 'a'.repeat(40)
  const item = record(
    'a',
    delivery('fix', pr(101).replace('https:', 'http:')),
    delivery('fix', revision),
    `${wait} See [steps](${pr(103)}/#issuecomment-12) and [revision](${revision}). Wait for [change](${pr(104)}).`,
  )
  const { targets, unresolved } = selectGitHubTargets(inventory(item), resolve)
  assert.deepEqual(
    targets.map((t) => [t.ref.number, t.waits.length]),
    [
      ['101', 1],
      ['104', 1],
    ],
  )
  assert.deepEqual(unresolved, [])
})

test('count fixes across hosts before narrowing to a connection', () => {
  const item = record(
    'a',
    delivery('fix', pr(101)),
    delivery('fix', pr(102).replace('github.com', 'git.example.org')),
    wait,
  )
  for (const host of ['github.com', 'git.example.org']) {
    const { targets, unresolved } = selectGitHubTargets(inventory(item), targetResolver(host))
    assert.equal(targets.length, 1)
    assert.equal(targets[0].ref.instance, host)
    assert.deepEqual(targets[0].waits, [])
    assert.equal(unresolved[0].reason, 'ambiguous-fixes')
  }
})

test('select both Files changed routes for deliveries and required merges', () => {
  for (const tab of ['files', 'changes']) {
    const item = record(
      'a',
      delivery('fix', pr(101) + '/' + tab),
      `${wait} Wait for [another fix](${pr(102)}/${tab}).`,
    )
    const { targets, unresolved } = selectGitHubTargets(inventory(item), resolve)
    assert.deepEqual(unresolved, [])
    assert.deepEqual(
      targets.map((t) => [t.ref.number, t.deliveries.length, t.waits.length]),
      [
        ['101', 1, 1],
        ['102', 0, 1],
      ],
    )
  }
})

test('keep comment deliveries on their parent threads without adding waits', () => {
  const item = record(
    'a',
    delivery('reference', pr(101) + '/changes#r123'),
    delivery('alternative', pr(101)),
    delivery('reference', 'https://github.com/example/calendar/issues/102#issuecomment-7'),
    `${wait} See [steps](${pr(103)}/changes#r456). Wait for [fix](${pr(104)}).`,
  )
  const { targets, unresolved } = selectGitHubTargets(inventory(item), resolve)
  assert.deepEqual(unresolved, [])
  assert.deepEqual(
    targets.map((t) => [t.ref.number, t.deliveries.map((d) => d.role), t.waits.length]),
    [
      ['101', ['reference', 'alternative'], 0],
      ['102', ['reference'], 0],
      ['104', [], 1],
    ],
  )
})
