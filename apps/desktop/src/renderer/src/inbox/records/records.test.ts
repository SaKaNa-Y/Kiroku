import { afterEach, expect, it, vi } from 'vitest'
import { parseRecord, resolveInventory } from '@kiroku/records'
import type { CollectionView, RecordLink } from '../../../../shared/bridge'
import { hasConflict, hasReviewHold } from '../../../../shared/records/reading'
import { workSummary } from '../../../../shared/records/work'
import type { HomeItem } from '../../homeItems'
import { counts, entryKey, type Entry } from '../model'
import { eligible } from '../actions'
import { baseline, collect, scopes } from './facts'
import {
  relatedNotices,
  expire,
  readHistory,
  refresh,
  resolve,
  storageKey,
  update,
  unavailableReminder,
  writeHistory,
} from './history'

const project = {
  projectId: 'calendar',
  path: 'calendar',
  label: 'Calendar',
  recordCount: 1,
  repositoryUrl: 'git@github.com:Example/Calendar.git',
}
const view: CollectionView = {
  viewId: 'visit',
  collection: { sourceId: 'calendar-app', label: 'My workspace' },
  projects: [project],
  report: { root: 'collection', ignored: [], diagnostics: [] },
}
const uuid = 'bd59cc33-9dab-429e-aa2e-97c6c7d9b2d1'
const question = '- **Decision** `pending` `id=today` Which key selects today?'
const now = new Date(2026, 3, 10, 12).getTime()
const wait = '- **Next action** `after-merge` Retest printing.'
const url = 'https://github.com/example/calendar/pull/42'

function row(lines: string[], id = uuid): HomeItem {
  const input = parseRecord({
    recordRef: crypto.randomUUID(),
    number: '005',
    directory: 'improvements',
    text: [
      '# Restore keyboard navigation',
      '## Current summary',
      '- **ID** `' + id + '`',
      '- **Assessment** `confirmed` Today is hard to reach.',
      ...lines,
    ].join('\n'),
  })
  const [record] = resolveInventory('calendar-app', [{ projectId: 'calendar', records: [input] }])
    .projects[0].records
  expect(record.diagnostics).toEqual([])
  return {
    project,
    record: {
      recordRef: record.recordRef,
      number: record.number,
      uuid: record.uuid,
      title: record.title,
      work: workSummary(record, (text) => encodeURIComponent(text)),
      lifecycle: 'active',
      type: 'improvement',
      assessment: 'confirmed',
      decisionPending: !!record.decisionPending,
      reviewHold: hasReviewHold(record),
      conflict: hasConflict(record),
    },
  }
}
const start = () => refresh(null, collect(view, [row([])]), now)
const pending = () => collect(view, [row(['## Undated', question])])
const arrived = () => refresh(start(), pending(), now + 1)

afterEach(() => vi.unstubAllGlobals())

it('uses the first successful import as the baseline across wording and line changes', () => {
  const first = refresh(null, pending(), now)
  const edited = row(['', '## Undated', question.replace('Which key', 'Which shortcut')])
  expect(refresh(first, collect(view, [edited]), now + 1).events).toEqual([])
  const after = refresh(arrived(), collect(view, [edited]), now + 1)
  expect(after.events).toHaveLength(1)
  expect(collect(view, [edited]).get(uuid)?.facts.get(after.events[0].anchor)).toMatchObject({
    line: 7,
    text: 'Which shortcut selects today?',
  })
})

it('preserves a pending notice and links it to a confirmed decision on the same question', () => {
  const before = arrived()
  const resolved = collect(view, [
    row([
      '## Undated',
      question,
      '- **Decision** `selected` `id=choose` `replaces=today` Use a menu command.',
    ]),
  ])
  const after = refresh(before, resolved, now + 5)
  expect(after.events).toEqual(before.events)
  expect(resolved.get(uuid)?.facts.get(after.events[0].anchor)).toMatchObject({
    latest: 'decided',
    line: 6,
    evidence: [7],
  })
})

