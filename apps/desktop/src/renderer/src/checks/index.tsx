import {
  useCallback,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react'
import type { WorkItem } from '@kiroku/github-sync/work'
import type { Account } from '../../../shared/accounts'
import type {
  Attempt,
  CheckRow,
  ChecksOverview,
  CommitHistory,
  NotificationRuns,
  RunList,
  Job,
  RunRef,
  Step,
  ChecksOutput,
} from '../../../shared/checks'
import type { InboxThread } from '../../../shared/inbox'
import { Jobs, RunPicker } from './Runs'
import { LogReader } from './LogReader'
import { useCodeLines } from '../code/lines'
import { useLabels } from './labels'
import {
  compareJobs,
  initialJob,
  invoke,
  jobLabel,
  needsRefresh,
  sameStep,
  type Call,
  type Issue,
  type LogTab,
  type Request,
} from './model'
import './checks.css'

type Source = Extract<ChecksOutput, { kind: 'source' }> & {
  request: Extract<Request, { kind: 'source' }>
}

function SourceLines({ source }: { source: Source }) {
  const { t } = useLabels()
  const container = useRef<HTMLDivElement>(null)
  const lines = useCodeLines(
    container,
    source.path,
    source.rows.map((row) => row.text),
  )
  return (
    <div
      ref={container}
      className="ci-lines"
      role="region"
      aria-label={t('ciReader.pinned')}
      tabIndex={0}
    >
      {source.rows.map((row, index) => (
        <div key={row.number} data-focus={row.number >= source.line && row.number <= source.end}>
          <span>{row.number}</span>
          <code>
            {lines[index]}
            {row.truncated && <small> {t('ciReader.shortLine')}</small>}
          </code>
        </div>
      ))}
    </div>
  )
}

type Props = {
  item: WorkItem
  account: Account
  evidenceVersion: number
  suspended: boolean
  observeHead(id: string, ticket: number): (head: ChecksOverview) => void
  renderRun?: (input: { reader: string; run: RunRef; jobs: Job[] }) => ReactNode
}

export function ChecksSettings({ account }: { account: Account }) {
  const { t, errors } = useLabels()
  const [memory, setMemory] = useState<boolean>()
  const [issue, setIssue] = useState<Issue>()
  const [saving, setSaving] = useState(false)
  const { version } = account
  useEffect(() => {
    let current = true
    void invoke(version, { kind: 'preference' }).then((result) => {
      if (!current) return
      if (result.kind === 'preference') setMemory(result.memoryOnly)
      if (result.kind === 'error') setIssue(result.reason)
    })
    return () => {
      current = false
    }
  }, [version])
  return (
    <div className="ci-setting">
      <label>
        <input
          type="checkbox"
          disabled={memory === undefined || saving}
          checked={memory === true}
          onChange={async (event) => {
            setSaving(true)
            setIssue(undefined)
            const result = await invoke(version, {
              kind: 'preference',
              memoryOnly: event.target.checked,
            })
            if (result.kind === 'preference') setMemory(result.memoryOnly)
            if (result.kind === 'error') setIssue(result.reason)
            setSaving(false)
          }}
        />
        {t('ciReader.memoryPreference')}
      </label>
      <small>{t('ciReader.memoryNote')}</small>
      {issue && <p role="alert">{errors[issue]}</p>}
    </div>
  )
}

export function ChecksPanel(props: Props) {
  const { t } = useLabels()
  const [open, setOpen] = useState(false)
  if (!props.item.pull || props.account.state !== 'connected') return null
  return (
    <section className="ci-panel" aria-label={t('ciReader.heading')}>
      <button className="ci-toggle" aria-expanded={open} onClick={() => setOpen((value) => !value)}>
        <span className="icon i-lucide-list-checks" aria-hidden />
        {t('ciReader.heading')}
        <span
          className={open ? 'icon i-lucide-chevron-up' : 'icon i-lucide-chevron-down'}
          aria-hidden
        />
      </button>
      {open && <Reader key={props.account.version + '/' + props.item.id} {...props} />}
    </section>
  )
}

type Notice = { item: InboxThread; displayed: () => void }
type ReaderProps =
  | (Props & { notice?: never })
  | {
      account: Account
      notice: Notice
      evidenceVersion: number
      suspended: boolean
      item?: never
      observeHead?: never
      renderRun?: never
    }

export function NotificationChecks({ account, item, displayed }: Notice & { account: Account }) {
  const { t } = useLabels()
  return (
    <section className="ci-panel ci-notification" aria-label={t('ciReader.heading')}>
      <small>{item.repo}</small>
      <h2>{item.title}</h2>
      <Reader
        key={account.version + '/' + item.activity}
        account={account}
        notice={{ item, displayed }}
        evidenceVersion={0}
        suspended={false}
      />
    </section>
  )
}

function useVisibility() {
  const [online, setOnline] = useState(navigator.onLine)
  const [visible, setVisible] = useState(!document.hidden)
  const [foreground, setForeground] = useState(!document.hidden && document.hasFocus())
  useEffect(() => {
    let sleeping = false
    const update = () => {
      setOnline(navigator.onLine)
      setVisible(!sleeping && !document.hidden)
      setForeground(!sleeping && !document.hidden && document.hasFocus())
    }
    window.addEventListener('focus', update)
    window.addEventListener('blur', update)
    document.addEventListener('visibilitychange', update)
    window.addEventListener('offline', update)
    window.addEventListener('online', update)
    const remove = window.kiroku.onGitHubPower((asleep) => {
      sleeping = asleep
      update()
    })
    return () => {
      remove()
      window.removeEventListener('focus', update)
      window.removeEventListener('blur', update)
      document.removeEventListener('visibilitychange', update)
      window.removeEventListener('offline', update)
      window.removeEventListener('online', update)
    }
  }, [])
  return { online, foreground, visible }
}

function Reader(props: ReaderProps) {
  const { online, foreground, visible } = useVisibility()
  const { t } = useLabels()
  if (!online || props.account.status === 'offline')
    return <p role="status">{t('ciReader.offline')}</p>
  return (
    <ConnectedReader
      {...props}
      foreground={foreground && !props.suspended}
      visible={visible && !props.suspended}
    />
  )
}

function ConnectedReader({
  item,
  notice,
  account,
  renderRun,
  suspended,
  evidenceVersion,
  observeHead,
  foreground,
  visible,
}: ReaderProps & { foreground: boolean; visible: boolean }) {
  const { t, errors, status } = useLabels()
  const [reader] = useState(() => crypto.randomUUID())
  const [layout, setLayout] = useState<'summary' | 'all' | 'split'>('summary')
  const [compare, setCompare] = useState<'changes' | 'history' | 'sides'>('changes')
  const [manual, setManual] = useState(false)
  const [issue, setIssue] = useState<Issue>()
  const [limited, setLimited] = useState(false)
  const [denied, setDenied] = useState(false)
  const [loaded, setHead] = useState<{ ticket: number; data: ChecksOverview }>()
  const [origin, setOrigin] = useState<NotificationRuns>()
  const [pullDenied, setPullDenied] = useState(false)
  const [originPending, setOriginPending] = useState(false)
  const [originError, setOriginError] = useState<Issue>()
  const [atOrigin, setAtOrigin] = useState(!!notice)
  const [returnCount, returned] = useState(0)
  const expected = item?.pull?.head
  const head =
    loaded?.ticket === evidenceVersion && (!item || loaded.data.sha === expected)
      ? loaded.data
      : undefined
  const target = evidenceVersion + '/' + expected
  const [older, setOlder] = useState<ChecksOverview>()
  const [revision, setRevision] = useState<string>()
  const [revisionError, setRevisionError] = useState<Issue>()
  const [history, setHistory] = useState<CommitHistory>()
  const [paging, setPaging] = useState(false)
  const [historyError, setHistoryError] = useState<Issue>()
  const [runs, setRuns] = useState<RunList>()
  const [runsError, setRunsError] = useState<Issue>()
  const [runsRetry, retryRuns] = useState(0)
  const [pending, setPending] = useState(false)
  const [selected, setSelected] = useState<string[]>([])
  const [attempts, setAttempts] = useState<Record<string, Attempt>>({})
  const [chosen, setChosen] = useState<Record<string, number>>({})
  const [tabs, setTabs] = useState<(LogTab & { failed?: boolean })[]>([])
  const [active, setActive] = useState('')
  const [showPassed, setShowPassed] = useState(false)
  const [filter, setFilter] = useState('')
  const started = useRef<string | undefined>(undefined)
  const loading = useRef(new Set<string>())
  const [source, setSource] = useState<Source>()
  const [unavailable, setUnavailable] = useState<string[]>([])
  const pin = useRef(0)
  const last = useRef(0)
  const busy = useRef(false)
  const version = account.version
  const number = item?.number ?? (pullDenied ? undefined : origin?.pull)
  const repo = item ? item.repo : notice.item.repo
  const id = item?.id
  const thread = notice?.item.id
  const activity = notice?.item.activity
  const call = useCallback<Call>(
    async (request) => {
      const result = await invoke(version, { ...request, reader })
      if (result.kind === 'error') {
        if (result.reason === 'limited') setLimited(true)
        if (result.reason === 'account') setDenied(true)
        // A denied log invalidates all copies of this step, even if the
        // requesting tab has since been hidden or selected again.
        if (
          request.kind === 'verify' &&
          (result.reason === 'access' || result.reason === 'expired')
        ) {
          setIssue(result.reason)
          setTabs((list) => list.filter((tab) => tab.view !== request.view))
        }
        if (result.revokedJob) {
          setIssue('access')
          setTabs((list) => list.filter((tab) => tab.job.id !== result.revokedJob))
          setAttempts((old) => {
            const next = { ...old }
            for (const [key, attempt] of Object.entries(old)) {
              const jobs = attempt.jobs.filter((job) => job.id !== result.revokedJob)
              if (jobs.length === attempt.jobs.length) continue
              if (!jobs.length) delete next[key]
              else next[key] = { ...attempt, partial: true, jobs }
            }
            return next
          })
        }
      }
      return result
    },
    [reader, version],
  )

  const retainRuns = useCallback((runs: RunRef[]) => {
    const keep = (run: RunRef) =>
      runs.some(
        (known) =>
          known.id === run.id &&
          known.sha === run.sha &&
          known.number === run.number &&
          known.attempt >= run.attempt,
      )
    setTabs((old) => old.filter((tab) => keep(tab.run)))
    setAttempts((old) =>
      Object.fromEntries(Object.entries(old).filter(([, value]) => keep(value.run))),
    )
  }, [])

  useLayoutEffect(() => {
    if (!origin || !number) return
    return window.kiroku.onGitHubAccessDenied((owner, scope) => {
      if (
        owner !== version ||
        repo.toLowerCase() !== scope.repo.toLowerCase() ||
        scope.number !== number
      )
        return
      pin.current++
      last.current++
      setPullDenied(true)
      setAtOrigin(true)
      setHead(undefined)
      setOlder(undefined)
      setRevision(undefined)
      setHistory(undefined)
      setRuns(undefined)
      setSource(undefined)
      setSelected([])
      setChosen({})
      retainRuns(origin.runs)
    })
  }, [origin, number, version, repo, retainRuns])

  const loadOrigin = useCallback(async () => {
    if (!thread || !activity) return
    setOriginError(undefined)
    setOriginPending(true)
    const result = await call({ kind: 'notification', thread, activity })
    setOriginPending(false)
    if (result.kind === 'notification') {
      retainRuns(result.runs)
      setOrigin(result)
      setLimited(false)
    }
    if (result.kind === 'error') setOriginError(result.reason)
  }, [thread, activity, call, retainRuns])

  useEffect(() => {
    if (!thread || !activity || suspended || denied) return
    const timer = window.setTimeout(() => void loadOrigin(), 0)
    return () => window.clearTimeout(timer)
  }, [thread, activity, suspended, denied, loadOrigin])

  const refresh = useCallback(async () => {
    if (busy.current || !number) return
    busy.current = true
    started.current = target
    const observed = id ? observeHead?.(id, evidenceVersion) : undefined
    setPending(true)
    const data = await call({ kind: 'overview', repo, number })
    if (data.kind === 'overview') {
      setHead({ ticket: evidenceVersion, data })
      started.current = id ? evidenceVersion + '/' + data.sha : target
      observed?.(data)
      setLimited(false)
      setIssue(undefined)
    }
    if (data.kind === 'error') {
      if (!thread || data.reason !== 'access') setIssue(data.reason)
      setHead(undefined)
    }
    busy.current = false
    setPending(false)
  }, [call, id, number, repo, evidenceVersion, observeHead, target, thread])

  useEffect(() => {
    const stop = window.kiroku.onGitHubSessionEnded((value) => {
      if (version === value) setDenied(true)
    })
    return () => {
      stop()
      void invoke(version, { kind: 'release', reader })
    }
  }, [version, reader])

  useEffect(() => {
    if (
      suspended ||
      !number ||
      started.current === target ||
      pending ||
      denied ||
      limited ||
      account.status === 'rate-limited' ||
      account.status === 'offline'
    )
      return
    const first = window.setTimeout(() => void refresh(), 0)
    return () => window.clearTimeout(first)
  }, [denied, limited, refresh, account.status, suspended, target, pending, number])

  useEffect(() => {
    if (
      !foreground ||
      denied ||
      limited ||
      account.status === 'offline' ||
      account.status === 'rate-limited'
    )
      return
    const timer = window.setInterval(() => void refresh(), 60000)
    return () => {
      window.clearInterval(timer)
    }
  }, [foreground, denied, limited, refresh, account.status])

  async function showSource(request: Source['request']) {
    const seq = ++pin.current
    const value = await call(request)
    if (seq !== pin.current) return
    if (value.kind === 'source') {
      setSource({ ...value, request })
      setCompare('changes')
      setLayout('summary')
    }
    if (value.kind === 'error') {
      setIssue(value.reason)
      if (value.reason === 'source' || value.reason === 'access') {
        setUnavailable((list) => [...list, request.sha + '/' + request.check + '/' + request.index])
        setSource(undefined)
      }
    }
  }

  async function loadRevision(sha: string) {
    const order = ++last.current
    setAtOrigin(false)
    setRevisionError(undefined)
    setRevision(sha && sha !== head?.sha ? sha : undefined)
    if (!sha || sha === head?.sha) {
      setOlder(undefined)
      return
    }
    setOlder(undefined)
    const response = await call({ kind: 'revision', sha })
    if (order !== last.current) return
    if (response.kind === 'overview') setOlder(response)
    else if (response.kind === 'error') setRevisionError(response.reason)
  }

  const loadAttempt = useCallback(
    async (run: RunRef, attempt: number) => {
      const key = run.id + '/' + attempt
      if (loading.current.has(key)) return
      loading.current.add(key)
      const response = await call({ kind: 'attempt', run: run.id, attempt })
      loading.current.delete(key)
      if (response.kind === 'error') {
        setIssue(response.reason)
        setAttempts((map) => {
          const next = { ...map }
          delete next[key]
          return next
        })
        if (response.reason === 'access')
          setTabs((tabs) =>
            tabs.filter((tab) => tab.run.id !== run.id || tab.run.attempt !== attempt),
          )
        return
      }
      if (response.kind !== 'attempt') return
      setAttempts((map) => ({ ...map, [key]: response }))
      return response
    },
    [call],
  )

  const result = atOrigin ? undefined : revision ? older : head
  const runSha = compare === 'history' && !atOrigin ? (revision ?? head?.sha) : undefined
  useEffect(() => {
    if (!runSha || denied) return
    let current = true
    const timer = window.setTimeout(async () => {
      setRuns(undefined)
      setRunsError(undefined)
      const data = await call({ kind: 'runs', sha: runSha })
      if (!current) return
      if (data.kind === 'runs') setRuns(data)
      if (data.kind === 'error') setRunsError(data.reason)
    }, 0)
    return () => {
      current = false
      window.clearTimeout(timer)
    }
  }, [call, runSha, denied, runsRetry])

  const checks = result?.checks ?? []
  const focus = tabs.find((tab) => tab.view === active) ?? tabs[0]
  const latest =
    focus &&
    [
      head?.checks.find((check) => check.run?.id === focus.run.id)?.run,
      origin?.runs.find((run) => run.id === focus.run.id),
      runs?.runs.find((run) => run.id === focus.run.id),
    ]
      .filter((run): run is RunRef => !!run && run.sha === focus.run.sha)
      .sort((a, b) => b.attempt - a.attempt)[0]
  const originalRun = origin?.attempt && origin.runs.length === 1 ? origin.runs[0] : undefined
  const originalView = useRef<string>(undefined)
  useEffect(() => {
    if (
      focus &&
      originalRun &&
      focus.run.id === originalRun.id &&
      focus.run.attempt === origin?.attempt
    )
      originalView.current = focus.view
  }, [focus, originalRun, origin?.attempt])

  // Refresh only expanded runs which may have changed. A new attempt
  // adds a destination but never selects it or downloads its output.
  const refreshExpanded = useEffectEvent(async (signal: AbortSignal) => {
    if (!head || revision || atOrigin) return
    const runs = new Map<number, RunRef>()
    for (const check of head.checks) {
      if (!check.run || !selected.includes(check.id)) continue
      const run = check.run
      const loaded = attempts[run.id + '/' + run.attempt]
      if (needsRefresh(run, chosen[check.id], loaded)) runs.set(run.id, run)
    }
    for (const run of Array.from(runs.values()).slice(0, 5)) {
      if (signal.aborted) break
      if (!(await loadAttempt(run, run.attempt))) break
    }
  })
  useEffect(() => {
    if (!head || !foreground || denied || limited || account.status === 'rate-limited') return
    const controller = new AbortController()
    const timer = window.setTimeout(() => void refreshExpanded(controller.signal), 0)
    return () => {
      controller.abort()
      window.clearTimeout(timer)
    }
  }, [head, foreground, denied, limited, account.status])

  useEffect(() => {
    if (
      !foreground ||
      !latest ||
      limited ||
      denied ||
      !focus ||
      latest.attempt <= focus.run.attempt ||
      account.status === 'rate-limited'
    )
      return
    const timer = window.setTimeout(() => void loadAttempt(latest, latest.attempt), 0)
    return () => window.clearTimeout(timer)
  }, [latest, foreground, focus, limited, denied, loadAttempt, account.status])

  const failed = useCallback((view: string) => {
    setTabs((tabs) => tabs.map((tab) => (tab.view === view ? { ...tab, failed: true } : tab)))
  }, [])

  function open(run: RunRef, job: Job, step: Step) {
    const tab = tabs.find((existing) => sameStep(existing, run, job, step))
    if (tab && !tab.failed) return setActive(tab.view)
    const view = crypto.randomUUID()
    const next = { view, run, job, step, manual }
    setTabs((list) => (tab ? list.map((item) => (item === tab ? next : item)) : [...list, next]))
    setActive(view)
  }

  async function select(row: CheckRow) {
    const run = row.run
    if (!run) return
    if (selected.includes(row.id)) {
      setSelected((list) => list.filter((id) => id !== row.id))
      return
    }
    setSelected((list) => (layout === 'split' ? [row.id] : [...list, row.id]))
    const attempt = chosen[row.id] ?? run.attempt
    await loadAttempt(run, attempt)
  }

  async function loadHistory(earlier = false) {
    if (paging) return
    setPaging(true)
    setHistoryError(undefined)
    const response = await call({ kind: 'history', earlier })
    setPaging(false)
    if (response.kind === 'history') {
      setLimited(false)
      setHistory(response)
      if (response.changed || response.head !== head?.sha) void refresh()
    }
    if (response.kind === 'error') setHistoryError(response.reason)
  }

  function showHistory() {
    setCompare('history')
    if (!history && number) void loadHistory()
  }
  function returnToNotice() {
    last.current++
    setAtOrigin(true)
    setOlder(undefined)
    setRevision(undefined)
    setRevisionError(undefined)
    returned((value) => value + 1)
    setCompare('changes')
    if (originalView.current && tabs.some((tab) => tab.view === originalView.current))
      setActive(originalView.current)
  }
  const changed = history && (history.changed || (!!head && history.head !== head.sha))

  if (denied) return <p role="alert">{errors.account}</p>
  const matches = checks.filter((row) =>
    (row.name + ' ' + row.provider + ' ' + (row.run?.name ?? ''))
      .toLowerCase()
      .includes(filter.toLowerCase()),
  )
  const displayed =
    layout === 'summary' && !showPassed && !filter
      ? matches.filter((row) => row.state !== 'passed' && row.state !== 'skipped')
      : matches
  const activePair = [focus, ...tabs.filter((tab) => tab !== focus).slice(-1)]
  const primary = focus && attempts[focus.run.id + '/' + focus.run.attempt]
  const secondary = latest && attempts[latest.id + '/' + latest.attempt]

  return (
    <div className="ci-content">
      {notice && (
        <div className="ci-tools">
          <button aria-pressed={atOrigin} onClick={returnToNotice}>
            {t('ciReader.original')}
          </button>
          {origin?.actionsPage && (
            <button onClick={() => void call({ kind: 'actionsPage' })}>
              {t('ciReader.actionsPage')}{' '}
              <span className="icon i-lucide-arrow-up-right" aria-hidden />
            </button>
          )}
          {origin && !!origin.runs.length && !number && (
            <button disabled={originPending} onClick={() => void loadOrigin()}>
              {t('ciReader.refreshRuns')}
            </button>
          )}
          {pullDenied && <span role="alert">{t('ciReader.pullAccess')}</span>}
          {originPending && <span role="status">{t('ciReader.checking')}</span>}
          {originError && <span role="alert">{errors[originError]}</span>}
          {origin && !origin.runs.length && <span>{t('ciReader.noRun')}</span>}
          {(originError || (origin && !origin.runs.length)) && (
            <button disabled={originPending} onClick={() => void loadOrigin()}>
              {t('triage.retry')}
            </button>
          )}
        </div>
      )}
      {number && (
        <div className="ci-tools ci-head">
          {notice && <span>#{number}</span>}
          <strong>{t('ciReader.current')}</strong>
          <code title={head?.sha}>{head?.sha.slice(0, 7)}</code>
          <span data-state={head?.state}>{status[head?.state ?? 'unknown']}</span>
          <button onClick={() => void refresh()} disabled={pending}>
            <span className="icon i-lucide-refresh-cw" aria-hidden />
            {pending ? t('ciReader.checking') : t('ciReader.refresh')}
          </button>
          {atOrigin && (
            <button onClick={() => void loadRevision('')}>{t('ciReader.showCurrent')}</button>
          )}
        </div>
      )}
      {(limited || issue) && (
        <p role="alert">{limited ? errors.limited : issue && errors[issue]}</p>
      )}
      {!atOrigin && (
        <div className="ci-tools ci-layout">
          <button
            aria-pressed={layout === 'summary'}
            onClick={() => {
              setLayout('summary')
              setShowPassed(false)
            }}
          >
            {t('ciReader.summary')}
          </button>
          <button aria-pressed={layout === 'all'} onClick={() => setLayout('all')}>
            {t('ciReader.all')}
          </button>
          <button aria-pressed={layout === 'split'} onClick={() => setLayout('split')}>
            {t('ciReader.split')}
          </button>
          <input
            type="search"
            spellCheck={false}
            autoComplete="off"
            value={filter}
            aria-label={t('ciReader.filter')}
            placeholder={t('ciReader.filter')}
            onChange={(event) => setFilter(event.target.value)}
          />
        </div>
      )}
      <div className="ci-tools">
        <button aria-pressed={compare === 'changes'} onClick={() => setCompare('changes')}>
          {t('ciReader.changes')}
        </button>
        {number && (
          <button aria-pressed={compare === 'history'} onClick={showHistory}>
            {t('ciReader.history')}
          </button>
        )}
        <button aria-pressed={compare === 'sides'} onClick={() => setCompare('sides')}>
          {t('ciReader.sides')}
        </button>
      </div>
      {compare === 'history' && number && (
        <div className="ci-tools">
          {history && (
            <>
              <select
                aria-label={t('ciReader.revision')}
                value={atOrigin ? 'original' : (revision ?? '')}
                onChange={(event) =>
                  event.target.value === 'original'
                    ? returnToNotice()
                    : void loadRevision(event.target.value)
                }
              >
                {notice && <option value="original">{t('ciReader.original')}</option>}
                <option value="">{t('ciReader.current')}</option>
                {revision && !history.commits.includes(revision) && (
                  <option value={revision}>{revision.slice(0, 12)}</option>
                )}
                {history.commits
                  .filter((sha) => sha !== head?.sha || sha === revision)
                  .map((sha) => (
                    <option key={sha} value={sha}>
                      {sha.slice(0, 12)}
                    </option>
                  ))}
              </select>
              <span role="status">
                {history.total === undefined
                  ? t('ciReader.loaded', { loaded: history.commits.length })
                  : t('ciReader.loadedTotal', {
                      loaded: history.commits.length,
                      total: history.total,
                    })}
              </span>
              {changed ? (
                <span role="alert">{t('ciReader.changedComparison')}</span>
              ) : (
                history.partial && <span>{t('ciReader.incompleteHistory')}</span>
              )}
            </>
          )}
          {historyError && <span role="alert">{errors[historyError]}</span>}
          {paging && <small role="status">{t('ciReader.checking')}</small>}
          {!changed && history?.earlier && (
            <button disabled={paging} onClick={() => void loadHistory(true)}>
              {historyError ? t('triage.retry') : t('ciReader.earlierCommits')}
            </button>
          )}
          {(changed || history?.partial || (historyError && !history)) && (
            <button disabled={paging} onClick={() => void loadHistory()}>
              {t('ciReader.refreshHistory')}
            </button>
          )}
        </div>
      )}
      {revision && (
        <div className="ci-tools">
          <strong>{t('ciReader.revision')}</strong>
          <code title={revision}>{revision.slice(0, 7)}</code>
          <button onClick={() => void loadRevision('')}>{t('ciReader.current')}</button>
          {revisionError ? (
            <>
              <span role="alert">{errors[revisionError]}</span>
              <button onClick={() => void loadRevision(revision)}>{t('triage.retry')}</button>
            </>
          ) : (
            !older && <small role="status">{t('ciReader.checking')}</small>
          )}
        </div>
      )}
      {result?.partial && <p>{t('ciReader.partial')}</p>}
      <label className="ci-manual">
        <input
          type="checkbox"
          checked={manual}
          onChange={(event) => setManual(event.target.checked)}
        />
        {t('ciReader.startManual')}
      </label>
      <div
        className="ci-columns"
        data-split={layout === 'split' && tabs.length > 0 && compare !== 'sides'}
      >
        <div className="ci-checks">
          {atOrigin && origin && !!origin.runs.length && (
            <RunPicker
              key={'origin/' + returnCount}
              runs={origin.runs}
              partial={origin.partial}
              displayed={notice?.displayed}
              original={origin.attempt}
              open={open}
              attempts={attempts}
              load={loadAttempt}
              call={call}
            />
          )}
          {runSha &&
            (runs?.sha === runSha ? (
              <RunPicker
                key={runSha}
                runs={runs.runs}
                partial={runs.partial}
                open={open}
                attempts={attempts}
                load={loadAttempt}
                call={call}
              />
            ) : runsError ? (
              <div className="ci-tools">
                <span role="alert">
                  {t('ciReader.runs')} · {errors[runsError]}
                </span>
                <button onClick={() => retryRuns((value) => value + 1)}>{t('triage.retry')}</button>
              </div>
            ) : (
              <span role="status">{t('ciReader.checking')}</span>
            ))}
          {!displayed.length && !!result && (
            <p>
              {filter
                ? t('ciReader.noMatches')
                : result.partial
                  ? t('ciReader.partial')
                  : checks.length
                    ? t('ciReader.noFailure')
                    : status.none}
            </p>
          )}
          {displayed.map((row) => {
            const run = row.run
            const selectedAttempt = run && (chosen[row.id] ?? run.attempt)
            const loaded = run && attempts[run.id + '/' + selectedAttempt]
            return (
              <div className="ci-check" data-state={row.state} key={row.id}>
                <div className="ci-tools">
                  <span className="ci-result" data-state={row.state}>
                    {status[row.state]}
                  </span>
                  <strong>{row.name}</strong>
                  <small>{row.provider}</small>
                </div>
                {row.description && <p className="ci-description">{row.description}</p>}
                {row.external && (
                  <div className="ci-note ci-provider">
                    <small>{t('ciReader.external')}</small>
                    {row.external.address && (
                      <>
                        <strong dir="ltr">{row.external.address.host}</strong>
                        <code dir="ltr">{row.external.address.url}</code>
                      </>
                    )}
                  </div>
                )}
                {row.annotations.map((note, i) => (
                  <div className="ci-note" key={i}>
                    <small>{t('ciReader.annotation')}</small>
                    {note.source &&
                    result &&
                    !unavailable.includes(result.sha + '/' + row.id + '/' + i) ? (
                      <button
                        title={t('ciReader.pin')}
                        onClick={() =>
                          void showSource({
                            kind: 'source',
                            check: row.id,
                            index: i,
                            sha: result.sha,
                            path: note.path,
                            line: note.line,
                          })
                        }
                      >
                        {note.path}:{note.line}
                        <span className="icon i-lucide-pin" aria-hidden />
                      </button>
                    ) : (
                      <code>
                        {note.path}
                        {note.line ? ':' + note.line : ''}
                      </code>
                    )}
                    <span>{note.message}</span>
                  </div>
                ))}
                {row.partial && <small>{t('ciReader.partialNotes')}</small>}
                {run && (
                  <div className="ci-tools">
                    <button
                      aria-expanded={selected.includes(row.id)}
                      onClick={() => void select(row)}
                    >
                      {t('ciReader.steps')}
                    </button>
                    <button
                      onClick={() =>
                        void call({ kind: 'browser', run: run.id, attempt: run.attempt })
                      }
                    >
                      {t('ciReader.run', {
                        name: run.name,
                        number: run.number,
                        attempt: run.attempt,
                      })}
                      <span className="icon i-lucide-arrow-up-right" aria-hidden />
                    </button>
                  </div>
                )}
                {run && selected.includes(row.id) && (
                  <div className="ci-details">
                    {run.attempt > 1 && (
                      <div className="ci-tools">
                        <label>
                          {t('ciReader.attempt')}{' '}
                          <select
                            value={selectedAttempt}
                            onChange={(event) => {
                              const attempt = Number(event.target.value)
                              setChosen((map) => ({ ...map, [row.id]: attempt }))
                              void loadAttempt(run, attempt)
                            }}
                          >
                            {Array.from(
                              { length: Math.min(run.attempt, 100) },
                              (_, i) => run.attempt - i,
                            ).map((number) => (
                              <option key={number} value={number}>
                                {number}
                              </option>
                            ))}
                          </select>
                        </label>
                      </div>
                    )}
                    {loaded ? (
                      <>
                        <div className="ci-tools">
                          <strong>
                            {t('ciReader.run', {
                              name: run.name,
                              number: run.number,
                              attempt: loaded.run.attempt,
                            })}
                          </strong>
                          <span data-state={loaded.state}>{status[loaded.state]}</span>
                          {renderRun?.({ reader, run: loaded.run, jobs: loaded.jobs })}
                        </div>
                        {loaded.partial && <p>{t('ciReader.partial')}</p>}
                        <Jobs
                          key={loaded.run.id + '/' + loaded.run.attempt}
                          result={loaded}
                          initial={initialJob(
                            loaded,
                            attempts[run.id + '/' + run.attempt],
                            row.name,
                            row.job,
                          )}
                          open={open}
                        />
                      </>
                    ) : (
                      !issue && <small role="status">{t('ciReader.checking')}</small>
                    )}
                  </div>
                )}
              </div>
            )
          })}
          {matches.length > displayed.length && (
            <button onClick={() => setShowPassed(true)}>
              {t('ciReader.showPassed', { total: matches.length - displayed.length })}
            </button>
          )}
        </div>
        <div className="ci-reading">
          {focus && compare === 'changes' && (
            <div className="ci-notice">
              {latest && latest.attempt > focus.run.attempt ? (
                <>
                  <strong>
                    {t('ciReader.newAttempt', { old: focus.run.attempt, latest: latest.attempt })}
                  </strong>
                  {primary &&
                    secondary &&
                    compareJobs(primary, secondary).map(({ job, state }) => (
                      <div key={job.id}>
                        {jobLabel(job)} · {status[job.state]} → {status[state]}
                      </div>
                    ))}
                  {secondary && (
                    <Jobs
                      key={focus.view + '/' + latest.attempt}
                      result={secondary}
                      initial={initialJob(secondary, primary, focus.job.name, focus.job.id)}
                      open={open}
                    />
                  )}
                </>
              ) : head && focus.run.sha !== head.sha ? (
                t('ciReader.otherCommit')
              ) : (
                t('ciReader.independent')
              )}
            </div>
          )}
          {compare === 'sides' && tabs.length < 2 && <p>{t('ciReader.openAnother')}</p>}
          {tabs.length > 0 && (
            <div className="ci-tools">
              {tabs.map((tab) => (
                <button
                  key={tab.view}
                  aria-pressed={tab === focus}
                  onClick={() => setActive(tab.view)}
                >
                  {jobLabel(tab.job)} · #{tab.run.number}.{tab.run.attempt} · {tab.step.number}
                </button>
              ))}
            </div>
          )}
          <div
            className="ci-tabs"
            data-compare={compare === 'sides' || (!!source && !!tabs.length)}
          >
            {tabs.map((tab) => (
              <LogReader
                key={tab.view}
                tab={tab}
                call={call}
                visible={
                  visible && (compare === 'sides' ? activePair.includes(tab) : focus === tab)
                }
                failed={failed}
                reopen={() => open(tab.run, tab.job, tab.step)}
                close={() => setTabs((list) => list.filter((other) => other !== tab))}
              />
            ))}
            {source && compare !== 'sides' && (
              <aside className="ci-source">
                <div className="ci-tools">
                  <strong>{t('ciReader.pinned')}</strong>
                  <button
                    onClick={() => {
                      pin.current++
                      setSource(undefined)
                    }}
                  >
                    {t('ciReader.unpin')}
                  </button>
                </div>
                <button onClick={() => void showSource({ ...source.request, browse: true })}>
                  {source.path}:{source.line}
                  <span className="icon i-lucide-arrow-up-right" aria-hidden />
                </button>
                <code title={source.sha}>{source.sha.slice(0, 7)}</code>
                <SourceLines source={source} />
              </aside>
            )}
          </div>
        </div>
      </div>
    </div>
  )
}
