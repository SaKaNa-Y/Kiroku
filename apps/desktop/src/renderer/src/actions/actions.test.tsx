import { renderToStaticMarkup } from 'react-dom/server'
import { I18nextProvider } from 'react-i18next'
import { it, expect, vi } from 'vitest'
import { createTranslations } from '../i18n'
import type { ActionPlan } from '../../../shared/actions'
import { Confirmation } from './index'

const source = {
  id: 'PR_86',
  repo: 'demo/transit',
  number: 86,
  head: 'b'.repeat(40),
  source: 'mika/transit',
  branch: 'topic/travel',
}

async function preview(plan: ActionPlan) {
  return renderToStaticMarkup(
    <I18nextProvider i18n={await createTranslations('en')}>
      <Confirmation plan={plan} login="mika" confirm={vi.fn()} cancel={vi.fn()} />
    </I18nextProvider>,
  )
}

it('names the merge method and distinguishes repository automation from a manual deletion', async () => {
  const html = await preview({
    ...source,
    kind: 'merge',
    methods: ['SQUASH', 'REBASE'],
    base: 'a'.repeat(40),
    baseName: 'main',
    automaticDeletion: true,
  })
  expect(html).toContain('@mika · demo/transit #86')
  expect(html).toContain('mika/transit:topic/travel')
  expect(html).toContain('demo/transit:main')
  expect(html).toContain('GitHub may delete the source branch automatically')
  expect(html).toContain('Squash and merge')
  expect(html).toContain('Rebase and merge')
  expect(html).not.toContain('Create merge commit')
  expect(html).not.toContain('Delete remote branch')
})

it('shows the exact remote deletion target apart from the merge commit', async () => {
  const mergeCommit = 'd'.repeat(40)
  const html = await preview({
    ...source,
    kind: 'cleanup',
    mergeCommit,
    mergedAt: '2026-01-01T01:00:00Z',
  })
  expect(html).toContain('mika/transit:topic/travel')
  expect(html).toContain(source.head)
  expect(html).toContain(mergeCommit)
  expect(html).toContain('Delete remote branch')
  expect(html).not.toContain('Merge method')
})

it('explains the scope and cost of the specific rerun before confirmation', async () => {
  const html = await preview({
    ...source,
    kind: 'rerun',
    run: { id: 428, number: 94, attempt: 2, name: 'CI', sha: source.head },
    failed: ['Tests <script>'],
  })
  expect(html).toContain('CI · Run #94 · Attempt 2')
  expect(html).toContain('Tests &lt;script&gt;')
  expect(html).toContain('dependent jobs')
  expect(html).toContain('charges')
  expect(html).toContain('Rerun failed jobs')
})
