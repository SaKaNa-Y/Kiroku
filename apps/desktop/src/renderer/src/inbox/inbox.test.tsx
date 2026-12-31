import { expect, it, vi } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { I18nextProvider } from 'react-i18next'
import { Rules } from './Rules'
import { Details } from './Details'
import { Result } from './Controls'
import { layout } from './review'
import { defaults, type RuleSettings } from '../../../shared/inbox'
import { createTranslations } from '../i18n'
import { Inbox, type InboxThread, type RecordInbox, type RecordNotice } from './index'
import { perform, plan } from './actions'
import {
  bookmarkRows,
  adjacent,
  choices,
  currentPicks,
  counts,
  entryKey,
  groups,
  range,
  selectedRows,
  shortcut,
  type Entry,
  type Filter,
} from './model'

const now = Date.parse('2026-02-04T12:00:00Z')
const filter: Filter = { group: 'date', source: 'all', view: 'all', scope: 'all', query: '' }
const one: InboxThread = {
  id: '7501',
  title: 'Request review',
  repo: 'example/calendar',
  kind: 'PullRequest',
  number: 58,
  reason: 'review_requested',
  unread: true,
  done: false,
  updatedAt: '2026-02-03T16:00:00Z',
}
const notice: RecordNotice = {
  id: 'a',
  repo: 'Example/Calendar',
  pull: 58,
  title: 'Ready to retest',
  description: 'Start the test with the new build.',
  unread: true,
  done: false,
  updatedAt: '2026-02-03T10:00:00Z',
}
const github: Entry = { source: 'github', item: one }
const local: Entry = { source: 'records', item: notice }
const other: Entry = {
  source: 'github',
  item: {
    ...one,
    id: '7502',
    repo: 'example/transit',
    updatedAt: '2026-01-29T11:00:00Z',
  },
}
const ci: Entry = {
  source: 'github',
  item: {
    ...one,
    id: '7503',
    kind: 'CheckSuite',
    reason: 'ci_activity',
    updatedAt: '2026-02-04T11:00:00Z',
  },
}
const items = [local, github, other, ci]
const rows = (input: Entry[], change: Partial<Filter> = {}) =>
  groups(input, { ...filter, ...change }, now).flatMap((group) => group.rows)

it('keeps a retry on its saved Records row without retaining an unverified GitHub entry', () => {
  const feed = {
    threads: [{ ...one, saved: true }],
    permissions: { read: true, manual: false, automatic: false },
    receivedAt: now,
    persistent: true,
    more: { active: false, done: false },
    partial: false,
    donePartial: false,
  }
  const { links, retries: healthy } = bookmarkRows(new Map(), feed)
  const missing = { ...feed, threads: [], unavailableBookmarks: [one.id] }
  const { retries } = bookmarkRows(links, missing)
  const item: Entry = { source: 'records', item: { ...notice, saved: true } }
  const [section] = groups([item], { ...filter, view: 'saved' }, now, undefined, retries)
  expect(section.rows[0]).toMatchObject({
    id: links.get(one.id),
    title: notice.title,
    entries: [item],
  })
  expect(bookmarkRows(new Map(), missing).links.size).toBe(0)
  expect(bookmarkRows(retries, { ...feed, threads: [] }).links.size).toBe(0)
  const separate = [
    item,
    { source: 'records' as const, item: { ...item.item, id: 'b', group: 'another' } },
    { source: 'github' as const, item: feed.threads[0] },
  ]
  const [results] = groups(
    separate,
    { ...filter, view: 'saved', query: 'retest' },
    now,
    undefined,
    healthy,
  )
  expect(results.rows).toHaveLength(2)
  expect(results.rows.every((row) => row.entries.length === 1)).toBe(true)
  expect(
    counts([], now, [
      { id: one.id, remindAt: now - 5 },
      { id: '151', remindAt: now + 5 },
    ]),
  ).toMatchObject({ due: 1, github: 0 })
})

it('drops stale picks after a denial without selecting new activity or pausing future polls', () => {
  const original = new Set([entryKey(github), entryKey(local)])
  expect(currentPicks(original, new Set([entryKey(local)]))).toEqual(new Set([entryKey(local)]))
  const picked = currentPicks(original, new Set())
  expect(picked.size).toBe(0)
  expect(currentPicks(picked, original).size).toBe(0)
})

