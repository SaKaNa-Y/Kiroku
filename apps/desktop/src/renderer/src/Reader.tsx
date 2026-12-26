import type { DeliveryLink } from './Progress'
import { PinButton } from './Progress'
import { HistoryMenu } from './HistoryMenu'
import { VisitContext } from './VisitState'
import { emptyPath, enter, startVisit, revisit, type Visit, type HistoryPath } from './visits'
import type { BlockLocation, PassageLocation } from './search'
import { Find } from './Find'
import { rememberPage } from './workPage'
import { createPortal } from 'react-dom'
import { PreviewCard } from '@base-ui/react/preview-card'
import { Divider, ReadingContext, useLayout, useWindowWidth } from './ReaderLayout'
import { fitPanes } from './panes'
import type { CSSProperties } from 'react'
import type { ReactNode } from 'react'
import type { ReaderApi, RecordSummary, DuplicateRecord, CollectionView } from '../../shared/bridge'
import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Button } from '@base-ui/react/button'
import { ListControls } from './ListControls'
import { defaults, listRows, type ListState } from './recordList'
import { Fragment } from 'react'
import { Excerpts, useProjectSearch } from './ProjectSearch'
import './reader.css'

const histories = new Map<string, HistoryPath>()
interface FolderSession {
  state: ListState
  choice?: RecordSummary
  visit?: Visit
  positions: Map<boolean, { id?: string; top: number }>
}
const sessions = new Map<string, FolderSession>()

const RecordView = lazy(() => import('./RecordView'))
const assessments = {
  confirmed: 'i-lucide-circle-check',
  proposed: 'i-lucide-lightbulb',
  suspected: 'i-lucide-circle-help',
  disproved: 'i-lucide-circle-x',
  unknown: 'i-lucide-circle-dashed',
}
const folders = ['records', 'findings', 'improvements', 'explorations', 'archive'] as const
type Folder = (typeof folders)[number]
const icons = {
  records: 'i-lucide-files',
  findings: 'i-lucide-circle-dot',
  improvements: 'i-lucide-trending-up',
  explorations: 'i-lucide-compass',
  archive: 'i-lucide-archive',
}

function belongs(record: RecordSummary, folder: Folder) {
  if (record.lifecycle === 'archived') return folder === 'archive'
  return folder === 'records' || folder === record.type + 's'
}

function Status({ record }: { record: RecordSummary }) {
  const { t } = useTranslation()
  return (
    <span className="status">
      <span data-number={record.number}>
        {record.number} · {t(`kind.${record.type}`)}
      </span>
      <span className={record.assessment}>
        <span aria-hidden="true" className={'icon ' + assessments[record.assessment]} />
        {t(`assessment.${record.assessment}`)}
      </span>
    </span>
  )
}

function Detail({
  viewId,
  record,
  fragment,
  citation,
  initialPassage,
  follow,
  onDuplicate,
}: {
  viewId: string
  record: RecordSummary
  fragment?: string
  citation?: number
  initialPassage?: BlockLocation
  follow: (id: string, fragment?: string) => void
  onDuplicate: (item: DuplicateRecord) => void
}) {
  const { t } = useTranslation()
  const [snapshot, setResult] = useState<{
    viewId: string
    record: RecordSummary
    reply: Awaited<ReturnType<ReaderApi['getRecord']>>
  }>()
  const { recordRef } = record
  useEffect(() => {
    let current = true
    void window.kiroku.getRecord({ viewId, recordRef }).then((reply) => {
      if (current) setResult({ viewId, record, reply })
    })
    return () => {
      current = false
    }
  }, [viewId, recordRef, record])
  const loading = (
    <article>
      <p role="status">{t('loadingRecords')}</p>
    </article>
  )
  return (
    <>
      {!snapshot ? (
        loading
      ) : snapshot.reply.status === 'error' ? (
        <p role="alert">
          {snapshot.reply.error.code === 'STALE_VIEW' ? t('changedRecord') : t('cannotRead')}
        </p>
      ) : (
        <Suspense fallback={loading}>
          <RecordView
            viewId={snapshot.viewId}
            detail={snapshot.reply.data}
            initialCitation={citation}
            initialPassage={initialPassage}
            record={snapshot.record}
            onDuplicate={onDuplicate}
            fragment={fragment}
            follow={follow}
            status={<Status record={snapshot.record} />}
          />
        </Suspense>
      )}
    </>
  )
}

