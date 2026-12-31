import { it, expect, vi } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { I18nextProvider } from 'react-i18next'
import type { ArchiveCorrection } from '../../../../shared/sync'
import { createTranslations } from '../../i18n'
import { InboxNavigation } from '../button'
import { ArchiveReview } from './ArchiveReview'

const change: ArchiveCorrection = {
  id: crypto.randomUUID(),
  uuid: crypto.randomUUID(),
  at: 123,
  url: 'https://github.com/example/calendar/pull/42',
  previous: 'b'.repeat(40),
  corrected: 'c'.repeat(40),
  original: 'b'.repeat(40),
  gap: false,
  cases: [
    {
      caseId: 'day',
      decisionId: 'display',
      from: 'original',
      tested: 'commit:example/calendar@' + 'a'.repeat(40),
      line: 2,
      resultLine: 1,
      missingRules: false,
      retest: false,
      status: 'match',
      checks: [{ rule: 'tree', result: 'same' }],
      current: {
        status: 'unknown',
        checks: [
          { rule: 'tree', result: 'same' },
          { rule: 'runtime', result: 'unknown' },
        ],
      },
    },
  ],
}
it.each(['en', 'zh-Hans'] as const)(
  'renders the original evidence and a separate current policy in %s',
  async (language) => {
    const i18n = await createTranslations(language)
    const html = renderToStaticMarkup(
      <I18nextProvider i18n={i18n}>
        <InboxNavigation.Provider
          value={{
            enabled: true,
            due: 0,
            open: vi.fn(),
            local: {
              collection: 'example',
              notices: [],
              open: vi.fn(),
              change: vi.fn(),
              compare: vi.fn(),
            },
          }}
        >
          <ArchiveReview change={change} lines={['Pass on A', 'Reuse on B']} />
        </InboxNavigation.Provider>
      </I18nextProvider>,
    )
    for (const part of [
      change.previous,
      change.corrected,
      change.cases[0].tested,
      '<mark>Pass on A</mark>',
      '<mark>Reuse on B</mark>',
    ])
      expect(html).toContain(part)
    const english = language === 'en'
    expect(html).toContain(english ? 'Conditions met' : '符合条件')
    expect(html).toContain(english ? 'Current policy' : '当前规则')
    expect(html).toContain(english ? 'Retry comparison' : '重试比较')
    expect(html).not.toContain('archiveReview.')
  },
)
