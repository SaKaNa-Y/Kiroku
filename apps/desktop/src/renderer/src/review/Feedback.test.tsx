import { renderToStaticMarkup } from 'react-dom/server'
import { I18nextProvider } from 'react-i18next'
import { expect, it, vi } from 'vitest'
import { createTranslations } from '../i18n'
import { UnavailableReplies } from './Discussion'
import { ReviewFeedback } from './Feedback'
import { writeReceipt, type Receipt, type Status } from './useReview'

async function render(receipt: Receipt, status?: Status) {
  return renderToStaticMarkup(
    <I18nextProvider i18n={await createTranslations('en')}>
      <ReviewFeedback
        receipt={receipt}
        status={status}
        busy={false}
        expired={status === 'unavailable'}
        refresh={vi.fn()}
        retrySave={vi.fn()}
      />
    </I18nextProvider>,
  )
}

it('keeps a confirmed write distinct from a subsequent refresh failure', async () => {
  const receipt = writeReceipt({ kind: 'comment' }, { kind: 'sent', completed: 1 })
  const html = await render(receipt, 'unavailable')
  expect(html).toContain('GitHub confirmed the action.')
  expect(html).toContain('Could not load this review.')
  expect(html).toContain('Showing the previous review.')
  expect(html).not.toContain('GitHub did not confirm')
})

it('reports only acknowledged appends and never reports a write for an incomplete read', async () => {
  const action = { kind: 'pending' as const, selected: ['one', 'two', 'three'] }
  const noWrites = await render(writeReceipt(action, { kind: 'error', reason: 'incomplete' }))
  expect(noWrites).toContain('GitHub returned only part of the review.')
  expect(noWrites).not.toContain('succeeded')
  const partial = await render(
    writeReceipt(action, { kind: 'error', reason: 'partial', completed: 2 }),
  )
  expect(partial).toContain('GitHub confirmed 2 of the selected comments.')
  const interrupted = await render(
    writeReceipt(action, { kind: 'error', reason: 'uncertain', completed: 1 }),
  )
  expect(interrupted).toContain('GitHub confirmed 1 of the selected comments.')
  expect(interrupted).toContain('Check its status')
})

it('shows an inaccessible reply for copying or explicit removal without a publication control', async () => {
  const reply = {
    thread: 'T1',
    body: 'Recovered private note',
    revision: { head: 'a'.repeat(40), base: 'b'.repeat(40) },
  }
  const html = renderToStaticMarkup(
    <I18nextProvider i18n={await createTranslations('en')}>
      <UnavailableReplies replies={[reply]} discard={vi.fn()} />
    </I18nextProvider>,
  )
  expect(html).toContain('Recovered private note')
  expect(html).toContain('Copy reply')
  expect(html).toContain('Discard reply draft')
  expect(html).not.toContain('Preview reply')
})
