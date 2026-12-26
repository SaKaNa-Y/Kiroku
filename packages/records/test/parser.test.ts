import assert from 'node:assert/strict'
import test from 'node:test'
import { parseRecord } from '@kiroku/records'

test('read a delivery and report an invalid ID without losing its source', () => {
  const url = 'https://github.com/example/calendar/pull/101'
  const text = [
    '# Calendar',
    '## Current summary',
    '- **ID** `invalid`',
    '- **Assessment** `confirmed` Date mismatch.',
    `- **Delivery** \`fix\` \`ours\` [calendar](${url})`,
  ].join('\n')
  const record = parseRecord({ text, directory: 'findings', recordRef: 'calendar', number: '001' })
  assert.equal(record.title, 'Calendar')
  assert.equal(record.deliveries[0].target?.url, url)
  assert.equal(record.diagnostics[0].at.line, 3)
})
