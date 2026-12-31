import { renderToStaticMarkup } from 'react-dom/server'
import { I18nextProvider } from 'react-i18next'
import { expect, it, vi } from 'vitest'
import type { Account } from '../../../shared/accounts'
import type { OfflineConversation, OfflineList, SavedHeader } from '../../../shared/offline'
import { createTranslations } from '../i18n'
import { OfflineControls, OfflineManager, OfflineTracker, LibraryView } from './index'
import type { useLibrary } from './useLibrary'

const header: SavedHeader = {
  id: 'PR_61',
  repo: 'sample/train',
  number: 61,
  pull: true,
  title: 'Fictional train schedule',
  state: 'OPEN',
  author: 'ava',
  updatedAt: '2026-11-01T01:00:00Z',
  comments: 1,
  head: 'a'.repeat(40),
}
const saved = Date.parse('2026-11-01T01:15:00Z')
const copy = {
  locked: false as const,
  header,
  syncedAt: saved,
  diff: true,
  missingPatches: 1,
  bytes: 3456,
  revision: 'v1',
}
const list: OfflineList = {
  follows: 0,
  attention: 0,
  copies: 1,
  bytes: 3900,
  cards: [{ key: 'first', copy }],
}
const message = {
  id: 'post',
  author: 'ava',
  createdAt: header.updatedAt,
  body: '![Remote image](https://files.invalid/image.png)',
}
const conversation: OfflineConversation = {
  body: '[Open](https://links.invalid/redirect)\n\n<script>alert(1)</script>',
  comments: [message],
  reviews: [{ ...message, id: 'review', body: 'Submitted review', state: 'APPROVED' }],
  threads: [
    {
      id: 'thread',
      path: 'src/schedule.ts',
      line: 8,
      originalLine: null,
      isResolved: false,
      isOutdated: true,
      comments: [message],
    },
  ],
  files: [
    {
      path: 'src/schedule.ts',
      version: '1',
      status: 'modified',
      additions: 1,
      deletions: 0,
      hunks: [],
    },
  ],
}
const opened = { key: 'first', revision: 'v1', conversation }
const run = vi.fn()
const open = vi.fn()
const library: ReturnType<typeof useLibrary> = {
  list,
  offline: false,
  busy: false,
  run,
  back: () => {},
}

async function render(language: 'en' | 'zh-Hans', state: typeof library) {
  const i18n = await createTranslations(language)
  return renderToStaticMarkup(
    <I18nextProvider i18n={i18n}>
      <LibraryView library={state} open={open} />
    </I18nextProvider>,
  )
}

it('renders an inert local transcript with revision, scope, gaps, threads and both languages', async () => {
  const en = await render('en', { ...library, opened, offline: true })
  expect(en).toContain('Fictional train schedule')
  expect(en).toContain('Last synced')
  expect(en).toContain(header.head)
  expect(en).toContain('Logs, attachments and drafts are excluded')
  expect(en).toContain('Files without a complete patch · 1')
  expect(en).toContain('Submitted review')
  expect(en).toContain('Remote image')
  expect(en).toContain('src/schedule.ts')
  expect(en).not.toMatch(/<(?:script|a|img|iframe)\b|https:|offlineWork\./)
  const chinese = await render('zh-Hans', { ...library, opened })
  expect(chinese).toContain('已保存副本 · 只读')
  expect(chinese).toContain('评审讨论')
  expect(chinese).toContain('已批准')
  expect(chinese).toContain('文件差异')
  expect(chinese).not.toContain('offlineWork.')
  expect(run).not.toHaveBeenCalled()
  expect(open).not.toHaveBeenCalled()
})

it('conceals an active reader as soon as the listed copy is locked or replaced', async () => {
  const locked = await render('en', {
    ...library,
    opened,
    list: {
      ...list,
      cards: [
        {
          key: 'first',
          copy: { locked: true, revision: 'v1', bytes: 3456 },
        },
      ],
    },
  })
  expect(locked).toContain('Content hidden')
  expect(locked).toContain('Delete copy')
  expect(locked).toContain('Verify access and update')
  expect(locked).toContain('32 MiB')
  expect(locked).not.toMatch(/Fictional|sample|schedule|Submitted|Read saved copy/)
  const replaced = await render('en', { ...library, opened: { ...opened, revision: 'old' } })
  expect(replaced).toContain('Read saved copy')
  expect(replaced).not.toContain('Submitted review')
})

it('separates attention and read history from encrypted copy actions', async () => {
  const state = {
    ...library,
    list: {
      ...list,
      follows: 1,
      attention: 1,
      cards: [
        {
          key: 'first',
          copy,
          follow: {
            locked: false as const,
            header,
            lastRead: saved,
            checkedAt: saved + 60000,
            changes: ['head' as const],
          },
        },
      ],
    },
  }
  const en = await render('en', state)
  expect(en).toContain('Changed since last read · 1')
  expect(en).toContain('New revision')
  expect(en).toContain('Last read')
  expect(en).toContain('Stop following')
  expect(en).not.toContain('Delete copy')
  const unknown = await render('en', {
    ...state,
    list: {
      ...state.list,
      attention: 0,
      cards: [
        {
          key: 'first',
          follow: { locked: false, header, lastRead: undefined, checkedAt: saved, changes: [] },
        },
      ],
    },
  })
  expect(unknown).toContain('Open the conversation to start tracking changes')
  expect(unknown).not.toMatch(/Last read|No changes since/)
  expect(await render('zh-Hans', state)).toContain('检查更新')
})

it('mounts account-bound entry points without exposing unverified item text before the local gate runs', async () => {
  const account: Account = {
    host: 'github.com',
    id: 44,
    login: 'casey',
    version: 'a',
    method: 'classic',
    state: 'connected',
    notifications: 'unknown',
  }
  const i18n = await createTranslations('en')
  const html = renderToStaticMarkup(
    <I18nextProvider i18n={i18n}>
      <OfflineControls
        account={account}
        item={{
          ...header,
          mine: false,
          pull: null,
          url: 'https://github.com/sample/train/issues/61',
        }}
      />
      <OfflineManager account={account} open={open} />
      <OfflineTracker account={account} />
    </I18nextProvider>,
  )
  expect(html).toContain('Follow on this device')
  expect(html).toContain('Save for offline reading')
  expect(html).not.toMatch(/Fictional|sample|schedule/)
})