it('groups a new hold and conflict from one refresh with independent lifecycles', () => {
  const checks = [
    '## Undated',
    '- **Decision** `selected` `id=save` Save the selected date.',
    '  - **Case** `date` The date persists.',
    '### `patch` `for=save`',
    '- **Check** `build=preview` [Run](run.md)',
    '  - `failed` `covers=date` `conditions=compact`',
  ]
  const first = refresh(null, collect(view, [row(checks)]), now)
  const held = [
    ...checks,
    '    - **Disposition** `review=hold` `reset` `by=reviewer` `on=2001-03-13` [note](#note)',
  ]
  const retry = collect(view, [
    row([
      ...held,
      '- **Check** `build=preview` [Retry](retry.md)',
      '  - `passed` `covers=date` `conditions=compact`',
    ]),
  ])
  const archived = row(['## Undated', question], crypto.randomUUID())
  archived.record.lifecycle = 'archived'
  expect(
    baseline([...retry.values(), row(['## Undated', question], crypto.randomUUID()), archived]),
  ).toEqual({ total: 2, decisionPending: 1, reviewHold: 1, conflict: 1 })
  const history = refresh(first, retry, now + 1)
  const [hold, conflict] = history.events
  expect(history.events.map((e) => e.kind)).toEqual(['hold', 'conflict'])
  expect(hold.group).toBe(conflict.group)
  expect(retry.get(uuid)?.facts.get(conflict.anchor)).toMatchObject({ line: 7, evidence: [10, 13] })
  expect(retry.get(uuid)?.facts.get(hold.anchor)?.evidence).toEqual([10, 11])
  const continued = collect(view, [
    row([
      ...checks,
      '    - **Disposition** `review=continue` `reset` `by=reviewer` `on=2001-03-14` [note](#note)',
    ]),
  ])
  expect(continued.get(uuid)?.facts.get(hold.anchor)).toMatchObject({
    latest: 'continued',
    evidence: [10, 11],
  })
  const moved = collect(view, [
    row([
      '- **Next action** `now` `build=b` Check the new build.',
      ...held,
      '- **Check** `build=preview` [Retry](retry.md)',
      '  - `passed` `covers=date` `conditions=compact`',
    ]),
  ])
  for (const event of [hold, conflict]) {
    const destination = resolve(moved, event)
    expect(destination?.target.record.uuid).toBe(uuid)
    expect(destination?.fact?.line).toBeUndefined()
  }
  const separate = refresh(refresh(first, collect(view, [row(held)]), now + 1), retry, now + 2)
  expect(separate.events[0].group).not.toBe(separate.events[1].group)
  const read = update(history, conflict.id, 'displayed', now + 2)!
  expect(refresh(read, retry, now + 3).events.map((e) => e.unread)).toEqual([true, false])
})

it('keeps the current record reference for each unique UUID and skips archives and duplicates', () => {
  const first = row(['## Undated', question])
  const second = row(['## Undated', question], crypto.randomUUID())
  const targets = collect(view, [first, second])
  const result = refresh(start(), targets, now)
  expect(result.events.map((e) => targets.get(e.uuid)?.record.recordRef)).toEqual([
    first.record.recordRef,
    second.record.recordRef,
  ])
  expect(result.events[0].group).not.toBe(result.events[1].group)
  first.record.duplicateUuid = uuid
  second.record.lifecycle = 'archived'
  const inactive = collect(view, [first, second])
  expect(inactive.has(uuid)).toBe(false)
  expect(refresh(start(), inactive, now).events).toEqual([])
})

function waiting() {
  const item = row([wait])
  const link: RecordLink = {
    projectId: 'calendar',
    recordRef: item.record.recordRef,
    uuid,
    number: '005',
    archived: false,
    repo: 'example/calendar',
    target: 42,
    url,
    pull: true,
    roles: [{ role: 'wait', line: 5 }],
  }
  const links = [link]
  const facts = (state?: 'open' | 'closed' | 'merged', due = false) =>
    collect({ ...view, recordLinks: links }, [item], {
      waits: state ? [{ uuid, line: 5, url, state }] : [],
      reminders: due
        ? [{ projectId: 'calendar', uuid, line: 5, closed: false, title: 'Print' }]
        : [],
    })
  return { item, link, links, facts }
}

it('requires an observed open to closed transition, ignoring failures and replay', () => {
  const { facts } = waiting()
  expect(refresh(start(), facts('closed'), now).events).toEqual([])
  const open = refresh(null, facts('open'), now)
  const once = refresh(refresh(open, facts(), now), facts('closed'), now)
  expect(once.events).toMatchObject([{ kind: 'closed', link: url }])
  const replay = refresh(refresh(once, facts(), now), facts('closed'), now + 1)
  expect(replay.events).toEqual(once.events)
  const again = refresh(refresh(replay, facts('open'), now + 2), facts('closed'), now + 3)
  expect(again.events.map((e) => e.kind)).toEqual(['closed', 'closed'])
  expect(again.events[0].id).not.toBe(again.events[1].id)
  const third = refresh(refresh(again, facts('open'), now + 4), facts('closed'), now + 5)
  const [latest, middle, old] = third.events
  const links = relatedNotices(third.events)
  expect(links.get(latest.id)?.previous).toBe(middle.id)
  expect(links.get(middle.id)).toEqual({ latest: latest.id, previous: old.id })
  expect(links.get(old.id)?.latest).toBe(latest.id)
  expect(
    relatedNotices([latest, { ...middle, uuid: crypto.randomUUID() }, { ...old, detached: true }])
      .size,
  ).toBe(0)
})

