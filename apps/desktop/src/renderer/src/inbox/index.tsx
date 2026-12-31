import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type RefObject,
} from 'react'
import { useTranslation } from 'react-i18next'
import {
  reminderTime,
  type InboxOutcome,
  type InboxSnapshot,
  type InboxThread,
} from '../../../shared/inbox'
import { perform, plan, type Plan, type Report } from './actions'
import { Bulk, Prompt, Result } from './Controls'
import { Details, type Opened } from './Details'
import { Navigation, ScopeSelector } from './Navigation'
import { layout } from './review'
import { Explanation, Rules, RuleStatus } from './Rules'
import {
  adjacent,
  counts,
  currentPicks,
  entries,
  entryKey,
  range,
  rememberedSource,
  rememberSource,
  selectedRows,
  shortcut,
  type Entry,
  type Filter,
  type InboxProps,
  type RecordNotice,
  type Row,
} from './model'
import './inbox.css'

export type { InboxProps, RecordInbox, RecordNotice } from './model'
export type { InboxThread } from '../../../shared/inbox'

interface Position {
  filter: Filter
  top: number
  thread?: string
}

export function Inbox(props: InboxProps) {
  const owner = JSON.stringify([
    props.account?.version,
    props.account?.id,
    props.records?.collection,
    props.initialView,
  ])
  return <InboxBody key={owner} {...props} />
}

// Keep only navigation for the same identity. A new credential must
// reload every item and cannot inherit the old reader or selection.
function InboxBody(props: InboxProps) {
  const positionRef = useRef<Position | undefined>(undefined)
  const filters = useFilters(props)
  const version = props.account?.version
  const [revision, reset] = useState(0)
  useLayoutEffect(() => {
    if (!version) return
    return window.kiroku.onGitHubSessionEnded((ended) => {
      if (ended === version) reset((value) => value + 1)
    })
  }, [version])
  // Retire both the open reader and frozen action targets at a scope change.
  return (
    <div className="triage-host">
      <Queue
        key={JSON.stringify([
          props.records?.collection,
          version,
          revision,
          props.client.revision,
          props.account?.state,
          props.account?.id,
          props.account?.notifications,
          props.account?.method,
          props.initialView,
        ])}
        positionRef={positionRef}
        filters={filters}
        {...props}
      />
    </div>
  )
}

function useFilters({ account, records, initialSource, initialView }: InboxProps) {
  return useState<Filter>(() => ({
    source: !account
      ? 'records'
      : !records
        ? 'github'
        : initialView === 'due'
          ? 'all'
          : (initialSource ?? rememberedSource()),
    group: 'date',
    view: initialView === 'due' ? 'due' : 'all',
    scope: 'all',
    query: '',
  }))
}

