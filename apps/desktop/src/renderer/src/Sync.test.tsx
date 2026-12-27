import { renderToStaticMarkup } from 'react-dom/server'
import { I18nextProvider } from 'react-i18next'
import { expect, it } from 'vitest'
import { syncRequest, type SyncState } from '../../shared/sync'
import type { CollectionView } from '../../shared/bridge'
import { createTranslations } from './i18n'
import Sync from './Sync'
import { PreviewFiles, SyncActivity } from './SyncActivity'

const view: CollectionView = {
  viewId: '66918b34-67d7-4e08-ae1e-be73e2f21e01',
  collection: { sourceId: 'example', label: 'Calendar' },
  report: { root: 'calendar', version: 1, diagnostics: [], ignored: [] },
  projects: [{ projectId: 'work', path: 'work', label: 'My work', recordCount: 1 }],
}
const state: SyncState = {
  folder: '/example/calendar',
  grants: {
    managed: true,
    read: true,
    write: true,
    commit: true,
    frequency: 'auto',
    privateSources: [],
  },
  stage: 'preview',
  pending: 1,
  preview: {
    id: '01fa3725-c7be-4677-b5fa-69fb9d9c7190',
    revised: true,
    changes: [
      {
        projectId: 'work',
        path: 'work/github-status.json',
        before: '{}',
        after: null,
        targets: ['https://github.com/example/calendar/pull/123'],
        revised: true,
      },
      {
        projectId: '',
        path: 'README.md',
        before: null,
        after: '<script>test</script>',
        targets: [],
      },
    ],
  },
  problems: [
    { reason: 'access-changed', url: 'https://github.com/example/calendar/pull/999' },
    { reason: 'unknown-secret' },
  ],
  latestManual: { at: 1777888888888, checked: 2, changed: 0 },
  latestChange: { at: 1777777777777, checked: 1, changed: 1, commit: '123abc456def' },
  destination: 'private',
}
function noop() {}

it('switches languages for the toolbar, preview, warnings and separate sync summaries', async () => {
  const i18n = await createTranslations('en')
  const render = () =>
    renderToStaticMarkup(
      <I18nextProvider i18n={i18n}>
        <Sync view={view} disabled={false} navigate={noop} refresh={noop} />
        <SyncActivity
          view={view}
          state={{
            ...state,
            preview: { ...state.preview!, changes: [] },
            grants: { ...state.grants, verifyRemote: true },
          }}
          busy={false}
          save={noop}
          retry={noop}
          dismiss={noop}
          review={noop}
        />
        <PreviewFiles view={view} changes={state.preview!.changes} />
      </I18nextProvider>,
    )
  const en = render()
  expect(en).toContain('aria-label="Sync activity"')
  expect(en).toContain('Access changed.')
  expect(en).toContain('Review the marked files again.')
  expect(en).toContain('Delete · work/github-status.json')
  expect(en).toContain('Save all changes')
  expect(en).toContain('Last manual sync')
  expect(en).toContain('Last sync with changes')
  expect(en).toContain('Checked 2')
  expect(en).toContain('Automatic (recommended)')
  expect(en).toContain('example/calendar/pull/123')
  await i18n.changeLanguage('zh-Hans')
  const zh = render()
  expect(zh).toContain('aria-label="同步活动"')
  expect(zh).toContain('访问权限已改变')
  expect(zh).toContain('请重新检查标记的文件')
  expect(zh).toContain('删除 · work/github-status.json')
  expect(zh).toContain('保存全部更改')
  expect(zh).toContain('上次手动同步')
  expect(zh).toContain('上次有更改的同步')
  expect(zh).toContain('已检查 2 项')
  expect(zh).toContain('自动（推荐）')
  expect(zh).toContain('允许保存以下仓库的非公开状态')
  expect(zh).toContain('在启动、唤醒、授权保存非公开状态和同步时向 GitHub 查询推送目标的可见性')
  expect(zh).toContain('无法完成此项检查')
  for (const html of [en, zh]) {
    expect(html).toContain('123abc456d')
    expect(html).toContain('&lt;script&gt;')
    expect(html).not.toMatch(/unknown-secret|<script>|<a\s|sync\.stage\./)
  }
})

it('explains a delayed retry without offering private writes to an unknown destination', async () => {
  const i18n = await createTranslations('zh-Hans')
  const html = renderToStaticMarkup(
    <I18nextProvider i18n={i18n}>
      <SyncActivity
        view={view}
        state={{
          ...state,
          stage: 'waiting',
          preview: undefined,
          retryAt: 1777888888888,
          retryScheduled: true,
          destination: 'unknown',
          problems: [{ reason: 'rate_limited' }],
        }}
        busy={false}
        save={noop}
        retry={noop}
        dismiss={noop}
        review={noop}
      />
    </I18nextProvider>,
  )
  expect(html).toContain('下次重试时间')
  expect(html).toContain('已达到 GitHub 请求上限')
  expect(html).toContain('重试同步')
  expect(html).toContain('仅保存公开状态')
  expect(html).not.toContain('<textarea')
  expect(html).not.toContain('保存全部更改')
})

it('rejects grants that bypass management and private repository validation', () => {
  const configure = { action: 'configure', viewId: view.viewId, grants: state.grants }
  expect(syncRequest.safeParse(configure).success).toBe(true)
  for (const change of [
    { managed: false },
    { write: false },
    { read: false },
    { privateSources: ['https://github.com/example/..'] },
    { privateSources: ['https://example.org/owner/name'] },
    { privateSources: ['https://github.com/owner/name?token=secret'] },
    { write: false, commit: false, privateSources: ['https://github.com/owner/name'] },
  ]) {
    expect(
      syncRequest.safeParse({ ...configure, grants: { ...state.grants, ...change } }).success,
    ).toBe(false)
  }
  expect(
    syncRequest.safeParse({
      ...configure,
      grants: { ...state.grants, managed: false, write: false, commit: false, frequency: 'off' },
    }).success,
  ).toBe(true)
})

it('hides previous private preview and commit details when read access stops', async () => {
  const i18n = await createTranslations('en')
  const html = renderToStaticMarkup(
    <I18nextProvider i18n={i18n}>
      <SyncActivity
        view={view}
        state={{
          ...state,
          dismissible: crypto.randomUUID(),
          grants: { ...state.grants, read: false, frequency: 'off' },
        }}
        busy={false}
        save={noop}
        retry={noop}
        dismiss={noop}
        review={noop}
      />
    </I18nextProvider>,
  )
  expect(html).toContain('Access changed')
  expect(html).toContain('End task and reset sync')
  expect(html).not.toMatch(/123abc456d|pull\/123|pull\/999|Save all changes/)
})