it('links only a single directly enabling PR and leaves build or hold changes independent', () => {
  const { link, links, facts } = waiting()
  const first = refresh(null, facts('open'), now)
  const ready = refresh(first, facts('merged', true), now + 1)
  expect(ready.events).toMatchObject([{ kind: 'ready', link: url }])
  const held = refresh(first, facts('merged'), now + 1)
  expect(held.events).toHaveLength(0)
  const unblocked = refresh(held, facts('merged', true), now + 2).events[0]
  expect(unblocked.link).toBeUndefined()
  expect(resolve(facts(), unblocked)).toBeUndefined()
  expect(resolve(facts('merged', true), unblocked)?.fact?.line).toBe(5)
  links.push({ ...link, url: url.replace('42', '58'), target: 58 })
  expect(refresh(first, facts('merged', true), now + 2).events[0].link).toBeUndefined()
  expect(refresh(first, facts('closed'), now + 2).events[0].link).toBe(url)
})

it('hides historical PR destinations on access loss or a replacement link', () => {
  const { facts, links, link } = waiting()
  const first = refresh(null, facts('open'), now)
  const [closed] = refresh(first, facts('closed'), now + 1).events
  expect(resolve(facts('closed'), closed)?.fact?.line).toBe(5)
  expect(resolve(facts(), closed)).toBeUndefined()
  expect(resolve(facts('open'), closed)?.fact?.latest).toBe('reopened')
  links[0] = { ...link, url: url.replace('42', '43'), target: 43 }
  expect(resolve(facts('closed'), closed)).toBeUndefined()
})

it('announces a newly available local step without attaching an unrelated PR', () => {
  const { facts, link } = waiting()
  const first = refresh(null, facts('open'), now)
  const item = row([wait.replace('after-merge', 'now')])
  const targets = collect(
    {
      ...view,
      recordLinks: [
        { ...link, recordRef: item.record.recordRef, roles: [{ role: 'reference', line: 5 }] },
      ],
    },
    [item],
  )
  const result = refresh(first, targets, now + 1)
  expect(result.events).toMatchObject([{ kind: 'ready', link: undefined }])
  expect(resolve(targets, result.events[0])?.fact?.line).toBe(5)
  expect(refresh(result, targets, now + 2).events).toEqual(result.events)
})

it('keeps an instruction through insertion and refuses to acknowledge an ambiguous replacement', () => {
  const print = wait.replace('after-merge', 'now')
  const deliver = print.replace('Retest printing.', 'Deliver dashboard.')
  const old = refresh(start(), collect(view, [row([print])]), now + 1)
  const edited = refresh(old, collect(view, [row([print.replace('.', '!')])]), now + 2)
  expect(edited.events).toEqual(old.events)
  const waiting = collect(view, [row([wait])])
  expect(resolve(waiting, old.events[0])?.fact?.latest).toBe('waiting')
  const again = refresh(refresh(edited, waiting, now + 3), collect(view, [row([print])]), now + 4)
  expect(again.events).toHaveLength(2)
  const targets = collect(view, [row([deliver, print])])
  const result = refresh(old, targets, now + 2)
  expect(result.events).toHaveLength(2)
  expect(resolve(targets, old.events[0])?.fact).toMatchObject({ line: 6, text: 'Retest printing.' })
  expect(resolve(targets, result.events[0])?.fact?.line).toBe(5)
  expect(resolve(collect(view, [row([print, print])]), old.events[0])?.fact).toBeUndefined()
})

it('separates explicit links from project repositories and avoids guessing from other hosts', () => {
  const { link } = waiting()
  const projects = [
    project,
    { ...project, projectId: 'github.com/demo/rail', repositoryUrl: undefined },
    {
      ...project,
      projectId: 'github.com/demo/local',
      repositoryUrl: 'https://git.example.org/demo/local',
    },
    { ...project, projectId: 'github.com/demo/invalid', repositoryUrl: undefined },
  ]
  const filters = scopes({
    ...view,
    projects,
    recordLinks: [link, link],
    report: {
      ...view.report,
      diagnostics: [
        {
          code: 'INVALID_REPOSITORY',
          projectId: 'github.com/demo/invalid',
          field: 'repositoryUrl',
          file: 'records.json',
        },
      ],
    },
  })
  expect(filters.repositories).toEqual(['example/calendar', 'demo/rail'])
  expect(filters.linked).toEqual(['example/calendar#42'])
})

