import { useLayoutEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { WorkItem } from '@kiroku/github-sync/work'
import type { Account } from '../../../shared/accounts'
import type { Discussion, ReviewData, ReviewFile } from '../../../shared/review'
import { Conversation } from './Discussion'
import { Diff, type FocusLine, type Layout } from './Diff'
import { Confirmation, SubmitPanel, type Verdict } from './Submission'
import { range, short, useReview, type Status } from './useReview'
import './review.css'

interface Props {
  item: WorkItem
  account: Account
  onFocusChange: (full: boolean) => void
}

function Message({ status }: { status: Status }) {
  const { t } = useTranslation()
  return (
    {
      stale: t('prReview.stale'),
      denied: t('prReview.denied'),
      unavailable: t('prReview.unavailable'),
      storage: t('prReview.storage'),
      invalid: t('prReview.invalid'),
      uncertain: t('prReview.uncertain'),
      partial: t('prReview.partial'),
      sent: t('prReview.sent'),
      pendingSaved: t('prReview.pendingSaved'),
      saveFailed: t('prReview.saveFailed'),
    } satisfies Record<Status, string>
  )[status]
}

function label(thread: Discussion) {
  return (
    thread.path +
    ' ' +
    range(thread.startLine ?? thread.originalStartLine, thread.line ?? thread.originalLine)
  )
}

function Tree({
  data,
  files,
  file,
  select,
  inspect,
  interval,
}: {
  data: ReviewData
  files: ReviewFile[]
  file?: ReviewFile
  select: (file: ReviewFile) => void
  inspect: (thread: Discussion) => void
  interval: boolean
}) {
  const { t } = useTranslation()
  const folders = new Map<string, ReviewFile[]>()
  for (const item of files) {
    const folder = item.path.slice(0, item.path.lastIndexOf('/') + 1)
    const entries = folders.get(folder) ?? []
    entries.push(item)
    folders.set(folder, entries)
  }
  const versions = new Map(data.files.map((entry) => [entry.path, entry.version]))
  const viewed = new Map(data.local.viewed.map((mark) => [mark.path, mark.version]))
  const total = data.files.filter((file) => viewed.get(file.path) === file.version).length
  return (
    <nav className="rv-tree" aria-label={t('prReview.tree')}>
      <strong>{t('prReview.files', { count: files.length })}</strong>
      <small>{t('prReview.viewedCount', { total: data.changedFiles, viewed: total })}</small>
      <progress
        value={total}
        max={Math.max(1, data.changedFiles)}
        aria-label={t('prReview.progress')}
      />
      {Array.from(folders, ([folder, entries]) => (
        <details key={folder} open>
          <summary>{folder || '/'}</summary>
          {entries.map((entry) => {
            const mark = viewed.get(entry.path)
            const current = versions.get(entry.path)
            return (
              <button
                key={entry.path}
                aria-current={entry.path === file?.path}
                title={entry.path}
                onClick={() => select(entry)}
              >
                <span>{entry.path.slice(folder.length)}</span>
                {mark && current && <small>{mark === current ? '✓' : t('prReview.changed')}</small>}
                {!interval && data.local.lines.some((d) => d.path === entry.path) && (
                  <span aria-label={t('prReview.local')} className="icon i-lucide-pencil" />
                )}
              </button>
            )
          })}
        </details>
      ))}
      <strong>{t('prReview.threads', { count: data.threads.length })}</strong>
      {data.threads.map((thread) => (
        <button key={thread.id} onClick={() => inspect(thread)}>
          <span className="rv-thread-label">
            <small>
              @{thread.comments[0].author} ·{' '}
              {thread.isOutdated
                ? t('prReview.outdated')
                : thread.isResolved
                  ? t('prReview.resolved')
                  : t('prReview.unresolved')}
            </small>
            <span>{label(thread)}</span>
          </span>
        </button>
      ))}
    </nav>
  )
}

export function ReviewPanel(props: Props) {
  if (!props.item.pull) return null
  return <Review key={props.account.version + '/' + props.item.id} {...props} />
}

function Review({ item, account, onFocusChange }: Props) {
  const { t } = useTranslation()
  const controller = useReview(item, account)
  const { data, edit, prepare, status, busy, preview } = controller
  const [full, setFull] = useState(false)
  const [excerpt, setExcerpt] = useState(false)
  const [layout, setLayout] = useState<Layout>('auto')
  const [useInterval, setUseInterval] = useState(true)
  const [path, setPath] = useState('')
  const [focus, setFocus] = useState<FocusLine>()
  const [sidebar, setSidebar] = useState<'review' | 'discussion' | 'comment'>()
  const [discussion, setDiscussion] = useState<string>()
  const [moving, setMoving] = useState<string>()
  const [chosen, setChosen] = useState<string[]>([])
  const [decision, setDecision] = useState<{ snapshot: string; verdict: Verdict }>()
  const [tree, setTree] = useState(true)
  const root = useRef<HTMLDivElement>(null)
  const scrollTop = useRef<number | undefined>(undefined)
  const returnFocus = useRef<HTMLElement | undefined>(undefined)
  const onFocus = useRef(onFocusChange)
  useLayoutEffect(() => {
    onFocus.current = onFocusChange
  }, [onFocusChange])
  const pr = item.repo + ' #' + item.number
  const thread = data?.threads.find((row) => row.id === discussion)
  const relocating = data?.local.lines.find((line) => line.id === moving)
  const interval = useInterval && data?.interval?.kind === 'changes' ? data.interval : undefined
  const files = interval?.files ?? data?.files ?? []
  const file = files.find((entry) => entry.path === path) ?? files[0]
  const showSide = !!preview || !!sidebar
  const editable = !!data?.storage && !data.uncertain

  useLayoutEffect(() => {
    const reader = root.current?.closest('.work-reader')
    if (full) {
      if (reader) reader.scrollTop = 0
      root.current?.querySelector('button')?.focus({ preventScroll: true })
    } else if (scrollTop.current !== undefined) {
      if (reader) reader.scrollTop = scrollTop.current
      returnFocus.current?.focus({ preventScroll: true })
      scrollTop.current = undefined
    }
    return () => {
      if (full) onFocus.current(false)
    }
  }, [full])

  function enter() {
    if (!full) {
      const reader = root.current?.closest('.work-reader')
      scrollTop.current = reader?.scrollTop ?? 0
      returnFocus.current =
        document.activeElement instanceof HTMLElement ? document.activeElement : undefined
      onFocusChange(true)
      setFull(true)
    }
    if (!data && !busy) void controller.refresh()
  }
  function inspect(row: Discussion) {
    setUseInterval(false)
    setPath(row.path)
    setMoving(undefined)
    setDiscussion(row.id)
    setFocus({ path: row.path, line: row.isOutdated ? null : row.line, side: row.diffSide })
    setSidebar('discussion')
    enter()
  }
  function chooseInterval(value: string) {
    setPath('')
    setFocus(undefined)
    setMoving(undefined)
    setUseInterval(!!value)
    if (value) void controller.compare(value)
  }
  const notices = (
    <>
      {busy && (
        <div role="status" className="rv-note">
          {t('prReview.loading')}
        </div>
      )}
      {status && (
        <div role="status" className="rv-note">
          <Message status={status} />
          {status === 'saveFailed' && (
            <button onClick={() => edit({})}>{t('prReview.retrySave')}</button>
          )}
        </div>
      )}
      {data && controller.previousPending !== undefined && (
        <div className="rv-note">
          {controller.previousPending === null
            ? t('prReview.appeared')
            : data.pending
              ? t('prReview.pendingChanged')
              : t('prReview.pendingGone')}
          {controller.previousPending && (
            <details>
              <summary>{t('prReview.previous')}</summary>
              <div className="rv-text">{controller.previousPending.body}</div>
              {controller.previousPending.comments.map((item) => (
                <div className="rv-message" key={item.id}>
                  <strong>
                    {item.path} {range(item.startLine, item.line)}
                  </strong>
                  <div>{item.body}</div>
                </div>
              ))}
            </details>
          )}
        </div>
      )}
      {data && !data.storage && <div className="rv-note">{t('prReview.storage')}</div>}
      {data?.partial && <div className="rv-note">{t('prReview.incomplete')}</div>}
      {data && !data.write && <div className="rv-note">{t('prReview.readOnly')}</div>}
      {data?.uncertain && (
        <div className="rv-note">
          {t('prReview.check')}
          <button disabled={busy || data.partial} onClick={controller.checked}>
            {t('prReview.checked')}
          </button>
        </div>
      )}
    </>
  )
  const confirm = preview && data && (
    <Confirmation data={data} controller={controller} login={account.login} pr={pr} />
  )
  const editor = data ? { data, edit, prepare } : undefined
  if (!full)
    return (
      <div className="rv rv-launch" ref={root}>
        <div className="rv-row">
          <button disabled={busy || !!preview} onClick={enter}>
            <span className="icon i-lucide-git-compare" aria-hidden />
            {t('prReview.open')}
          </button>
          <button
            disabled={busy || !!preview}
            aria-expanded={excerpt}
            onClick={() => {
              if (!data && !excerpt) void controller.refresh()
              setExcerpt(!excerpt)
            }}
          >
            {t('prReview.showThreads')}
          </button>
        </div>
        {notices}
        {excerpt && data && editor && (
          <div className="rv-excerpts">
            <small>
              {pr} · {short(data.head)}
            </small>
            {!data.threads.length && <div>{t('prReview.noThreads')}</div>}
            <fieldset disabled={busy || !!preview}>
              {data.threads.map((row) => (
                <details key={row.id} open={row.id === discussion}>
                  <summary>
                    {label(row)} · @{row.comments[0].author}
                  </summary>
                  <Conversation {...editor} thread={row} showDiff={() => inspect(row)} />
                </details>
              ))}
            </fieldset>
            {confirm}
          </div>
        )}
      </div>
    )

  return (
    <div className="rv rv-full" ref={root}>
      <div className="rv-row rv-bar">
        <button
          onClick={() => {
            controller.cancel()
            setMoving(undefined)
            setFull(false)
          }}
        >
          <span className="icon i-lucide-arrow-left" aria-hidden />
          {t('prReview.back')}
        </button>
        <strong>{pr}</strong>
        {data && (
          <small>
            {data.baseName} · {short(data.base)} → {short(data.head)}
          </small>
        )}
        <span className="rv-spacer" />
        <button
          onClick={controller.openBrowser}
          title={t('prReview.browser')}
          aria-label={t('prReview.browser')}
        >
          <span className="icon i-lucide-external-link" aria-hidden />
        </button>
        {data?.storage && (
          <small>
            {controller.saving
              ? t('prReview.saving')
              : status === 'saveFailed'
                ? t('prReview.unsaved')
                : t('prReview.protected')}
          </small>
        )}
        <button
          disabled={busy || !!preview}
          onClick={controller.refresh}
          aria-label={t('prReview.refresh')}
          title={t('prReview.refresh')}
        >
          <span className="icon i-lucide-refresh-cw" aria-hidden />
        </button>
      </div>
      {notices}
      {data && editor && (
        <>
          <fieldset className="rv-row rv-toolbar" disabled={busy || !!preview}>
            <button
              aria-label={t('prReview.tree')}
              title={t('prReview.tree')}
              aria-pressed={tree}
              onClick={() => setTree(!tree)}
            >
              <span className="icon i-lucide-panel-left" aria-hidden />
            </button>
            <select
              aria-label={t('prReview.compare')}
              value={interval?.from ?? ''}
              onChange={(event) => chooseInterval(event.target.value)}
            >
              <option value="">{t('prReview.full')}</option>
              {data.last && data.last !== data.head && (
                <option value={data.last}>{t('prReview.since', { sha: short(data.last) })}</option>
              )}
              {data.commits
                .filter((commit) => commit.oid !== data.head && commit.oid !== data.last)
                .map((commit) => (
                  <option key={commit.oid} value={commit.oid}>
                    {short(commit.oid)} · {commit.messageHeadline}
                  </option>
                ))}
            </select>
            <select
              aria-label={t('prReview.layout')}
              value={layout}
              onChange={(event) => setLayout(event.target.value as Layout)}
            >
              <option value="auto">{t('prReview.responsive')}</option>
              <option value="unified">{t('prReview.unified')}</option>
              <option value="split">{t('prReview.split')}</option>
            </select>
            <span className="rv-spacer" />
            <button
              aria-pressed={sidebar === 'comment'}
              onClick={() => setSidebar(sidebar === 'comment' ? undefined : 'comment')}
            >
              {t('prReview.comment')}
            </button>
            <button
              className="rv-primary"
              aria-expanded={sidebar === 'review'}
              onClick={() => setSidebar(sidebar === 'review' ? undefined : 'review')}
            >
              {t('prReview.submitPanel')}
              {!!data.local.lines.length && <span aria-hidden>{data.local.lines.length}</span>}
            </button>
          </fieldset>
          {useInterval && data.interval?.kind === 'fallback' && (
            <div className="rv-note">
              {
                {
                  history: t('prReview.history'),
                  incomplete: t('prReview.clipped'),
                  unchanged: t('prReview.unchanged'),
                  unavailable: t('prReview.noCompare'),
                }[data.interval.reason]
              }
            </div>
          )}
          {relocating && (
            <div className="rv-note">
              {t('prReview.relocate', { file: relocating.path, line: relocating.line })}
              <button onClick={() => setMoving(undefined)}>{t('prReview.cancel')}</button>
            </div>
          )}
          <div className="rv-body" data-side={showSide} data-tree={tree}>
            {tree && (
              <fieldset disabled={busy || !!preview} className="rv-files">
                <Tree
                  data={data}
                  file={file}
                  files={files}
                  interval={!!interval}
                  select={(entry) => {
                    setPath(entry.path)
                    setFocus(undefined)
                    if (sidebar === 'discussion') setSidebar(undefined)
                  }}
                  inspect={inspect}
                />
              </fieldset>
            )}
            <fieldset className="rv-main" disabled={busy || !!preview}>
              {!file ? (
                <div className="rv-note">{t('prReview.empty')}</div>
              ) : (
                <>
                  <div className="rv-row rv-file">
                    <strong>
                      {file.previous && file.previous + ' → '}
                      {file.path}
                    </strong>
                    <span className="rv-added">+{file.additions}</span>
                    <span className="rv-deleted">−{file.deletions}</span>
                    <span className="rv-spacer" />
                    {!interval && (
                      <label>
                        <input
                          type="checkbox"
                          disabled={!editable || !file.hunks.length}
                          checked={data.local.viewed.some(
                            (mark) => mark.path === file.path && mark.version === file.version,
                          )}
                          onChange={(event) => {
                            const viewed = data.local.viewed.filter(
                              (mark) =>
                                mark.path !== file.path &&
                                data.files.some((entry) => entry.path === mark.path),
                            )
                            if (event.target.checked)
                              viewed.push({ path: file.path, version: file.version })
                            edit({ viewed })
                          }}
                        />
                        {t('prReview.viewed')}
                      </label>
                    )}
                  </div>
                  <Diff
                    key={data.snapshot + '/' + interval?.from + '/' + file.path}
                    {...editor}
                    file={file}
                    layout={layout}
                    interval={!!interval}
                    focus={focus}
                    inspect={inspect}
                    move={relocating}
                    moved={() => {
                      setMoving(undefined)
                      setChosen(chosen.filter((id) => id !== moving))
                    }}
                    locked={!editable || !data.open}
                    fullFile={() => setUseInterval(false)}
                  />
                </>
              )}
            </fieldset>
            {showSide && (
              <aside className="rv-aside">
                {confirm || (
                  <fieldset disabled={busy}>
                    <div className="rv-row">
                      <strong>
                        {sidebar === 'review'
                          ? t('prReview.panel')
                          : sidebar === 'comment'
                            ? t('prReview.comment')
                            : t('prReview.discussion')}
                      </strong>
                      <span className="rv-spacer" />
                      <button
                        aria-label={t('prReview.close')}
                        title={t('prReview.close')}
                        onClick={() => setSidebar(undefined)}
                      >
                        <span className="icon i-lucide-x" aria-hidden />
                      </button>
                    </div>
                    <small>
                      @{account.login} · {pr} · {short(data.head)}
                    </small>
                    {sidebar === 'review' ? (
                      <SubmitPanel
                        {...editor}
                        move={(draft) => {
                          setUseInterval(false)
                          setMoving(draft.id)
                          setPath(draft.path)
                          setFocus(undefined)
                        }}
                        selected={chosen}
                        setSelected={setChosen}
                        verdict={
                          decision?.snapshot === data.snapshot ? decision.verdict : 'COMMENT'
                        }
                        setVerdict={(verdict) => setDecision({ snapshot: data.snapshot, verdict })}
                        inspect={(draft) => {
                          setUseInterval(false)
                          setPath(draft.path)
                          setFocus({ ...draft, draft })
                        }}
                      />
                    ) : sidebar === 'comment' ? (
                      <Conversation {...editor} />
                    ) : thread ? (
                      <Conversation
                        {...editor}
                        thread={thread}
                        showDiff={thread.isOutdated ? () => inspect(thread) : undefined}
                      />
                    ) : (
                      <div>{t('prReview.missing')}</div>
                    )}
                  </fieldset>
                )}
              </aside>
            )}
          </div>
        </>
      )}
    </div>
  )
}
