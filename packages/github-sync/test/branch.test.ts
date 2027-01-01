import assert from 'node:assert/strict'
import { test } from 'node:test'
import { exchange } from '#src/work-transport'

test('accepts a branch as a single encoded policy parameter only on GitHub repository reads', async (t) => {
  const calls: string[] = []
  t.mock.method(globalThis, 'fetch', async (url: string) => {
    calls.push(url)
    return new Response('{}')
  })
  let sent = 0
  const read = (path: string) =>
    exchange('fixture', {
      method: 'GET',
      signal: new AbortController().signal,
      path,
      mutation: false,
      dispatch() {
        sent++
      },
    })
  const root = '/repos/example/transit'
  const branch = encodeURIComponent('feature/夜間')
  for (const part of ['branches', 'rules/branches']) {
    const path = root + '/' + part + '/' + branch
    await read(path)
    assert.equal(calls.at(-1), 'https://api.github.com' + path)
  }
  for (const value of [
    '../outside',
    'a/../b',
    'a?x=1',
    'a#b',
    'bad\\name',
    'a\nb',
    'hidden\u200bname',
    'a//b',
  ]) {
    assert.throws(() => read(root + '/rules/branches/' + encodeURIComponent(value)), TypeError)
  }
  assert.throws(() => read(root + '/branches/%zz'), TypeError)
  assert.throws(() => read(root + '/actions/runs/' + branch), TypeError)
  const rules = root + '/rules/branches/' + branch
  await read(rules + '?page=2')
  assert.equal(calls.at(-1), 'https://api.github.com' + rules + '?page=2')
  assert.throws(() => read(rules + '?page=2&ref=other'), TypeError)
  assert.throws(() => read(root + '/branches/' + branch + '?page=2'), TypeError)
  assert.equal(sent, 3)
})