it('retains snooze until a successful display or explicit clearing, independent of read status', () => {
  const history = arrived()
  const { id } = history.events[0]
  const due = now + 3600000
  const snoozed = update(history, id, 'snooze', now, due)!
  const read = update(snoozed, id, 'read', due)!
  expect(read.events[0]).toMatchObject({ unread: false, remindAt: due })
  expect(update(read, id, 'displayed', due)!.events[0].remindAt).toBeUndefined()
  expect(update(snoozed, id, 'displayed', due - 1)!.events[0].remindAt).toBe(due)
  expect(update(snoozed, id, 'clear', due)!.events[0].unread).toBe(true)
  expect(update(read, id, 'unread', due)!.events[0].unread).toBe(true)
  expect(update(read, id, 'snooze', due, now)).toBeUndefined()
  expect(update(read, id, 'snooze', now, due, '2026-10-32')).toBeUndefined()
  expect(
    update(read, id, 'snooze', now, new Date(2026, 3, 11, 9).getTime(), '2026-04-11')!.events[0]
      .morning,
  ).toBe('2026-04-11')
})

it('expires only the dismissal and preserves the bookmark without replaying an old observation', () => {
  const history = arrived()
  const { id } = history.events[0]
  const saved = update(history, id, 'save', now)!
  const first = update(saved, id, 'done', now)!
  expect(first.events[0]).toMatchObject({
    unread: true,
    saved: true,
    expires: new Date(2026, 6, 10).getTime(),
  })
  const restored = update(first, id, 'restore', now + 1)!
  expect(restored.events).toEqual(saved.events)
  const late = new Date(2026, 10, 30).getTime()
  const dismissed = update(restored, id, 'done', late)!
  const deadline = new Date(2027, 1, 28).getTime()
  expect(expire(dismissed, deadline - 1).events[0].expires).toBe(deadline)
  const expired = expire(dismissed, deadline)
  expect(expired.events[0]).toMatchObject({ saved: true, unread: false, detached: true })
  expect(update(expired, id, 'restore', deadline)).toBeUndefined()
  const unsaved = update(expired, id, 'unsave', deadline)!
  expect(refresh(unsaved, pending(), deadline).events).toEqual([])
  expect(expire(update(history, id, 'done', now)!, deadline).events).toEqual([])
})

it('stores identifiers without titles, prose or view handles and isolates local collection history', () => {
  const disk = new Map<string, string>()
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => disk.get(key) ?? null,
    setItem: (key: string, value: string) => disk.set(key, value),
  })
  const history = arrived()
  const key = storageKey('calendar-app')
  expect(writeHistory(key, history)).toBe(true)
  expect(readHistory(key)).toEqual(history)
  expect(readHistory(storageKey('transit-app'))).toBeNull()
  expect(disk.get(key)).not.toMatch(/Restore keyboard|Which key|visit|recordRef/)
  disk.set(key, '{"events":"unreadable"}')
  expect(readHistory(key)).toBeUndefined()
  vi.stubGlobal('localStorage', {
    setItem: () => {
      throw new Error('quota')
    },
  })
  expect(writeHistory(key, history)).toBe(false)
})

it('keeps conflicts on different builds, phases and conditions independent', () => {
  const projectCase = [
    '## Undated',
    '- **Decision** `selected` `id=save` Save the selected date.',
    '  - **Case** `date` The date persists.',
  ]
  const pair = (build: string, phase = 'patch', conditions = 'compact') => [
    '### `' + phase + '` `for=save`',
    '- **Check** `build=' + build + '` [Run](run.md)',
    '  - `failed` `covers=date` `conditions=' + conditions + '`',
    '- **Check** `build=' + build + '` [Retry](retry.md)',
    '  - `passed` `covers=date` `conditions=' + conditions + '`',
  ]
  const action = '- **Next action** `now` `build=first` Check the selected date.'
  const original = collect(view, [row([action, ...projectCase, ...pair('first')])])
  const first = refresh(start(), original, now)
  const conflict = first.events.find((e) => e.kind === 'conflict')!
  const snoozed = update(first, conflict.id, 'snooze', now, now + 10)!
  const next = collect(view, [
    row([
      action.replace('first', 'second'),
      ...projectCase,
      ...pair('first'),
      ...pair('second'),
      ...pair('second', 'integrated'),
      ...pair('second', 'integrated', 'wide'),
    ]),
  ])
  const after = refresh(snoozed, next, now + 10)
  const fresh = after.events.filter((e) => e.kind === 'conflict' && e.id !== conflict.id)
  expect(fresh.map((e) => resolve(next, e)?.fact?.evidence)).toEqual([
    [16, 18],
    [21, 23],
    [26, 28],
  ])
  expect(resolve(next, conflict)?.fact?.line).toBeUndefined()
  expect(after.events.find((e) => e.id === conflict.id)?.remindAt).toBe(now + 10)
  expect(refresh(after, next, now + 11).events).toEqual(after.events)
})

