import { Activity, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { LogRow, Progress } from '../../../shared/checks'
import { Find, Highlight } from './Find'
import { useLabels } from './labels'
import {
  focusLine,
  focusedRange,
  jobLabel,
  nearby,
  extendAt,
  pageRange,
  retryLine,
  selectedGroup,
  type Page,
  type Call,
  type Excerpt,
  type Issue,
  type LogTab,
  type Request,
} from './model'

function amount(value: number) {
  return value < 1024
    ? value + ' B'
    : value < 1048576
      ? (value / 1024).toFixed(1) + ' KiB'
      : (value / 1048576).toFixed(1) + ' MiB'
}

type Passage = { page?: Page; top: number }
type Position = Passage & {
  line: number
  focus: number
  tail: boolean
  excerpt: Excerpt
  full: boolean
  beforeFull?: Passage
}
type Bookmark = Position & { rows: LogRow[] }

export function LogReader({
  tab,
  call,
  visible,
  reopen,
  failed,
  close,
}: {
  tab: LogTab
  call: Call
  visible: boolean
  reopen: () => void
  failed: (view: string) => void
  close: () => void
}) {
  const { t, errors } = useLabels()
  const { view, run, step, job } = tab
  const [data, setData] = useState<Progress>()
  const [issue, setIssue] = useState<Issue>()
  const [access, setAccess] = useState<'pending' | Issue>()
  const readable = visible && !access
  const [busy, setBusy] = useState(false)
  const [manual, setManual] = useState(tab.manual)
  const [paused, setPaused] = useState(false)
  const [line, setLine] = useState<number>()
  const [back, setBack] = useState<Position>()
  const [expanded, setExpanded] = useState<Record<number, Excerpt>>({})
  const [full, setFull] = useState(false)
  const [page, setPage] = useState<Page>()
  const [rows, setRows] = useState<LogRow[]>([])
  const [index, setIndex] = useState(false)
  const [target, setTarget] = useState('')
  const [pending, setPending] = useState<number>()
  const [invalid, setInvalid] = useState(false)
  const [query, highlight] = useState('')
  const [generation, resetSearch] = useState(0)
  const [previous, setPrevious] = useState<Bookmark>()
  const [verified, setVerified] = useState(false)
  const [unmatched, setUnmatched] = useState(false)
  const [lookback, setLookback] = useState<number>()
  const sequence = useRef({ currentRequest: 0 })
  const viewport = useRef<HTMLDivElement>(null)
  const anchor = useRef<{ first: number; top: number } | null>(null)
  const scroll = useRef<number | undefined>(undefined)
  const displayed = useRef({ first: 0, focus: 0 })
  const focusRow = useRef(1)
  const excerptPage = useRef<Passage | undefined>(undefined)

  const perform = useCallback(
    async (request: Extract<Request, { kind: 'advance' | 'cancel' | 'open' | 'retry' }>) => {
      const current = ++sequence.current.currentRequest
      setIssue(undefined)
      setBusy(true)
      const response = await call(request)
      if (current !== sequence.current.currentRequest) return
      setBusy(false)
      if (response.kind === 'progress') {
        if (request.kind === 'retry') {
          setPaused(false)
          if (request.fromStart) {
            setRows([])
            setPrevious(undefined)
            setVerified(false)
            anchor.current = null
            scroll.current = 0
            setPage(undefined)
            setBack(undefined)
            setExpanded({})
            setIndex(false)
            setFull(false)
            excerptPage.current = undefined
            setPending(undefined)
            setQueryReset()
          }
        }
        if (response.phase === 'changed') setPending(undefined)
        setData(response)
        return true
      } else if (response.kind === 'error') {
        setPaused(true)
        if (
          request.kind === 'retry' &&
          response.reason !== 'access' &&
          response.reason !== 'expired' &&
          response.reason !== 'account'
        ) {
          setAccess(response.reason)
          return
        }
        setIssue(response.reason)
        if (
          request.kind === 'open' ||
          response.reason === 'access' ||
          response.reason === 'expired' ||
          response.reason === 'account'
        ) {
          failed(request.view)
          setRows([])
          setData(undefined)
          setPrevious(undefined)
        }
      }
      function setQueryReset() {
        highlight('')
        resetSearch((n) => n + 1)
      }
    },
    [call, failed],
  )

  useEffect(() => {
    const active = sequence.current
    const timer = window.setTimeout(
      () =>
        void perform({
          kind: 'open',
          view,
          run: run.id,
          attempt: run.attempt,
          job: job.id,
          step: step.number,
        }),
      0,
    )
    return () => {
      window.clearTimeout(timer)
      active.currentRequest++
      void call({ kind: 'close', view })
    }
  }, [call, perform, view, run.id, run.attempt, job.id, step.number])

  // Hide the passage before the next activation, including when a second
  // column appears or closing another tab makes this one visible again.
  if (!visible && access !== 'pending') setAccess('pending')

  useEffect(() => {
    if (!visible || access !== 'pending' || !data || busy) return
    let current = true
    void call({ kind: 'verify', view }).then((response) => {
      if (!current) return
      if (response.kind === 'done') setAccess(undefined)
      else setAccess(response.kind === 'error' ? response.reason : 'unavailable')
    })
    return () => {
      current = false
    }
  }, [access, busy, call, data, view, visible])

  useEffect(() => {
    if (
      !readable ||
      busy ||
      paused ||
      data?.phase !== 'reading' ||
      (manual && data.bytes > 0 && (!pending || pending <= data.lines))
    )
      return
    const timer = window.setTimeout(() => void perform({ kind: 'advance', view }), 0)
    return () => window.clearTimeout(timer)
  }, [readable, busy, paused, manual, view, pending, data, perform])

  const selected = data ? focusLine(data, line) : 1
  const excerpt = expanded[selected] ?? nearby
  // At EOF the selection represents the last ten lines. Pinning its first line
  // as a search hit would replace the tail with a five-line radius.
  const tail = !!data && !line && data.phase === 'complete' && !data.errors.length
  const group = data && selectedGroup(data, selected, excerpt.groupStart)
  const inGroup = !full && excerpt.mode === 'group' && !!group
  const range = data ? focusedRange(data, selected, excerpt, full, tail) : { start: 1, end: 0 }
  const first = data?.first ?? 1
  // The size cap may split even a ten-line excerpt. Prefer the exit line
  // unless the reader explicitly pages away or chooses an earlier group.
  const center = tail && !inGroup ? range.end : selected
  const { start, count, focus } = pageRange(
    range,
    center,
    first,
    page,
    rows.length > 0 && (line !== undefined || !!page),
  )

  useEffect(() => {
    if (!count || !readable) return
    let current = true
    void call({ kind: 'rows', view, start, count, focus }).then((response) => {
      if (!current) return
      if (response.kind === 'rows' && response.rows.length) {
        focusRow.current = focus
        setRows(response.rows)
      }
      if (response.kind === 'error') setIssue(response.reason)
    })
    return () => {
      current = false
    }
  }, [call, view, readable, start, count, focus, generation])

  // Anchor an expansion at its previous position. After changing pages,
  // ensure that a line in the middle of a long group is actually visible.
  useLayoutEffect(() => {
    const el = viewport.current
    if (!el || !rows.length) return
    const saved = anchor.current
    const previous = displayed.current
    const focus = focusRow.current
    displayed.current = { first: rows[0].number, focus }
    anchor.current = null
    if (saved) {
      const node = el.querySelector<HTMLElement>('[data-line="' + saved.first + '"]')
      if (node) {
        el.scrollTop += node.getBoundingClientRect().top - saved.top
        return
      }
    }
    if (scroll.current !== undefined) {
      el.scrollTop = scroll.current
      scroll.current = undefined
      return
    }
    if (previous.first === rows[0].number && previous.focus === focus) return
    const node = el.querySelector<HTMLElement>('[data-line="' + focus + '"]')
    if (!node) return
    const bounds = el.getBoundingClientRect()
    const target = node.getBoundingClientRect()
    if (target.top < bounds.top || target.bottom > bounds.bottom)
      el.scrollTop += target.top - bounds.top - Math.min(96, bounds.height / 3)
  }, [rows])

  const position = useCallback(
    (): Position => ({
      line: selected,
      focus: page?.line ?? center,
      tail,
      excerpt,
      page,
      full,
      top: viewport.current?.scrollTop ?? 0,
      beforeFull: excerptPage.current,
    }),
    [selected, center, tail, excerpt, page, full],
  )

  const jump = useCallback(
    (n: number, restore?: Position) => {
      setPending(undefined)
      setInvalid(false)
      setLookback(undefined)
      if (n < first) {
        setLookback(n)
        return
      }
      setBack(position())
      setLine(restore?.tail ? undefined : (restore?.line ?? n))
      anchor.current = null
      setPage(restore?.page)
      scroll.current = restore?.top
      excerptPage.current = restore?.beforeFull
      if (restore) {
        setExpanded((map) => ({ ...map, [restore.line]: restore.excerpt }))
        setFull(restore.full)
      }
      displayed.current = { first: 0, focus: 0 }
    },
    [first, position],
  )

  useEffect(() => {
    if (!readable || !pending || !data) return
    // Defer the jump until the new batch is visible. A new destination or a
    // manual selection clears this callback before it can move the viewport.
    const timer = window.setTimeout(() => {
      if (pending <= data.lines && !data.verifying) jump(pending)
      else if (data.phase === 'complete' || data.phase === 'limit') {
        setPending(undefined)
        setInvalid(true)
      }
    }, 0)
    return () => window.clearTimeout(timer)
  }, [data, jump, pending, readable])

  const comparable =
    previous &&
    previous.rows.length > 0 &&
    previous.line >= first &&
    previous.line <= (data?.lines ?? 0) &&
    previous.rows[0].number >= first &&
    previous.rows[previous.rows.length - 1].number <= (data?.lines ?? 0)
  useEffect(() => {
    if (!readable || !previous || verified || unmatched || !comparable) return
    let active = true
    const old = previous.rows
    void call({ kind: 'rows', view, start: old[0].number, count: old.length }).then((response) => {
      if (!active || response.kind !== 'rows') return
      if (
        response.rows.length === old.length &&
        response.rows.every(
          (row, i) =>
            !row.truncated &&
            !old[i].truncated &&
            row.number === old[i].number &&
            row.text === old[i].text,
        )
      )
        setVerified(true)
      else setUnmatched(true)
    })
    return () => {
      active = false
    }
  }, [previous, verified, unmatched, comparable, call, view, readable])

  function update(values: Partial<Excerpt>, boundary?: Page) {
    const current = viewport.current?.querySelector<HTMLElement>('[data-line]')
    anchor.current =
      boundary && current && rows.length
        ? { first: rows[0].number, top: current.getBoundingClientRect().top }
        : null
    if (!tail) setLine(selected)
    setPage(boundary)
    setPending(undefined)
    setExpanded((map) => ({ ...map, [selected]: { ...excerpt, ...values } }))
  }

  function retry(fromStart: boolean, through?: number) {
    const mark = { ...position(), rows }
    void perform({ kind: 'retry', view, fromStart }).then((started) => {
      if (!started) return
      setLine((choice) => retryLine(fromStart, choice, mark.rows.length ? mark.line : undefined))
      if (fromStart) {
        // Only compare against a fresh body. An older response can still
        // be visible while the new request is opening.
        setPrevious(mark.rows.length ? mark : undefined)
        setVerified(false)
        setUnmatched(false)
        setLookback(undefined)
      }
      if (through) {
        setPending(through)
        setManual(true)
      }
    })
  }

  function browse(next: Page) {
    setPending(undefined)
    if (!tail) setLine(selected)
    setLookback(undefined)
    anchor.current = null
    scroll.current = undefined
    setPage(next)
  }

  function returnToMark(mark: Bookmark) {
    jump(mark.focus, mark)
    setPrevious(undefined)
  }

  const actualStart = rows[0]?.number ?? start
  const last = rows.at(-1)?.number ?? 0
  const ended = data?.phase === 'complete'
  const retryable = data?.phase === 'interrupted' || data?.phase === 'cancelled'
  const earliest = inGroup ? range.start : 1
  const latest = inGroup ? range.end : (data?.lines ?? 0)
  const hasRoom = last > 0 && last < latest
  const canContinue = data?.phase === 'reading' || data?.phase === 'approval'
  return (
    <section
      className="ci-log"
      hidden={!visible}
      aria-label={jobLabel(job) + ' / ' + step.name}
      onKeyDown={(event) => {
        if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'f') {
          const input = event.currentTarget.querySelector<HTMLInputElement>('input[type=search]')
          if (input) {
            event.preventDefault()
            event.stopPropagation()
            input.select()
            input.focus()
          }
        }
      }}
    >
      <div className="ci-tools ci-log-head">
        <strong>
          {jobLabel(job)} / {step.number}. {step.name}
        </strong>
        <button onClick={close} aria-label={t('ciReader.closeLog')} title={t('ciReader.closeLog')}>
          <span className="icon i-lucide-x" aria-hidden />
        </button>
      </div>
      <div className="ci-tools">
        <code title={run.sha}>{run.sha.slice(0, 7)}</code>
        <button onClick={() => void call({ kind: 'browser', run: run.id, attempt: run.attempt })}>
          {t('ciReader.run', { name: run.name, number: run.number, attempt: run.attempt })}
          <span aria-hidden className="icon i-lucide-arrow-up-right" />
        </button>
      </div>
      {issue && <p role="alert">{errors[issue]}</p>}
      {!data && issue && <button onClick={reopen}>{t('retryEvidence')}</button>}
      {((!data && !issue) || (data && access === 'pending')) && (
        <p role="status">{t('ciReader.connecting')}</p>
      )}
      {data && access && access !== 'pending' && (
        <div>
          <p role="alert">{errors[access]}</p>
          <button onClick={() => setAccess('pending')}>{t('retryEvidence')}</button>
        </div>
      )}
      {data && (
        <Activity mode={readable ? 'visible' : 'hidden'}>
          <div className="ci-tools ci-progress">
            <span>{t('ciReader.received', { amount: amount(data.bytes), lines: data.lines })}</span>
            {data.cumulative !== data.bytes && (
              <span>{t('ciReader.cumulative', { amount: amount(data.cumulative) })}</span>
            )}
            <small>
              {
                {
                  buffer: t('ciReader.buffer'),
                  temporary: t('ciReader.temporary'),
                  memory: t('ciReader.memory'),
                  fallback: t('ciReader.fallback'),
                }[data.storage]
              }
            </small>
          </div>
          {data.truncated && <p>{t('ciReader.truncated')}</p>}
          {data.verifying && <p role="status">{t('ciReader.verifying')}</p>}
          {first > 1 && <p>{t('ciReader.retained', { line: first })}</p>}
          {canContinue && (
            <div className="ci-tools">
              <button
                aria-pressed={!manual}
                onClick={() => {
                  setManual(false)
                  setPaused(false)
                }}
              >
                {t('ciReader.progressive')}
              </button>
              <button
                aria-pressed={manual}
                onClick={() => {
                  setManual(true)
                  setPaused(false)
                }}
              >
                {t('ciReader.manual')}
              </button>
              {data.phase === 'reading' &&
                (manual ? (
                  <button disabled={busy} onClick={() => void perform({ kind: 'advance', view })}>
                    {t('ciReader.more')}
                  </button>
                ) : (
                  <button onClick={() => setPaused((value) => !value)}>
                    {paused ? t('ciReader.resume') : t('ciReader.pause')}
                  </button>
                ))}
              <button onClick={() => void perform({ kind: 'cancel', view })}>
                {t('ciReader.cancel')}
              </button>
            </div>
          )}
          {data.phase === 'approval' && (
            <div className="ci-notice">
              <p>{t('ciReader.approval')}</p>
              <button
                disabled={busy}
                onClick={() => {
                  setPaused(false)
                  void perform({ kind: 'advance', view, approve: true })
                }}
              >
                {t('ciReader.approve')}
              </button>
            </div>
          )}
          {data.phase === 'limit' && <p role="status">{t('ciReader.limit')}</p>}
          {data.phase === 'changed' && <p role="alert">{t('ciReader.changed')}</p>}
          {(retryable || data.phase === 'changed' || lookback) && (
            <div className="ci-notice">
              <p>
                {lookback
                  ? t('ciReader.lookback', { line: lookback })
                  : retryable
                    ? t('ciReader.interrupted')
                    : null}{' '}
                {t('ciReader.cost')}
              </p>
              {retryable && !lookback && (
                <button disabled={busy} onClick={() => retry(false)}>
                  {t('ciReader.retry')}
                </button>
              )}
              <button disabled={busy} onClick={() => retry(true, lookback)}>
                {t('ciReader.restart')}
              </button>
              {lookback && (
                <button onClick={() => setLookback(undefined)}>{t('ciReader.dismiss')}</button>
              )}
            </div>
          )}
          {previous && (
            <details className="ci-previous">
              <summary>{t('ciReader.before', { line: previous.line })}</summary>
              {verified && comparable && (
                <button onClick={() => returnToMark(previous)}>{t('ciReader.return')}</button>
              )}
              {unmatched && <p>{t('ciReader.changed')}</p>}
              <pre>{previous.rows.map((row) => row.number + '  ' + row.text).join('\n')}</pre>
            </details>
          )}
          {!!data.lines && (
            <>
              <Find
                key={generation}
                view={view}
                call={call}
                data={data}
                jump={jump}
                highlight={highlight}
              />
              <form
                className="ci-tools"
                onSubmit={(event) => {
                  event.preventDefault()
                  const n = Number(target)
                  setPending(undefined)
                  setLookback(undefined)
                  if (
                    !/^[1-9]\d{0,8}$/.test(target) ||
                    n > 134217728 ||
                    (!canContinue && !retryable && n > data.lines)
                  ) {
                    setInvalid(true)
                    return
                  }
                  setInvalid(false)
                  if (n <= data.lines) jump(n)
                  else {
                    setPending(n)
                    setPaused(false)
                  }
                }}
              >
                <input
                  className="ci-line-input"
                  inputMode="numeric"
                  aria-label={t('ciReader.line')}
                  placeholder={t('ciReader.line')}
                  value={target}
                  onChange={(event) => {
                    setTarget(event.target.value)
                    setPending(undefined)
                  }}
                />
                <button>{t('ciReader.go')}</button>
                {back && (
                  <button type="button" onClick={() => jump(back.focus, back)}>
                    {t('ciReader.back', { line: back.focus })}
                  </button>
                )}
                {pending && (
                  <button type="button" onClick={() => setPending(undefined)}>
                    {t('ciReader.stopJump', { line: pending })}
                  </button>
                )}
                {invalid && <span role="alert">{t('ciReader.invalidLine')}</span>}
              </form>
              {!!data.errors.length && (
                <div className="ci-tools">
                  <select
                    aria-label={t('ciReader.errors')}
                    value={data.errors.some((error) => error.start === selected) ? selected : ''}
                    onChange={(event) => {
                      if (event.target.value) jump(Number(event.target.value))
                    }}
                  >
                    <option value="">
                      {t('ciReader.locations', { total: data.errors.length })}
                    </option>
                    {data.errors.map((error, i) => (
                      <option value={error.start} key={error.start}>
                        {t('ciReader.location', { line: error.start, index: i + 1 })}
                      </option>
                    ))}
                  </select>
                  {ended && !data.truncated && (
                    <button aria-expanded={index} onClick={() => setIndex((value) => !value)}>
                      {t('ciReader.index')}
                    </button>
                  )}
                </div>
              )}
              {ended && index && !data.truncated && (
                <div className="ci-index">
                  {data.errors.map((error) => (
                    <button key={error.start} onClick={() => jump(error.start)}>
                      L{error.start}–{error.end}
                    </button>
                  ))}
                </div>
              )}
              <div className="ci-tools">
                {!full && (
                  <>
                    <button
                      aria-pressed={excerpt.mode === 'compact'}
                      onClick={() => update({ ...nearby, mode: 'compact' })}
                    >
                      {t('ciReader.compact')}
                    </button>
                    <select
                      aria-label={t('ciReader.context')}
                      value={excerpt.mode === 'nearby' ? excerpt.radius : ''}
                      onChange={(event) => {
                        if (event.target.value)
                          update({ ...nearby, radius: Number(event.target.value) })
                      }}
                    >
                      <option disabled value="">
                        {t('ciReader.context')}
                      </option>
                      {[2, 5, 10].map((n) => (
                        <option key={n} value={n}>
                          {t('ciReader.nearby', { size: n })}
                        </option>
                      ))}
                    </select>
                    {group && (
                      <button
                        aria-pressed={inGroup}
                        onClick={() =>
                          update({ ...nearby, mode: 'group', groupStart: group.start })
                        }
                      >
                        {t('ciReader.group', { name: group.name })}
                      </button>
                    )}
                    {data.groups.length > 1 && (
                      <select
                        aria-label={t('ciReader.groups')}
                        value={inGroup && group ? group.start : ''}
                        onChange={(event) => {
                          const start = Number(event.target.value)
                          const next = data.groups.find((item) => item.start === start)
                          if (!next) return
                          const location =
                            data.errors.find(
                              (item) => item.start >= start && item.start <= next.end,
                            )?.start ?? start
                          jump(location)
                          if (location >= first)
                            setExpanded((map) => ({
                              ...map,
                              [location]: { ...nearby, mode: 'group', groupStart: start },
                            }))
                        }}
                      >
                        <option value="" disabled>
                          {t('ciReader.groups')}
                        </option>
                        {data.groups.map((item) => (
                          <option key={item.start} value={item.start}>
                            {item.name} · L{item.start}–{item.end}
                          </option>
                        ))}
                      </select>
                    )}
                  </>
                )}
                <button
                  onClick={() => {
                    if (!tail) setLine(selected)
                    const previous = full ? excerptPage.current : undefined
                    excerptPage.current = full
                      ? undefined
                      : { page, top: viewport.current?.scrollTop ?? 0 }
                    setPage(previous?.page)
                    setFull(!full)
                    anchor.current = null
                    scroll.current = previous?.top
                  }}
                >
                  {full ? t('ciReader.excerpt') : t('ciReader.full')}
                </button>
              </div>
              {tail && !full && !inGroup && last === data.lines && <p>{t('ciReader.tail')}</p>}
              {!ended && !data.errors.length && <p>{t('ciReader.noErrorYet')}</p>}
              {page && (center < actualStart || center > last) && (
                <button
                  onClick={() => {
                    if (center < first) setLookback(center)
                    else setPage(undefined)
                  }}
                >
                  {t('ciReader.center', { line: center })}
                </button>
              )}
              {actualStart > earliest && (
                <button
                  className="ci-expand"
                  onClick={() => {
                    if (actualStart <= first) setLookback(Math.max(earliest, actualStart - 10))
                    else if (actualStart > range.start)
                      browse({ direction: 'earlier', line: actualStart - 1 })
                    else {
                      const line = Math.max(1, actualStart - 10)
                      if (line < first) setLookback(line)
                      else update({ before: excerpt.before + 10 }, extendAt(actualStart, 'earlier'))
                    }
                  }}
                >
                  {t('ciReader.earlier', { lines: actualStart - earliest })}
                </button>
              )}
              <div
                className="ci-lines"
                ref={viewport}
                tabIndex={0}
                role="region"
                aria-label={t('ciReader.output')}
              >
                {rows.map((row) => (
                  <div
                    key={row.number}
                    data-line={row.number}
                    data-focus={row.number === center}
                    data-error={data.errors.some((item) => item.start === row.number)}
                  >
                    <span>{row.number}</span>
                    <code>
                      <Highlight text={row.text} query={query} />
                      {row.truncated && <small> {t('ciReader.shortLine')}</small>}
                    </code>
                  </div>
                ))}
              </div>
              {hasRoom && (
                <button
                  className="ci-expand"
                  onClick={() => {
                    if (last + 1 < first) setLookback(last + 1)
                    else if (last < range.end) browse({ direction: 'later', line: last + 1 })
                    else update({ after: excerpt.after + 10 }, extendAt(last, 'later'))
                  }}
                >
                  {t('ciReader.later', { lines: latest - last })}
                </button>
              )}
            </>
          )}
          <small>{ended ? t('ciReader.end') : t('ciReader.incomplete')}</small>
        </Activity>
      )}
    </section>
  )
}