it('groups by the direct PR, independent of ordering, title matches and CI subjects', () => {
  const list = rows(items)
  expect(list.map((row) => row.entries.length)).toEqual([1, 2, 1])
  expect(list[1].title).toBe(one.title)
  expect(list[1].entries).toEqual([local, github])
  expect(rows(items, { source: 'github' }).map((row) => row.entries.length)).toEqual([1, 1, 1])
  expect(rows(items, { source: 'records' })[0].title).toBe(notice.title)
  expect(rows(items, { scope: 'ci' })[0].entries).toEqual([ci])
  const unrelated: Entry = { source: 'records', item: { ...notice, pull: undefined } }
  expect(rows([github, unrelated])).toHaveLength(2)
  const later: Entry = { source: 'records', item: { ...notice, id: 'later', group: 'later' } }
  expect(rows([local, later])).toHaveLength(2)
  expect(rows([local, later, github])).toHaveLength(1)
  expect(rows([local, later, github], { source: 'records' })).toHaveLength(2)
})

it('takes the next visible summary across groups, skips hidden rows and stops at the end', () => {
  const list = rows(items)
  expect(adjacent(list, undefined, 1)).toBe(list[0])
  expect(adjacent(list, list[1].id, 1)).toBe(list[2])
  expect(adjacent(list, list[2].id, 1)).toBeUndefined()
  expect(adjacent(list, list[0].id, -1)).toBeUndefined()
  expect(adjacent(list, 'missing', 1)).toBeUndefined()
  const visible = rows(items, { query: 'calendar' })
  expect(adjacent(visible, visible[1].id, 1)).toBeUndefined()
  expect(adjacent([list[0], list[2]], list[0].id, 1)).toBe(list[2])
  expect(other.item.unread).toBe(true)
})

it('keeps later arrivals, hidden sources and new versions outside the original selection', () => {
  const readLocal: Entry = { source: 'records', item: { ...notice, unread: false } }
  const list = rows([github, readLocal, other], { view: 'unread' })
  expect(plan('done', list, true).targets).toEqual([github, other])
  const ids = new Set(
    range(list, list[0].id, list[1].id).flatMap((row) => row.entries.map(entryKey)),
  )
  expect(plan('done', selectedRows(rows(items), ids), true).targets).toEqual([github, other])
  const next: Entry = { source: 'github', item: { ...one, updatedAt: '2026-02-04T12:00:00Z' } }
  expect(plan('done', selectedRows(rows([next, local, ci]), ids), true).targets).toEqual([])
})

it('preserves the active source after partial success and excludes unconfirmed items from retry', async () => {
  const change = vi.fn(async () => true)
  const records: RecordInbox = { collection: 'one', notices: [notice], open: vi.fn(), change }
  const send = vi
    .fn()
    .mockResolvedValueOnce({ outcome: 'ok', ticket: 'verified' })
    .mockResolvedValueOnce({ outcome: 'failed' })
    .mockResolvedValueOnce({ outcome: 'unknown' })
  const task = plan('done', rows([github, local, other]), true)
  const result = await perform(task, send, () => items, records)
  expect(result).toMatchObject({ succeeded: 1, failed: [github], unknown: [other] })
  await perform(
    { ...task, targets: result.failed },
    send.mockResolvedValue({ outcome: 'ok' }),
    () => items,
    records,
  )
  expect(change).toHaveBeenCalledTimes(1)
  expect(send.mock.calls[0][0]).toMatchObject({
    kind: 'batch',
    action: 'done',
    targets: [{ id: '7501' }, { id: '7502' }],
  })
  expect(send.mock.calls[2][0].ticket).toBe('verified')
  expect(send.mock.calls.slice(1).map(([input]) => input.id)).toEqual(['7501', '7502', '7501'])
})

it('stops a batch when the original scope closes', async () => {
  let active = true
  const send = vi.fn(async () => {
    active = false
    return { outcome: 'ok' as const }
  })
  await perform(plan('done', rows([github, other]), true), send, () => (active ? items : undefined))
  expect(send).toHaveBeenCalledTimes(1)
})