it('opens tool holds at the check, result and judgment independently of case holds', () => {
  const judgment =
    '    - **Disposition** `review=hold` `reset` `by=reviewer` `on=2001-03-13` [note](#note)'
  const body = [
    '## Undated',
    '- **Decision** `selected` `id=save` Save the selected date.',
    '  - **Case** `date` The date persists.',
    '### `patch` `for=save`',
    '- **Check** `build=preview` [Run](run.md)',
    '  - `failed` `covers=date`',
    judgment,
    '- **Check** `build=preview` [Lint](lint.md)',
    '  - `blocked` `tool=lint`',
  ]
  const before = refresh(null, collect(view, [row(body)]), now)
  const next = collect(view, [row([...body, judgment])])
  const after = refresh(before, next, now + 1)
  expect(after.events).toHaveLength(1)
  expect(resolve(next, after.events[0])?.fact).toMatchObject({
    kind: 'hold',
    line: 12,
    evidence: [13, 14],
    text: 'lint',
  })
  const resumed = collect(view, [row([...body, judgment.replace('hold', 'continue')])])
  expect(resolve(resumed, after.events[0])?.fact?.latest).toBe('continued')
  expect(resumed.get(uuid)?.record.reviewHold).toBe(true)
})

it('applies record-wide stops to immediate steps and leaves scoped limits independent', () => {
  const step = '- **Next action** `now` Retest printing.'
  const pause = '- **Decision** `paused` `id=stop` Pause all work.'
  const inputs = (decision: string) => collect(view, [row([step, '## Undated', decision])])
  const paused = inputs(pause)
  expect(refresh(start(), paused, now).events).toHaveLength(0)
  expect(refresh(start(), inputs(pause.replace('paused', 'stopped')), now).events).toHaveLength(0)
  const available = inputs(
    pause.replace('Pause all work.', '`scope=product-commit` Pause commits.'),
  )
  const before = refresh(start(), available, now)
  expect(before.events).toMatchObject([{ kind: 'ready' }])
  const waiting = refresh(before, paused, now + 1)
  expect(resolve(paused, waiting.events[0])?.fact).toMatchObject({
    latest: 'waiting',
    line: 5,
    evidence: [7],
  })
  const resumed = inputs(
    pause + '\n- **Decision** `resumed` `id=start` `replaces=stop` Resume work.',
  )
  expect(refresh(waiting, resumed, now + 2).events).toHaveLength(2)
})

it('keeps a due reminder clearable without revealing a PR when Sync lacks a current observation', () => {
  const { facts } = waiting()
  const first = refresh(null, facts('open'), now)
  const closed = refresh(first, facts('closed'), now + 1)
  const [event] = closed.events
  const scheduled = update(closed, event.id, 'snooze', now + 1, now + 2)!
  const checking = refresh(scheduled, facts(), now + 2)
  const [item] = checking.events
  expect(resolve(facts(), item)).toBeUndefined()
  const unavailable = unavailableReminder(item, 'Records', 'Unavailable')!
  const entry: Entry = { source: 'records', item: unavailable }
  expect(counts([entry], now + 1)).toMatchObject({ due: 0, records: 0 })
  expect(counts([entry], now + 2)).toMatchObject({ due: 1, records: 1 })
  expect(JSON.stringify(unavailable)).not.toMatch(/#42|calendar|pull|Retest|step\//)
  expect(entryKey(entry)).not.toBe(
    entryKey({ source: 'records', item: { ...unavailable, unavailable: false } }),
  )
  expect(eligible('done', entry, true)).toBe(false)
  expect(eligible('clear', entry, false)).toBe(true)
  const cleared = update(checking, item.id, 'clear', now + 2)!
  expect(unavailableReminder(cleared.events[0], 'Records', 'Unavailable')).toBeUndefined()
  expect(refresh(cleared, facts('closed'), now + 3).events).toEqual(closed.events)
})