function Queue({
  filters,
  positionRef,
  account,
  records,
  initialSource,
  initialView,
  renderReader,
  client,
  pausePolling,
  hasDraft,
}: InboxProps & {
  filters: ReturnType<typeof useFilters>
  positionRef: RefObject<Position | undefined>
}) {
  const { t, i18n } = useTranslation()
  const [tick, setNow] = useState(Date.now)
  const restoring = useRef(true)
  const [filter, setFilter] = filters
  const [editor, setEditor] = useState<{ item?: InboxThread } | undefined>(
    initialView === 'rules' ? {} : undefined,
  )
  const [expanded, setExpanded] = useState(false)
  const [collapsed, setCollapsed] = useState(new Set<string>())
  const [previousPicks, setPicked] = useState(new Set<string>())
  const [extended, setExtended] = useState(false)
  const [selectedReturn, setSelectedReturn] = useState<string[]>([])
  const [scope, setScope] = useState<string>()
  const [selected, setSelected] = useState<Row>()
  const [opened, setOpened] = useState<Opened>()
  const [pendingPrompt, setPrompt] = useState<Plan>()
  const [report, setReport] = useState<Report>()
  const [notice, setNotice] = useState('')
  const [busy, setBusy] = useState(false)
  const { feed, load, send, problem, loading, pending } = client
  const all = entries(feed, records)
  const currentKeys = new Set(all.map(entryKey))
  const returned = all.filter(
    (entry) =>
      entry.source === 'github' &&
      entry.item.activity &&
      feed?.returnReview?.includes(entry.item.activity) &&
      !hasDraft?.(entry.item),
  )
  const chosenReturn = returned.filter((entry) => selectedReturn.includes(entryKey(entry)))
  const picked = currentPicks(previousPicks, currentKeys)
  if (picked.size !== previousPicks.size) {
    setPicked(picked)
    if (!picked.size) {
      setScope(undefined)
      setExtended(false)
    }
  }
  const prompt = pendingPrompt?.targets.every((entry) => currentKeys.has(entryKey(entry)))
    ? pendingPrompt
    : undefined
  if (pendingPrompt && !prompt) {
    setPrompt(undefined)
    setNotice(t('triage.later'))
  }
  if (editor?.item && !currentKeys.has(entryKey({ source: 'github', item: editor.item })))
    setEditor(undefined)
  const paused = !!prompt || (!!editor && !!feed?.permissions.read) || busy || !!picked.size
  useLayoutEffect(() => {
    pausePolling(paused)
    return () => pausePolling(false)
  }, [pausePolling, paused])
  const now = Math.max(tick, feed?.receivedAt ?? 0)
  const running = useRef(false)
  const navigation = useRef(0)
  const anchor = useRef<string | undefined>(undefined)
  const beforeDue = useRef<Pick<Filter, 'source' | 'scope' | 'query'> | undefined>(
    initialView && account && records
      ? { source: initialSource ?? rememberedSource(), scope: 'all', query: '' }
      : undefined,
  )
  const neighbors = useRef<{ next?: string; previous?: string }>({})
  const root = useRef<HTMLDivElement>(null)
  const list = useRef<HTMLDivElement>(null)
  const buttons = useRef(new Map<string, HTMLButtonElement>())
  const live = useRef<Entry[] | undefined>(all)
  useLayoutEffect(() => {
    live.current = all
    return () => {
      live.current = undefined
    }
  })
  const total = counts(all, now, feed?.unavailableReminders)
  const hiddenReminders =
    filter.source === 'records'
      ? []
      : (feed?.unavailableReminders ?? []).filter((item) => {
          const due = (reminderTime(item) ?? Infinity) <= now
          return filter.view === 'due' ? due : filter.view === 'snoozed' && !due
        })
  // Count arrivals immediately, but never insert them above a reader or into
  // a frozen selection. Retain identifiers only, resolving content each render.
  const [away, setAway] = useState(false)
  const ids = records?.notices.map((n) => n.id) ?? []
  const [seen, observe] = useState(() => new Set(ids))
  const [queued, defer] = useState(() => new Set<string>())
  // A sync check can hide a PR-linked event temporarily. Keep its opaque
  // identifier for this queue's lifetime, never its title or destination.
  const incoming = ids.filter((id) => !seen.has(id))
  if (incoming.length) {
    observe(new Set([...seen, ...incoming]))
    if (away || paused || selected || report) defer(new Set([...queued, ...incoming]))
  }
  const shown = all.filter((entry) => entry.source !== 'records' || !queued.has(entry.item.id))
  const arrivals =
    records && filter.source !== 'github'
      ? layout(
          all.filter((entry) => entry.source === 'records' && queued.has(entry.item.id)),
          filter,
          now,
          records,
        )
          .sections.flatMap((section) => section.rows)
          .reduce((sum, row) => sum + row.entries.length, 0)
      : 0
  const due =
    records?.notices
      .filter((item) => !item.done && (reminderTime(item) ?? Infinity) <= now)
      .sort((a, b) => reminderTime(a)! - reminderTime(b)!) ?? []
  const trail = useRef<
    { filter: Filter; collapsed: Set<string>; top: number; selected?: string }[]
  >([])
  const manual = feed?.permissions.manual === true
  const {
    sections,
    folded: reduced,
    unread: quietUnread,
    labels,
  } = layout(shown, filter, now, records, feed?.settings, expanded, hasDraft, client.retries)
  const rows = sections.flatMap((section) => section.rows)
  const visible = sections.flatMap((section) => (collapsed.has(section.key) ? [] : section.rows))
  useLayoutEffect(() => {
    const saved = restoring.current ? positionRef.current : undefined
    if (saved && saved.filter === filter && !feed?.threads.length) return
    if (saved && saved.filter === filter && list.current) {
      list.current.scrollTop = saved.top
      const row = visible.find((row) =>
        row.entries.some((entry) => entry.source === 'github' && entry.item.id === saved.thread),
      )
      if (row) buttons.current.get(row.id)?.scrollIntoView({ block: 'nearest' })
    }
    restoring.current = false
    if (positionRef.current?.filter !== filter)
      positionRef.current = { filter, top: list.current?.scrollTop ?? 0 }
  })
  const retries = new Map<string, string[]>()
  if (filter.view === 'saved' && filter.source !== 'records') {
    const keys = new Set(rows.map((row) => row.id))
    for (const id of feed?.unavailableBookmarks ?? []) {
      const key = filter.source === 'all' ? client.retries.get(id) : undefined
      const target = key && keys.has(key) ? key : ''
      retries.set(target, [...(retries.get(target) ?? []), id])
    }
  }
  function retryBookmarks(key: string) {
    return retries.get(key)?.map((id) => (
      <div key={id} className="triage-line triage-hint triage-retry">
        <span>{t('triage.unavailable')}</span>
        <button disabled={locked} onClick={() => void load({ kind: 'bookmarks', id })}>
          {t('triage.retry')}
        </button>
      </div>
    ))
  }
  const selectedRow = visible.find((row) => row.id === selected?.id)
  const retained = selected?.entries.flatMap((entry) =>
    all.filter((item) => entryKey(item) === entryKey(entry)),
  )
  const currentSelection =
    selectedRow ??
    (selected && retained?.length === selected.entries.length
      ? { ...selected, entries: retained }
      : undefined)
  const selection = selectedRows(rows, picked)
  const donePage = filter.view === 'done'
  const more = filter.source !== 'records' && (donePage ? feed?.more.done : feed?.more.active)
  const locked = busy || loading || !!prompt

  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 15_000)
    const wake = () => setNow(Date.now())
    window.addEventListener('focus', wake)
    const off = window.kiroku.onGitHubPower((sleeping) => {
      if (!sleeping) wake()
    })
    return () => {
      clearInterval(timer)
      window.removeEventListener('focus', wake)
      off()
    }
  }, [])

  const select = useCallback((row?: Row, focus = false, noticeId?: string) => {
    const ticket = ++navigation.current
    setEditor(undefined)
    setOpened(undefined)
    setSelected(row)
    if (focus)
      requestAnimationFrame(() => {
        if (ticket !== navigation.current) return
        const button = row && buttons.current.get(row.id)
        if (noticeId) {
          const control = Array.from(
            root.current?.querySelectorAll<HTMLButtonElement>('button[data-notice]') ?? [],
          ).find((node) => node.dataset.notice === noticeId)
          if (control) {
            button?.scrollIntoView({ block: 'nearest' })
            control.focus({ preventScroll: true })
            control.scrollIntoView({ block: 'nearest' })
            return
          }
        }
        if (button && !button.getClientRects().length) {
          root.current?.querySelector<HTMLElement>('.triage-reader')?.focus({ preventScroll: true })
        } else if (button) {
          button.focus({ preventScroll: true })
          button.scrollIntoView({ block: 'nearest' })
        } else list.current?.focus({ preventScroll: true })
      })
  }, [])

  function clearSelection() {
    anchor.current = undefined
    setPicked(new Set())
    setScope(undefined)
    setExtended(false)
  }

  function locate(item: RecordNotice) {
    const next: Filter = {
      ...filter,
      source: 'records',
      scope: 'all',
      query: '',
      view:
        (reminderTime(item) ?? 0) > now
          ? 'snoozed'
          : filter.view === 'unread' && item.unread
            ? 'unread'
            : 'all',
    }
    const target = layout(all, next, now, records)
      .sections.flatMap((section) => section.rows)
      .find((row) => row.entries.some((entry) => entry.item.id === item.id))
    if (!target) return
    trail.current.push({
      filter,
      collapsed,
      top: list.current?.scrollTop ?? 0,
      selected: selected?.id,
    })
    setFilter(next)
    setCollapsed(new Set())
    defer(new Set())
    clearSelection()
    setReport(undefined)
    select(target, true, item.id)
  }
  function back() {
    const previous = trail.current.pop()
    if (!previous) return select(undefined, true)
    setFilter(previous.filter)
    setCollapsed(previous.collapsed)
    const target = layout(
      all,
      previous.filter,
      now,
      records,
      feed?.settings,
      expanded,
      hasDraft,
      client.retries,
    )
      .sections.flatMap((s) => s.rows)
      .find((row) => row.id === previous.selected)
    select(target)
    requestAnimationFrame(() => {
      if (!list.current) return
      list.current.scrollTop = previous.top
      const button = target && buttons.current.get(target.id)
      ;(button ?? list.current).focus({ preventScroll: true })
    })
  }

  function choose(change: Partial<Filter>) {
    trail.current = []
    defer(new Set())
    if (change.source && account && records) rememberSource(change.source)
    if (change.view === 'saved' && filter.source !== 'records' && feed?.permissions.read)
      void load({ kind: 'bookmarks' })
    if (change.view === 'due' && filter.view !== 'due' && account && records) {
      beforeDue.current = { source: filter.source, scope: filter.scope, query: filter.query }
      change = { ...change, source: 'all', scope: 'all', query: '' }
    } else if (change.view && change.view !== 'due' && beforeDue.current) {
      change = { ...beforeDue.current, ...change }
      beforeDue.current = undefined
    }
    setFilter((value) => ({ ...value, ...change }))
    setCollapsed(new Set())
    setExpanded(false)
    clearSelection()
    setPrompt(undefined)
    setNotice('')
    select()
  }

  function toggle(targets: Row[], checked: boolean, group?: string) {
    navigation.current++
    setScope(group)
    const next = new Set(picked)
    for (const row of targets)
      for (const entry of row.entries) {
        if (checked) next.add(entryKey(entry))
        else next.delete(entryKey(entry))
      }
    setPicked(next)
    if (!next.size) clearSelection()
  }

  async function extend() {
    if (running.current) return
    const ticket = ++navigation.current
    const before = Date.now()
    running.current = true
    setBusy(true)
    setNotice('')
    try {
      let next = feed
      while (next && (donePage ? next.more.done : next.more.active)) {
        const reply = await send({ kind: 'more', done: donePage })
        if (ticket !== navigation.current || !live.current) return
        if (reply.outcome !== 'ok' || !reply.snapshot) {
          setNotice(t('triage.failedLoad'))
          return
        }
        next = reply.snapshot
      }
      if (!next || (donePage ? next.donePartial : next.partial)) {
        setNotice(t('triage.failedLoad'))
        return
      }
      const matches = layout(
        entries(next, records),
        filter,
        now,
        records,
        next.settings,
        expanded,
        hasDraft,
        client.retries,
      )
        .sections.filter((group) => scope === undefined || scope === group.key)
        .flatMap((group) => group.rows)
      const ids = new Set(picked)
      for (const row of matches)
        for (const entry of row.entries) {
          if (Date.parse(entry.item.updatedAt) <= before) ids.add(entryKey(entry))
        }
      setPicked(ids)
      setExtended(extended || ids.size > picked.size)
    } finally {
      running.current = false
      setBusy(false)
    }
  }

  async function run(task: Plan) {
    if (running.current || !task.targets.length || !live.current) return
    const ticket = navigation.current
    const successors = visible.slice(visible.findIndex((row) => row.id === selectedRow?.id) + 1)
    const next = successors[0]
    if (selectedRow)
      neighbors.current = { next: next?.id, previous: adjacent(visible, selectedRow.id, -1)?.id }
    running.current = true
    setPrompt(undefined)
    setBusy(true)
    setNotice('')
    try {
      const result = await perform(task, send, () => live.current, records)
      if (!live.current) return
      if (task.action !== 'displayed') clearSelection()
      const failed = result.succeeded !== task.targets.length
      if (task.action === 'displayed') {
        if (failed && ticket === navigation.current)
          setNotice(t(result.unknown.length ? 'triage.unknown' : 'triage.displayChanged'))
        return
      }
      setReport(failed ? result : undefined)
      if (ticket !== navigation.current) return
      if (task.advance && !failed) {
        const order = layout(
          live.current,
          filter,
          Date.now(),
          records,
          feed?.settings,
          expanded,
          hasDraft,
          client.retries,
        ).sections.flatMap((group) => (collapsed.has(group.key) ? [] : group.rows))
        const remaining = order.find((row) => row.id === selectedRow?.id)
        const original = new Set(task.targets.map(entryKey))
        if (remaining?.entries.some((entry) => !original.has(entryKey(entry)))) return
        const byId = new Map(order.map((row) => [row.id, row]))
        const nextVisible = successors.find((row) => byId.has(row.id))
        select(nextVisible && byId.get(nextVisible.id), true)
      } else if (task.action === 'done' && selectedRow) {
        // Done leaves the conversation open. Keep any remaining source active.
        const completed = new Set(
          task.targets
            .filter((entry) => !result.failed.includes(entry) && !result.unknown.includes(entry))
            .map(entryKey),
        )
        setSelected({
          ...selectedRow,
          entries: selectedRow.entries.map((entry) =>
            completed.has(entryKey(entry))
              ? ({ ...entry, item: { ...entry.item, done: true, remindAt: undefined } } as Entry)
              : entry,
          ),
        })
      }
    } finally {
      running.current = false
      setBusy(false)
    }
  }

  function invoke(task: Plan) {
    if (busy || !task.targets.length) return
    navigation.current++
    if (
      (task.action === 'snooze' && !task.time) ||
      task.action === 'unsubscribe' ||
      (task.action === 'done' && task.extended)
    )
      setPrompt(task)
    else void run(task)
  }

  async function check(report: Report) {
    if (running.current) return
    running.current = true
    setBusy(true)
    try {
      let next: InboxSnapshot | undefined
      const failed = report.failed.slice()
      const unknown: Entry[] = []
      for (const target of report.unknown) {
        if (!live.current) return
        if (target.source === 'records') {
          unknown.push(target)
          continue
        }
        const { id, updatedAt } = target.item
        let outcome: InboxOutcome = 'unknown'
        if (report.plan.action === 'unsubscribe') {
          outcome = (await send({ kind: 'action', action: 'check', id, updatedAt })).outcome
        } else {
          if (!next) {
            const reply = await send({ kind: 'refresh' })
            if (reply.outcome === 'ok') next = reply.snapshot
          }
          const item = next?.threads.find((item) => item.id === id && item.updatedAt === updatedAt)
          if (item && !item.unknown) {
            if (report.plan.action === 'done') outcome = item.done ? 'ok' : 'failed'
            if (report.plan.action === 'read' || report.plan.action === 'displayed')
              outcome = item.unread ? 'failed' : 'ok'
          }
        }
        if (outcome === 'failed') failed.push(target)
        else if (outcome !== 'ok') unknown.push(target)
      }
      setReport({
        ...report,
        failed,
        unknown,
        succeeded: report.plan.targets.length - failed.length - unknown.length,
      })
    } finally {
      running.current = false
      setBusy(false)
    }
  }

  function open(row: Row, entry: Entry) {
    select(row)
    if (entry.source === 'records') {
      records?.open(entry.item.id)
      return
    }
    const ticket = navigation.current
    let called = false
    setOpened({
      entry,
      unavailable() {
        if (called || !live.current || navigation.current !== ticket) return
        called = true
        select()
        void send(
          entry.item.saved
            ? {
                kind: 'unavailable',
                id: entry.item.id,
                updatedAt: entry.item.updatedAt,
                activity: entry.item.activity,
              }
            : { kind: 'status' },
        )
      },
      displayed() {
        if (
          called ||
          !live.current ||
          navigation.current !== ticket ||
          entry.item.done ||
          entry.item.detached
        )
          return
        called = true
        if (feed?.permissions.automatic || entry.item.remindAt)
          void run({ action: 'displayed', targets: [entry], rows: 1 })
      },
    })
  }

  function keydown(event: KeyboardEvent<HTMLDivElement>) {
    const element = event.target as HTMLElement
    if (event.repeat && event.key === 'Enter' && element.closest('button')) {
      event.preventDefault()
      return
    }
    if (
      editor ||
      prompt ||
      selection.length ||
      root.current?.querySelector('details.triage-commands[open]') ||
      element.closest(
        'input:not([type="checkbox"]), textarea, select, [contenteditable], [role="textbox"], [role="menu"]',
      )
    )
      return
    const action = shortcut(event.nativeEvent)
    if (!action) return
    if (action === 'open') {
      // Native buttons already run once on Enter.
      if (element.closest('button, a, summary') || !selectedRow) return
      open(selectedRow, selectedRow.entries[0])
    } else if (action === 'doneNext') {
      if (!selectedRow || locked || !element.closest('.triage-list,.triage-reader')) return
      if (
        selectedRow.entries.length > 1 &&
        selectedRow.entries.every((entry) => entry.source === 'records')
      )
        return
      const task = plan('done', [selectedRow], manual)
      if (!task.targets.length || task.targets.length !== selectedRow.entries.length) return
      invoke({ ...task, advance: true })
    } else {
      const next =
        adjacent(visible, selected?.id, action === 'next' ? 1 : -1) ??
        (!selectedRow && selected
          ? visible.find((row) => row.id === neighbors.current[action])
          : undefined)
      if (next) select(next, true)
    }
    event.preventDefault()
    event.stopPropagation()
  }

  function rules(item?: InboxThread) {
    select()
    clearSelection()
    setPrompt(undefined)
    setEditor({ item })
  }

  async function changeRule(request: Parameters<typeof send>[0]) {
    navigation.current++
    const reply = await send(request)
    if (reply.outcome !== 'ok') setNotice(t('triage.ruleProblem'))
  }

  function checkbox(matches: Row[], label: string, group?: string) {
    return (
      <input
        type="checkbox"
        aria-label={label}
        disabled={busy || !matches.length || !!prompt}
        checked={
          !!matches.length &&
          matches.every((row) => row.entries.every((entry) => picked.has(entryKey(entry))))
        }
        onChange={(event) => toggle(matches, event.target.checked, group)}
      />
    )
  }
  function heading(section: (typeof sections)[number]) {
    return filter.group === 'date'
      ? new Date(section.rows[0].time).toLocaleDateString(i18n.language, { dateStyle: 'medium' })
      : (section.rows[0].repo ?? t('triage.noRepo'))
  }

  const status =
    problem === 'denied'
      ? t('triage.denied')
      : problem === 'storage'
        ? t('triage.storage')
        : problem === 'limited'
          ? t('triage.limited')
          : t('triage.problem')
  return (
    <div
      className="triage"
      ref={root}
      data-selected={!!editor || (!!currentSelection && !prompt && !report)}
      onKeyDown={keydown}
    >
      <Navigation
        rules={() => rules()}
        pause={() => void changeRule({ kind: 'pause', paused: !feed?.paused })}
        account={account}
        available={!!records}
        feed={feed}
        filter={filter}
        choose={choose}
        configure={(setting, enabled) => {
          select()
          clearSelection()
          setReport(undefined)
          void load({ kind: 'permission', setting, enabled })
        }}
        total={total}
        disabled={locked}
        pending={pending}
      />
      <section className="triage-queue" aria-label={t('triage.active')}>
        <div className="triage-tools">
          <div className="triage-line">
            {checkbox(rows, t('triage.allLoaded'))}
            <input
              type="search"
              value={filter.query}
              placeholder={t('triage.search')}
              aria-label={t('triage.search')}
              onChange={(event) => choose({ query: event.target.value })}
            />
            {account && (
              <button
                disabled={locked || !feed?.permissions.read}
                aria-label={t('triage.refresh')}
                title={t('triage.refresh')}
                onClick={() => {
                  navigation.current++
                  void load({ kind: 'refresh' })
                }}
              >
                <span className="icon i-lucide-refresh-cw" aria-hidden />
              </button>
            )}
          </div>
          <div className="triage-line">
            <ScopeSelector feed={feed} filter={filter} choose={choose} records={records} />
            <select
              aria-label={t('triage.group')}
              value={filter.group}
              onChange={(event) => choose({ group: event.target.value as Filter['group'] })}
            >
              <option value="date">{t('triage.date')}</option>
              <option value="repo">{t('triage.repo')}</option>
              <option value="none">{t('triage.none')}</option>
            </select>
          </div>
        </div>
        {!!returned.length && filter.source !== 'records' && (
          <section className="triage-return">
            <details>
              <summary>{t('triage.returned', { value: returned.length })}</summary>
              {returned.map((entry) => {
                const key = entryKey(entry)
                return (
                  <label key={key}>
                    {manual && (
                      <input
                        type="checkbox"
                        checked={selectedReturn.includes(key)}
                        disabled={locked}
                        onChange={(event) =>
                          setSelectedReturn(
                            event.target.checked
                              ? [...selectedReturn, key]
                              : selectedReturn.filter((id) => id !== key),
                          )
                        }
                      />
                    )}
                    {entry.item.repo} · {entry.item.title}
                  </label>
                )
              })}
              {manual ? (
                <button
                  disabled={locked || !chosenReturn.length}
                  onClick={() =>
                    invoke({ action: 'done', rows: chosenReturn.length, targets: chosenReturn })
                  }
                >
                  {t('triage.doneSelected', { value: chosenReturn.length })}
                </button>
              ) : (
                <p>{t('triage.returnReadOnly')}</p>
              )}
            </details>
            <button
              className="triage-link"
              disabled={locked}
              onClick={() => void changeRule({ kind: 'dismissReturn' })}
            >
              {t('triage.dismissReturn')}
            </button>
          </section>
        )}
        {feed?.permissions.read && filter.view === 'saved' && filter.source !== 'records' && (
          <div className="triage-line triage-hint">
            {feed.unavailable && !feed.unavailableBookmarks?.length && (
              <span role="status">{t('triage.unavailable')}</span>
            )}
            <button
              disabled={locked}
              onClick={() => {
                navigation.current++
                void load({ kind: 'bookmarks' })
              }}
            >
              {feed.unavailable && !feed.unavailableBookmarks?.length
                ? t('triage.retry')
                : t('triage.checkLinks')}
            </button>
          </div>
        )}
        {feed?.cleanupPending && (
          <p role="alert" className="triage-hint">
            {t('triage.cleanup')}
          </p>
        )}
        {(notice || problem) && (
          <p role="alert" className="triage-hint">
            {notice || status}
            {!feed && problem && !loading && (
              <button onClick={() => void load({ kind: 'status' })}>{t('triage.retry')}</button>
            )}
          </p>
        )}
        {(loading || busy) && (
          <div role="status" className="triage-hint">
            {loading ? t('triage.loading') : t('triage.saving')}
          </div>
        )}
        {!locked &&
          report &&
          (feed?.permissions.read ||
            report.plan.targets.every((entry) => entry.source === 'records')) && (
            <Result
              report={report}
              active={all}
              retry={invoke}
              close={() => setReport(undefined)}
              check={() => void check(report)}
            />
          )}
        {prompt ? (
          <Prompt
            task={prompt}
            run={(task) => void run(task)}
            cancel={() => setPrompt(undefined)}
            scope={[t(`triage.${filter.source}`), filter.query, scope].filter(Boolean).join(' · ')}
          />
        ) : (
          !busy &&
          !!selection.length && (
            <Bulk
              rows={selection}
              manual={manual}
              invoke={invoke}
              clear={clearSelection}
              extended={extended}
              extend={more ? () => void extend() : undefined}
            />
          )
        )}
        {!!reduced && (
          <button
            className="triage-reduced"
            aria-expanded={expanded}
            onClick={() => {
              select()
              clearSelection()
              setExpanded(!expanded)
            }}
          >
            <span
              className={expanded ? 'icon i-lucide-chevron-up' : 'icon i-lucide-chevron-down'}
              aria-hidden
            />
            {t('triage.reduced', { value: reduced, unread: quietUnread })}
          </button>
        )}
        {!!arrivals && (
          <button
            className="triage-reduced"
            disabled={locked || !!picked.size}
            onClick={() => {
              defer(new Set())
              setCollapsed(new Set())
              if (list.current) list.current.scrollTop = 0
            }}
          >
            {t('recordInbox.arrivals', { total: arrivals })}
          </button>
        )}
        {!!due.length &&
          filter.source !== 'github' &&
          (filter.view === 'all' || filter.view === 'unread') && (
            <button
              className="triage-reduced"
              disabled={locked || !!picked.size}
              onClick={() => locate(due[0])}
            >
              {t('recordInbox.dueView', { total: due.length })}
            </button>
          )}
        <div
          className="triage-list"
          ref={list}
          onScroll={(event) => {
            const top = event.currentTarget.scrollTop
            setAway(top > 1)
            if (!positionRef.current || restoring.current) return
            const edge = event.currentTarget.getBoundingClientRect().top
            const first = visible.find(
              (row) => (buttons.current.get(row.id)?.getBoundingClientRect().bottom ?? 0) > edge,
            )
            const github = first?.entries.find((entry) => entry.source === 'github')
            positionRef.current = { filter, top, thread: github?.item.id }
          }}
          tabIndex={-1}
        >
          {retryBookmarks('')}
          {hiddenReminders.map((item) => (
            <div key={item.id} className="triage-line triage-hint">
              <span>
                {t('triage.unavailable')} ·{' '}
                {new Date(reminderTime(item)!).toLocaleString(i18n.language)}
              </span>
              <button
                disabled={locked}
                onClick={() =>
                  void send({ kind: 'clearUnavailable', id: item.id, until: item.remindAt })
                }
              >
                {t('triage.clear')}
              </button>
            </div>
          ))}
          {!loading &&
            !rows.length &&
            !hiddenReminders.length &&
            !reduced &&
            !arrivals &&
            !(
              filter.view === 'saved' &&
              filter.source !== 'records' &&
              feed?.unavailableBookmarks?.length
            ) && (
              <p className="triage-empty">
                {account && !feed?.permissions.read && filter.source === 'github'
                  ? t('triage.enable')
                  : t('triage.empty')}
              </p>
            )}
          {sections.map((section) => {
            const folded = collapsed.has(section.key)
            const title = heading(section)
            return (
              <section key={section.key}>
                {filter.group !== 'none' && (
                  <div className="triage-heading">
                    {checkbox(section.rows, t('triage.select', { title }), section.key)}
                    <button
                      aria-expanded={!folded}
                      onClick={() => {
                        navigation.current++
                        const next = new Set(collapsed)
                        if (!next.delete(section.key)) next.add(section.key)
                        setCollapsed(next)
                      }}
                    >
                      {title} <span>{section.rows.length}</span>
                      <span
                        className={
                          folded ? 'icon i-lucide-chevron-right' : 'icon i-lucide-chevron-down'
                        }
                        aria-hidden
                      />
                    </button>
                  </div>
                )}
                {!folded &&
                  section.rows.map((row) => (
                    <div
                      key={row.id}
                      className="triage-row"
                      data-selected={row.id === selected?.id}
                    >
                      <input
                        type="checkbox"
                        aria-label={t('triage.select', { title: row.title })}
                        disabled={busy || !!prompt}
                        checked={row.entries.every((entry) => picked.has(entryKey(entry)))}
                        onChange={(event) => {
                          const shift = (event.nativeEvent as MouseEvent).shiftKey
                          toggle(
                            shift ? range(visible, row.id, anchor.current) : [row],
                            event.target.checked,
                          )
                          anchor.current = row.id
                        }}
                      />
                      <button
                        className="triage-open"
                        aria-current={row.id === selected?.id}
                        ref={(button) => {
                          if (button) buttons.current.set(row.id, button)
                          else buttons.current.delete(row.id)
                        }}
                        onClick={(event) =>
                          row.entries[0].source === 'records' && event.detail !== 0
                            ? select(row)
                            : open(row, row.entries[0])
                        }
                      >
                        <small>
                          {row.repo}{' '}
                          {new Date(row.time).toLocaleTimeString(i18n.language, {
                            timeStyle: 'short',
                          })}
                        </small>
                        <strong>{row.title}</strong>
                        <span className="triage-tags">
                          {row.entries.map((entry) => (
                            <small key={entryKey(entry)}>
                              {entry.item.unread && (
                                <span
                                  role="img"
                                  className="triage-dot"
                                  aria-label={t('triage.unread')}
                                />
                              )}
                              {t(`triage.${entry.source}`)}
                              {entry.item.saved && (
                                <span
                                  className="icon i-lucide-bookmark"
                                  aria-label={t('triage.saved')}
                                  role="img"
                                />
                              )}
                            </small>
                          ))}
                        </span>
                        {row.entries.map((entry) => {
                          if (entry.source !== 'github') return null
                          const match = labels.get(entry.item.id)
                          if (!match && !entry.item.ruleAction) return null
                          return (
                            <span key={entryKey(entry)}>
                              {match && feed?.settings && (
                                <Explanation match={match} settings={feed.settings} />
                              )}
                              <RuleStatus item={entry.item} />
                            </span>
                          )
                        })}
                      </button>
                      {retryBookmarks(row.id)}
                    </div>
                  ))}
              </section>
            )
          })}
          {more && (
            <button
              disabled={locked}
              className="triage-load"
              onClick={() => void load({ kind: 'more', done: donePage })}
            >
              {t('triage.load')}
            </button>
          )}
          {(donePage ? feed?.donePartial : feed?.partial) && filter.source !== 'records' && (
            <p className="triage-hint">{t('triage.partial')}</p>
          )}
        </div>
      </section>
      {editor && feed?.permissions.read ? (
        <Rules
          feed={feed}
          now={now}
          hasDraft={hasDraft}
          send={send}
          suggested={editor.item}
          close={() => select(undefined, true)}
        />
      ) : (
        <Details
          manage={(item, action) =>
            action === 'check'
              ? void changeRule({
                  kind: 'action',
                  action: 'check',
                  id: item.id,
                  updatedAt: item.updatedAt,
                  activity: item.activity,
                })
              : action === 'rule'
                ? rules(item)
                : void changeRule({
                    kind: 'exception',
                    id: item.id,
                    updatedAt: item.updatedAt,
                    activity: item.activity,
                    enabled: !item.exception,
                  })
          }
          selected={currentSelection}
          visible={selectedRow}
          back={back}
          trail={records && { notices: records.notices, locate }}
          invoke={invoke}
          manual={manual}
          now={now}
          open={(entry) => selected && open(selectedRow ?? selected, entry)}
          opened={opened}
          renderReader={renderReader}
          locked={locked}
        />
      )}
    </div>
  )
}