it('counts GitHub snoozes as unread, excludes local snoozes and counts both due reminders once', () => {
  const future = [github, local].map(
    (entry) => ({ ...entry, item: { ...entry.item, remindAt: now + 1 } }) as Entry,
  )
  expect(counts(future, now)).toEqual({ github: 1, records: 0, snoozed: 1, due: 0 })
  expect(counts(future, now + 1)).toEqual({ github: 1, records: 1, snoozed: 0, due: 2 })
  expect(rows(future)).toEqual([])
  expect(rows(future, { view: 'snoozed' })).toHaveLength(1)
  const sunday = new Date(2026, 1, 8, 16, 30).getTime()
  const times = choices(sunday)
  expect(times.hour.until).toBe(sunday + 3600000)
  expect(times.tomorrow.until).toBe(new Date(2026, 1, 9, 9).getTime())
  expect(times.monday).toBeUndefined()
})

it('recognizes Option-X on macOS and skips repeats, composition and conflicting chords', () => {
  const event = {
    key: '≈',
    code: 'KeyX',
    altKey: true,
    ctrlKey: false,
    shiftKey: false,
    metaKey: false,
    defaultPrevented: false,
    isComposing: false,
    repeat: false,
  }
  expect(shortcut(event)).toBe('doneNext')
  for (const flag of [
    'repeat',
    'isComposing',
    'defaultPrevented',
    'metaKey',
    'ctrlKey',
    'shiftKey',
  ])
    expect(shortcut({ ...event, [flag]: true })).toBeUndefined()
  expect(shortcut({ ...event, key: 'j', altKey: false })).toBe('next')
  expect(shortcut({ ...event, key: 'k', altKey: false })).toBe('previous')
  expect(shortcut({ ...event, key: 'Enter', altKey: false })).toBe('open')
})

it('keeps unconfirmed rows out of unread lower bounds and redacts unavailable action targets', async () => {
  const cached: Entry = { source: 'github', item: { ...one, id: '9988', cached: true } }
  expect(counts([github, cached], now).github).toBe(1)
  const i18n = await createTranslations('en')
  const html = renderToStaticMarkup(
    <I18nextProvider i18n={i18n}>
      <Result
        report={{
          plan: { action: 'displayed', targets: [github], rows: 1 },
          succeeded: 0,
          failed: [github],
          unknown: [],
        }}
        active={[]}
        retry={vi.fn()}
        close={vi.fn()}
        check={vi.fn()}
      />
    </I18nextProvider>,
  )
  expect(html).not.toContain(one.title)
  expect(html).not.toContain(one.repo)
  expect(html).not.toContain('Retry failed')
})

it('offers group read and individual dismissal and restores an older notice in context', async () => {
  const first = { ...notice, id: 'first', done: true }
  const second = { ...notice, id: 'second', group: 'current', previous: 'first' }
  const third = { ...notice, id: 'third', group: 'current' }
  const row = rows([
    { source: 'records', item: second },
    { source: 'records', item: third },
  ])[0]
  const i18n = await createTranslations('en')
  const html = renderToStaticMarkup(
    <I18nextProvider i18n={i18n}>
      <Details
        trail={{ notices: [first, second, third], locate: vi.fn() }}
        selected={row}
        visible={row}
        manual={false}
        now={now}
        manage={vi.fn()}
        back={vi.fn()}
        invoke={vi.fn()}
        locked={false}
        open={vi.fn()}
      />
    </I18nextProvider>,
  )
  expect(html).toContain('Mark 2 as read')
  expect(html).toContain('View previous notice')
  expect(html).toContain('Restore')
  expect(html).not.toContain('Alt+X')
  expect(html.match(/>Dismiss</g)).toHaveLength(2)
})

it('renders Records independently and keeps both translations usable before GitHub connects', async () => {
  const records: RecordInbox = {
    collection: 'one',
    notices: [notice],
    open: vi.fn(),
    change: vi.fn(),
  }
  for (const language of ['en', 'zh-Hans'] as const) {
    const i18n = await createTranslations(language)
    const html = renderToStaticMarkup(
      <I18nextProvider i18n={i18n}>
        <Inbox
          records={records}
          client={{
            feed: undefined,
            retries: new Map(),
            pending: undefined,
            problem: undefined,
            loading: false,
            revision: 0,
            asleep: false,
            load: vi.fn(),
            send: vi.fn(),
          }}
          pausePolling={vi.fn()}
        />
      </I18nextProvider>,
    )
    expect(html).toContain('Ready to retest')
    expect(html).toContain(language === 'en' ? 'Select all loaded rows' : '选择已加载的全部行')
    expect(html).not.toContain('triage.')
    expect(html).not.toContain('GitHub')
  }
})