interface ReaderProps {
  returnTo?: ReactNode
  delivery?: DeliveryLink
  view?: CollectionView
  initialLine?: number
  connection: string | undefined
  restoreRecord: string | undefined
  initialFolder?: Folder
  initialDuplicate?: RecordSummary
  switchProject: (item: DuplicateRecord) => void
  refresh: () => void
  viewId: string
  projectId: string
  projectPath: string
  project: ReactNode
  back: ReactNode
  menu: boolean
  settings: ReactNode
}

export function Reader({
  returnTo,
  delivery,
  view,
  initialLine,
  connection,
  restoreRecord,
  initialFolder,
  initialDuplicate,
  switchProject,
  refresh,
  viewId,
  projectId,
  projectPath,
  project,
  back,
  menu,
  settings,
}: ReaderProps) {
  const { t } = useTranslation()
  const [result, setResult] = useState<Awaited<ReturnType<ReaderApi['listRecords']>>>()
  const { saved, change, beforeMenu, beforeRefresh } = useLayout()
  const width = useWindowWidth()
  const [titles, setTitles] = useState(false)
  const historyKey = JSON.stringify([connection ?? viewId, projectId])
  const [browsing, browse] = useState(false)
  const [focus, setFocus] = useState(false)
  const rowsRef = useRef<HTMLDivElement>(null)
  const [folder, setFolder] = useState<Folder>(
    initialFolder ?? (initialDuplicate?.lifecycle === 'archived' ? 'archive' : 'records'),
  )
  const scope = (key: Folder) => JSON.stringify([connection ?? viewId, projectId, key])
  const [direct, setDirect] = useState(!!returnTo && !!initialDuplicate)
  const sessionKey = scope(folder)
  const [history, setHistory] = useState(() => {
    const stored = histories.get(historyKey) ?? emptyPath()
    if (direct && initialDuplicate) return startVisit(stored, initialDuplicate)
    const previous = sessions.get(sessionKey)?.visit
    return previous &&
      !initialDuplicate &&
      (!restoreRecord || previous.record.uuid === restoreRecord)
      ? revisit(stored, previous)
      : stored
  })
  const [state, setState] = useState(() =>
    direct ? defaults(folder) : (sessions.get(sessionKey)?.state ?? defaults(folder)),
  )
  function changeFolder(key: Folder) {
    setDirect(false)
    setFolder(key)
    setPassage(undefined)
    setCitation(undefined)
    setFragment(undefined)
    const previous = sessions.get(scope(key))
    setState(previous?.state ?? defaults(key))
    if (previous?.visit) {
      setHistory(revisit(history, previous.visit))
      setSource(previous.visit.evidence)
    }
    return previous?.choice
  }
  const [passage, setPassage] = useState<
    undefined | BlockLocation | (PassageLocation & { query: string })
  >(initialLine === undefined ? undefined : { line: initialLine })
  const [fragment, setFragment] = useState(delivery?.fragment)
  const [citation, setCitation] = useState(delivery?.fragment ? undefined : delivery?.start)
  const [choice, setSelected] = useState<RecordSummary | undefined>(
    initialDuplicate ?? sessions.get(sessionKey)?.choice,
  )
  const [source, setSource] = useState(
    () => !initialDuplicate && !!sessions.get(sessionKey)?.visit?.evidence,
  )
  const path = choice ? enter(history, choice) : history
  if (path !== history) setHistory(path)
  const visit = choice ? path.path[path.cursor] : undefined
  useLayoutEffect(() => {
    histories.set(historyKey, path)
    if (visit) visit.evidence = source
  }, [path, historyKey, visit, source])
  function go(destination: Visit) {
    setHistory(revisit(history, destination))
    setSource(destination.evidence)
    setPassage(undefined)
    setCitation(undefined)
    setFragment(undefined)
    setSelected(destination.record)
    browse(false)
  }
  useEffect(() => {
    if (initialDuplicate && result?.status === 'ok')
      document.querySelector('.rows [aria-current=true]')?.scrollIntoView({ block: 'nearest' })
  }, [initialDuplicate, result])
  const [listedView, setListedView] = useState(viewId)
  const restore = useRef(initialDuplicate ? undefined : restoreRecord)
  const focusOnOpen = useRef(false)
  const [peek, setPeek] = useState(false)
  const timer = useRef<number>(undefined)
  const panel = useRef<HTMLElement>(null)
  const toggle = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    let current = true
    void window.kiroku.listRecords({ viewId, projectId, work: true }).then((reply) => {
      if (current) {
        if (reply.status === 'ok' && restore.current) {
          const uuid = restore.current
          restore.current = undefined
          const item = reply.data.find((row) => row.uuid === uuid)
          if (item) {
            setSelected(item)
            if (item.lifecycle === 'archived' && !initialFolder) {
              setFolder('archive')
              setState(
                sessions.get(JSON.stringify([connection ?? viewId, projectId, 'archive']))?.state ??
                  defaults('archive'),
              )
            }
          }
        }
        setResult(reply)
        setListedView(viewId)
      }
    })
    return () => {
      current = false
    }
  }, [viewId, projectId, connection, initialFolder])
  // A refreshed view does not end the pending sidebar hover.
  useEffect(() => () => window.clearTimeout(timer.current), [projectId])
  function reveal(open: boolean, delay = 0) {
    window.clearTimeout(timer.current)
    if (delay) timer.current = window.setTimeout(() => setPeek(open), delay)
    else setPeek(open)
  }
  useEffect(() => {
    if (menu || (!peek && !focus && !browsing)) return
    if (focusOnOpen.current) {
      panel.current?.querySelector('button')?.focus()
      focusOnOpen.current = false
    }
    function escape(event: KeyboardEvent) {
      if (
        event.key !== 'Escape' ||
        event.defaultPrevented ||
        document.querySelector('[role="dialog"]')
      )
        return
      if (peek) {
        // Hover leaves focus inside the article. Dismiss the overlay before
        // a nested control can consume Escape and close the reading detail.
        event.preventDefault()
        event.stopPropagation()
        if (panel.current?.contains(document.activeElement)) toggle.current?.focus()
        reveal(false)
      } else if (browsing) {
        browse(false)
        requestAnimationFrame(() =>
          beforeMenu?.querySelector<HTMLButtonElement>('.back-results')?.focus(),
        )
      } else {
        setFocus(false)
        document.querySelector<HTMLButtonElement>('.focus-toggle')?.focus()
      }
    }
    window.addEventListener('keydown', escape, peek)
    return () => window.removeEventListener('keydown', escape, peek)
  }, [peek, menu, focus, browsing, beforeMenu])
  const follow = useCallback(
    (id: string, heading?: string) => {
      if (result?.status !== 'ok') return
      const target = result.data.find((item) => item.recordRef === id)
      if (!target) return
      setSource(false)
      setPassage(undefined)
      setCitation(undefined)
      setFragment(heading)
      setSelected(target)
    },
    [result],
  )
  const items = result?.status === 'ok' ? result.data : []
  const selected =
    choice &&
    items.find(
      (item) => item.recordRef === choice.recordRef || (choice.uuid && item.uuid === choice.uuid),
    )
  useEffect(() => {
    if (result?.status === 'ok' && listedView === viewId)
      rememberPage(
        connection,
        projectId,
        browsing ? undefined : selected?.uuid,
        undefined,
        direct ? undefined : folder,
      )
  }, [connection, projectId, browsing, selected?.uuid, result, listedView, viewId, folder, direct])
  const ambiguous =
    choice && (!choice.uuid || items.some((item) => item.duplicateUuid === choice.uuid))
  if (selected && choice !== selected) {
    setSelected(selected)
  }
  const { rows, excerpts, loading, incomplete } = useProjectSearch(items, listedView, state)
  useLayoutEffect(() => {
    if (direct) return
    const current = sessions.get(sessionKey)
    sessions.set(sessionKey, { state, choice, visit, positions: current?.positions ?? new Map() })
  }, [sessionKey, state, choice, visit, direct])
  const labels = {
    records: t('records'),
    findings: t('findings'),
    improvements: t('improvements'),
    explorations: t('explorations'),
    archive: t('archive'),
  }
  const focusing = focus && !!selected
  const compact = source && width >= 680 && !titles
  const [heldPane, holdPane] = useState<{ width: number; results?: number; sidebar?: number }>()
  if (heldPane && (heldPane.width !== width || compact || saved.collapsed)) holdPane(undefined)
  const { wide, narrow, sidebar, results, maxSidebar, maxResults } = fitPanes(
    width,
    saved,
    compact,
    heldPane?.width === width ? heldPane : undefined,
  )
  const collapsed = !sidebar || focusing
  const visible = collapsed && (peek || menu)
  const position = selected ? rows.indexOf(selected) : -1
  const reading = result?.status === 'ok' && !!choice && (!browsing || !narrow)
  const titleLabel = titles ? t('showNumbers') : t('showTitles')
  const resultsButton = useRef<HTMLButtonElement>(null)
  if (!narrow && browsing) browse(false)
  if (!collapsed && peek) setPeek(false)
  useEffect(() => {
    if (!collapsed) window.clearTimeout(timer.current)
  }, [collapsed])
  // The index and the title list have different row heights. Keep each position
  // until the reader selects another record, even when its row is off screen.
  const selectedId = selected?.uuid ?? selected?.recordRef
  const listVisible = !direct && !focusing && !(narrow && reading)
  useLayoutEffect(() => {
    const list = rowsRef.current
    const positions = sessions.get(sessionKey)?.positions
    if (!listVisible || !list || !positions) return
    const saved = positions.get(compact)
    if (saved && saved.id === selectedId) list.scrollTop = saved.top
    else list.querySelector('[aria-current=true]')?.scrollIntoView({ block: 'nearest' })
    const remember = () => {
      if (list?.clientHeight) positions.set(compact, { id: selectedId, top: list.scrollTop })
    }
    remember()
    list.addEventListener('scroll', remember)
    return () => list.removeEventListener('scroll', remember)
  }, [compact, selectedId, listVisible, sessionKey, result, rows.length])
  function selectRow(record: RecordSummary, fromList = true, location?: PassageLocation) {
    setPassage(
      location && {
        line: location.line,
        cellOffset: location.cellOffset,
        term: location.term,
        query: state.query,
      },
    )
    if (location) setSource(false)
    setCitation(undefined)
    setFragment(undefined)
    if (record !== selected) {
      setSource(false)
      setTitles(false)
    }
    if (!choice) setHistory(startVisit(history, record))
    setSelected(record)
    browse(false)
    reveal(false)
    if (narrow && fromList) requestAnimationFrame(() => resultsButton.current?.focus())
  }
  function showResults() {
    browse(true)
    requestAnimationFrame(() => {
      const list = rowsRef.current
      if (!list) return
      const bounds = list.getBoundingClientRect()
      const visible = (row: HTMLButtonElement) => {
        const rect = row.getBoundingClientRect()
        return rect.top >= bounds.top && rect.bottom <= bounds.bottom
      }
      const current = list.querySelector<HTMLButtonElement>('[aria-current=true]')
      const target =
        current && visible(current)
          ? current
          : Array.from(list.querySelectorAll('button')).find(visible)
      target?.focus({ preventScroll: true })
    })
  }
  const firstResult = selected && position < 0 && rows.length > 0 && (
    <Button onClick={() => selectRow(rows[0], false)}>{t('listUI.first')}</Button>
  )
  const listHeader = (
    <>
      <h2>{labels[folder]}</h2>
      {result?.status === 'ok' && (
        <span>
          {' '}
          {state.query.trim()
            ? t('resultPosition', { position: rows.length, total: listRows(items, state).length })
            : rows.length}
        </span>
      )}
      {source && !narrow && (
        <Button
          className="title-toggle"
          aria-label={titleLabel}
          title={titleLabel}
          aria-expanded={titles}
          onClick={() => setTitles(!titles)}
        >
          <span
            aria-hidden="true"
            className={titles ? 'icon i-lucide-chevrons-left' : 'icon i-lucide-list'}
          />
        </Button>
      )}
    </>
  )
  const mode = {
    focus: focusing,
    toggleFocus() {
      setFocus(!focusing)
      reveal(false)
    },
    showEvidence: source,
    setShowEvidence: useCallback((open: boolean) => {
      setSource(open)
      if (!open) setTitles(false)
    }, []),
    sidebarOpen: visible,
  }
  return (
    <section
      className="reader"
      data-collapsed={collapsed}
      data-peek={visible}
      data-reading={reading}
      data-focus={focusing}
      style={
        {
          '--sidebar': (sidebar || saved.sidebar) + 'px',
          '--list': results + 'px',
        } as CSSProperties
      }
    >
      {beforeMenu &&
        createPortal(
          <>
            <Button
              ref={toggle}
              aria-label={t('toggleNavigation')}
              title={t('toggleNavigation')}
              onClick={() => {
                if (wide && !focusing) {
                  change({ collapsed: !collapsed })
                  reveal(false)
                } else {
                  focusOnOpen.current = !peek
                  reveal(!peek)
                }
              }}
            >
              <span className="icon i-lucide-panel-left" aria-hidden="true" />
            </Button>

            {direct && returnTo}
            {!direct && narrow && reading && selected && !focusing && (
              <Button ref={resultsButton} className="back-results" onClick={showResults}>
                <span className="icon i-lucide-chevron-left" aria-hidden="true" />
                {t('resultsNav')}
              </Button>
            )}
            {history.visits.length > 0 && (
              <HistoryMenu current={visit} records={items} history={history} go={go} />
            )}
            {view && reading && selected && (
              <PinButton view={view} record={selected} projectId={projectId} />
            )}
            <span className="toolbar-path" title={projectPath}>
              {projectPath}
            </span>
          </>,
          beforeMenu,
        )}
      {beforeRefresh &&
        !direct &&
        narrow &&
        reading &&
        position >= 0 &&
        !focusing &&
        createPortal(
          <>
            <span aria-live="polite">
              {t('resultPosition', { position: position + 1, total: rows.length })}
            </span>
            <Button
              disabled={position === 0}
              aria-label={t('previousResult')}
              onClick={() => selectRow(rows[position - 1], false)}
            >
              <span className="icon i-lucide-arrow-up" aria-hidden="true" />
            </Button>
            <Button
              disabled={position === rows.length - 1}
              aria-label={t('nextResult')}
              onClick={() => selectRow(rows[position + 1], false)}
            >
              <span className="icon i-lucide-arrow-down" aria-hidden="true" />
            </Button>
          </>,
          beforeRefresh,
        )}
      <div
        className="edge"
        onMouseEnter={() => reveal(true, 250)}
        onMouseLeave={() => reveal(false, 300)}
      />
      <nav
        ref={panel}
        aria-label={t('records')}
        onMouseEnter={() => window.clearTimeout(timer.current)}
        onMouseLeave={() => {
          if (!panel.current?.querySelector(':focus-visible')) reveal(false, 300)
        }}
        onBlur={(event) => {
          if (
            !event.currentTarget.contains(event.relatedTarget) &&
            !event.currentTarget.matches(':hover')
          )
            reveal(false, 300)
        }}
      >
        {project}
        {result?.status === 'ok' &&
          folders.map((key) => (
            <Button
              key={key}
              aria-current={folder === key}
              onClick={() => {
                if (peek) toggle.current?.focus()
                setSource(false)
                setTitles(false)
                setFocus(false)
                browse(false)
                setSelected(changeFolder(key))
                reveal(false)
              }}
            >
              <span aria-hidden="true" className={'icon ' + icons[key]} />
              {labels[key]}
              <span>{items.filter((record) => belongs(record, key)).length}</span>
            </Button>
          ))}
        <footer>
          {back}
          {settings}
        </footer>
      </nav>
      {!collapsed && (
        <Divider
          pane="sidebar"
          onAdjust={() => {
            if (!compact) holdPane({ width, results })
          }}
          value={sidebar}
          limit={maxSidebar}
        />
      )}
      {!direct && (
        <div className="results" data-index={compact}>
          {result?.status === 'ok' && !compact ? (
            <ListControls
              header={listHeader}
              key={`controls-${folder}`}
              state={state}
              update={(patch) => setState({ ...state, ...patch })}
            />
          ) : (
            <header>{listHeader}</header>
          )}
          {incomplete && <p role="status">{t('projectQuery.incomplete')}</p>}
          {!result || loading ? (
            <p role="status">{t('loadingRecords')}</p>
          ) : result.status === 'error' ? (
            <p role="alert">{t('cannotRead')}</p>
          ) : !rows.length ? (
            <p role="status">{t('noRecords')}</p>
          ) : (
            <div
              className="rows"
              ref={rowsRef}
              key={folder}
              onKeyDown={(event) => {
                if (!['ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key)) return
                const buttons = Array.from(
                  event.currentTarget.querySelectorAll<HTMLButtonElement>('button[aria-current]'),
                )
                const i = buttons.findIndex((b) => b === event.target)
                if (i < 0) return
                event.preventDefault()
                buttons[
                  event.key === 'Home'
                    ? 0
                    : event.key === 'End'
                      ? buttons.length - 1
                      : i + (event.key === 'ArrowDown' ? 1 : -1)
                ]?.focus()
              }}
            >
              {compact ? (
                <PreviewCard.Root<RecordSummary>>
                  {({ payload }) => (
                    <>
                      {rows.map((record) => (
                        <PreviewCard.Trigger
                          key={record.recordRef}
                          payload={record}
                          render={<button type="button" />}
                          delay={260}
                          closeDelay={100}
                          aria-current={selected === record}
                          aria-label={[
                            record.number,
                            t(`kind.${record.type}`),
                            record.title || t('untitled'),
                            t(`assessment.${record.assessment}`),
                            record.reviewHold && t('reviewHold'),
                            record.decisionPending && t('decisionPending'),
                          ]
                            .filter(Boolean)
                            .join(', ')}
                          onClick={() => selectRow(record)}
                        >
                          {record.number}
                        </PreviewCard.Trigger>
                      ))}
                      <PreviewCard.Portal>
                        <PreviewCard.Positioner side="right" sideOffset={12} className="peek-pos">
                          <PreviewCard.Popup className="record-peek">
                            {payload && <Row record={payload} />}
                          </PreviewCard.Popup>
                        </PreviewCard.Positioner>
                      </PreviewCard.Portal>
                    </>
                  )}
                </PreviewCard.Root>
              ) : (
                rows.map((record) => (
                  <Fragment key={record.recordRef}>
                    <Button
                      key={record.recordRef}
                      aria-current={selected === record}
                      onClick={() => selectRow(record)}
                    >
                      <Row record={record} />
                    </Button>
                    {excerpts.get(record.recordRef)?.length ? (
                      <Excerpts
                        key={state.query}
                        blocks={excerpts.get(record.recordRef)!}
                        open={(location) => selectRow(record, true, location)}
                      />
                    ) : null}
                  </Fragment>
                ))
              )}
            </div>
          )}
        </div>
      )}
      {!direct && !focusing && !narrow && !compact && (
        <Divider
          pane="results"
          onAdjust={() => {
            if (sidebar) holdPane({ width, sidebar })
          }}
          value={results}
          limit={maxResults}
        />
      )}
      <ReadingContext.Provider value={mode}>
        <div className="reading">
          {direct && result?.status === 'error' && <p role="alert">{t('cannotRead')}</p>}
          <Find
            record={selected}
            initialPassage={passage && 'query' in passage ? passage : undefined}
          />
          {!direct && selected && position < 0 && (
            <div className="list-mismatch" role="status">
              {t('listUI.outside')}{' '}
              {narrow && browsing
                ? null
                : narrow && !focusing && beforeRefresh
                  ? createPortal(firstResult, beforeRefresh)
                  : firstResult}
            </div>
          )}
          {selected ? (
            <VisitContext.Provider value={visit} key={history.visits.indexOf(visit!)}>
              <Detail
                citation={citation}
                initialPassage={passage}
                fragment={fragment}
                follow={follow}
                onDuplicate={(item) => {
                  setCitation(undefined)
                  setFragment(undefined)
                  if (item.projectId !== projectId) switchProject(item)
                  else {
                    changeFolder(item.record.lifecycle === 'archived' ? 'archive' : 'records')
                    setSelected(item.record)
                  }
                }}
                key={selected.uuid ?? selected.recordRef}
                viewId={listedView}
                record={selected}
              />
            </VisitContext.Provider>
          ) : choice && result?.status === 'ok' ? (
            <div className="missing-record" role="status">
              <span className="i-lucide-file-question-mark" aria-hidden="true" />
              <p>
                {choice.number} · {choice.title || t('untitled')}
              </p>
              <b>{ambiguous ? t('ambiguousRecord') : t('lostRecord')}</b>
              <p>{ambiguous ? t('ambiguousReason') : t('lostReason')}</p>
              <Button onClick={refresh}>{t('refreshAgain')}</Button>
              <Button
                className="return-list"
                onClick={() => {
                  setSource(false)
                  setFocus(false)
                  const previous = direct ? changeFolder(folder) : undefined
                  setSelected(
                    previous &&
                      items.find(
                        (item) =>
                          item.recordRef === previous.recordRef ||
                          (previous.uuid && previous.uuid === item.uuid),
                      ),
                  )
                }}
              >
                {t('backRecords')}
              </Button>
            </div>
          ) : (
            <div className="placeholder">
              <span className="i-lucide-book-open" aria-hidden="true" />
              {rows.length ? t('selectRecord') : labels[folder]}
            </div>
          )}
        </div>
      </ReadingContext.Provider>
    </section>
  )
}

function Row({ record }: { record: RecordSummary }) {
  const { t } = useTranslation()
  return (
    <>
      <Status record={record} />
      <span
        className="row-title"
        onMouseEnter={({ currentTarget: el }) => {
          el.title = el.scrollHeight > el.clientHeight ? el.textContent : ''
        }}
      >
        {record.title || t('untitled')}
      </span>
      {record.duplicateUuid && (
        <small className="hold">
          <span className="icon i-lucide-triangle-alert" aria-hidden="true" />
          {t('duplicateId')}
        </small>
      )}
      {record.archiveOutcome && (
        <small>
          <span aria-hidden="true" className="icon i-lucide-archive" />
          {t(`outcome.${record.archiveOutcome}`)}
        </small>
      )}
      {record.conflict && (
        <small className="hold">
          <span aria-hidden="true" className="icon i-lucide-triangle-alert" />
          {t('conflict')}
        </small>
      )}
      {record.reviewHold && (
        <small className="hold">
          <span aria-hidden="true" className="icon i-lucide-circle-pause" />
          {t('reviewHold')}
        </small>
      )}
      {record.decisionPending && (
        <small>
          <span aria-hidden="true" className="icon i-lucide-clock" />
          {t('decisionPending')}
        </small>
      )}
    </>
  )
}