const routine: Entry = {
  source: 'github',
  item: {
    ...one,
    reason: 'subscribed',
    unread: false,
    signals: { at: now, hasDraft: false, facts: { closed: true, activityAfterClose: false } },
  },
}
const settings = { ...defaults, enabled: true }
it('folds only matching GitHub parts and restores each item at its original position without changing counts', () => {
  const list = [routine, local, other]
  const before = counts(list, now)
  const collapsed = layout(list, filter, now, undefined, settings)
  expect(collapsed).toMatchObject({ folded: 1, unread: 0 })
  expect(collapsed.sections[0].rows[0]).toMatchObject({ title: notice.title, entries: [local] })
  expect(layout(list, filter, now, undefined, settings, true).sections).toEqual(
    groups(list, filter, now),
  )
  expect(counts(list, now)).toEqual(before)
  expect(layout(list, filter, now, undefined, settings, false, () => true).folded).toBe(0)
  expect(layout([routine], filter, now + 300001, undefined, settings).folded).toBe(0)
})

it('honors thread exceptions, reminders, configurable protections and custom label or review precedence', () => {
  for (const field of [
    { exception: true },
    { saved: true },
    { remindAt: now - 60_000 },
    { reason: 'mention' },
    { reason: 'review_requested' },
  ]) {
    const entry: Entry = { source: 'github', item: { ...routine.item, ...field } as InboxThread }
    expect(layout([entry], filter, now, undefined, settings).folded).toBe(0)
  }
  const options: RuleSettings = {
    ...settings,
    custom: [
      { id: 'a', enabled: true, repo: 'example/calendar', effect: 'fold' },
      { id: 'b', enabled: true, reason: 'subscribed', effect: 'review' },
      { id: 'c', enabled: true, type: 'PullRequest', effect: 'label' },
    ],
  }
  const match = () => layout([routine], filter, now, undefined, options).labels.get(one.id)!
  expect(match().matches).toHaveLength(4)
  expect(match().winner.id).toBe('c')
  options.custom.pop()
  expect(match().winner.id).toBe('b')
  options.custom.pop()
  expect(match().winner.id).toBe('a')
})

it('shows the original updater, each protection and an unchecked report consent in both languages', async () => {
  const thread: InboxThread = {
    ...one,
    reason: 'subscribed',
    signals: {
      at: now,
      hasDraft: false,
      uncertain: true,
      caution: 'dependencyUnknown',
      facts: { author: 'calendar-app', majorUpgrade: true, securityUpdate: true },
      identities: [
        {
          actorId: 'U2',
          type: 'User',
          login: 'calendar-app',
          role: 'updater',
          repo: one.repo,
          repositoryId: 'R1',
        },
      ],
    },
  }
  const feed = {
    threads: [thread],
    settings,
    permissions: { read: true, manual: false, automatic: false },
    receivedAt: now,
    persistent: true,
    more: { active: false, done: false },
    partial: false,
    donePartial: false,
  }
  for (const language of ['en', 'zh-Hans'] as const) {
    const i18n = await createTranslations(language)
    const html = renderToStaticMarkup(
      <I18nextProvider i18n={i18n}>
        <Rules feed={feed} now={now} send={vi.fn()} close={vi.fn()} suggested={thread} />
      </I18nextProvider>,
    )
    expect(html).toContain('value="calendar-app"')
    expect(html).toContain(i18n.t('triage.role_updater'))
    expect(html).toContain(i18n.t('triage.dependencyUnknown'))
    const confirmed = {
      ...thread,
      signals: { ...thread.signals!, uncertain: false, caution: undefined },
    }
    const { labels, folded } = layout(
      [{ source: 'github', item: confirmed }],
      filter,
      now,
      undefined,
      settings,
    )
    expect(folded).toBe(0)
    expect(labels.get(thread.id)?.reasons).toEqual(['security', 'major'])
    const preview = renderToStaticMarkup(
      <I18nextProvider i18n={i18n}>
        <Rules feed={{ ...feed, threads: [confirmed] }} now={now} send={vi.fn()} close={vi.fn()} />
      </I18nextProvider>,
    )
    expect(preview).toContain(
      i18n.t('triage.protect_security') + ' · ' + i18n.t('triage.protect_major'),
    )
    expect(html).toContain(
      i18n.t('triage.protect_security') + ' · ' + i18n.t('triage.protect_major'),
    )
    expect(html).toContain('<input type="checkbox"/>' + i18n.t('triage.inspectReports'))
    expect(html).not.toContain('triage.')
  }
})
