import type { ReactNode } from 'react'
import type { ReaderApi, RecordSummary, DuplicateRecord } from '../../shared/bridge'
import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Button } from '@base-ui/react/button'
import './reader.css'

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
  follow,
  onDuplicate,
}: {
  viewId: string
  record: RecordSummary
  fragment?: string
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
  initialDuplicate?: RecordSummary
  switchProject: (item: DuplicateRecord) => void
  refresh: () => void
  viewId: string
  projectId: string
  project: ReactNode
  back: ReactNode
  menu: boolean
  collapsed: boolean
  setCollapsed: (value: boolean) => void
  settings: ReactNode
}

export function Reader({
  initialDuplicate,
  switchProject,
  refresh,
  viewId,
  projectId,
  project,
  back,
  menu,
  collapsed,
  setCollapsed,
  settings,
}: ReaderProps) {
  const { t } = useTranslation()
  const [result, setResult] = useState<Awaited<ReturnType<ReaderApi['listRecords']>>>()
  const [folder, setFolder] = useState<Folder>('records')
  const [fragment, setFragment] = useState<string>()
  const [choice, setSelected] = useState<RecordSummary | undefined>(initialDuplicate)
  const [listedView, setListedView] = useState(viewId)
  const focusOnOpen = useRef(false)
  const [peek, setPeek] = useState(false)
  const timer = useRef<number>(undefined)
  const panel = useRef<HTMLElement>(null)
  const toggle = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    let current = true
    void window.kiroku.listRecords({ viewId, projectId }).then((reply) => {
      if (current) {
        setResult(reply)
        setListedView(viewId)
      }
    })
    return () => {
      current = false
    }
  }, [viewId, projectId])
  // A refreshed view does not end the pending sidebar hover.
  useEffect(() => () => window.clearTimeout(timer.current), [projectId])
  function reveal(open: boolean, delay = 0) {
    window.clearTimeout(timer.current)
    if (delay) timer.current = window.setTimeout(() => setPeek(open), delay)
    else setPeek(open)
  }
  useEffect(() => {
    if (!peek || menu) return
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
      if (panel.current?.contains(document.activeElement)) toggle.current?.focus()
      reveal(false)
    }
    window.addEventListener('keydown', escape)
    return () => window.removeEventListener('keydown', escape)
  }, [peek, menu])
  const follow = useCallback(
    (id: string, heading?: string) => {
      if (result?.status !== 'ok') return
      const target = result.data.find((item) => item.recordRef === id)
      if (!target) return
      setFolder((old) =>
        belongs(target, old) ? old : target.lifecycle === 'archived' ? 'archive' : 'records',
      )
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
  const ambiguous =
    choice && (!choice.uuid || items.some((item) => item.duplicateUuid === choice.uuid))
  if (selected && choice !== selected) {
    setSelected(selected)
    if (!belongs(selected, folder))
      setFolder(selected.lifecycle === 'archived' ? 'archive' : 'records')
  }
  const rows = items.filter((record) => belongs(record, folder))
  const labels = {
    records: t('records'),
    findings: t('findings'),
    improvements: t('improvements'),
    explorations: t('explorations'),
    archive: t('archive'),
  }
  const visible = peek || menu
  return (
    <section
      className="reader"
      data-collapsed={collapsed}
      data-peek={visible}
      data-reading={!!choice}
    >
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
                setFolder(key)
                setSelected(undefined)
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
      <div className="results">
        <header>
          <Button
            ref={toggle}
            aria-label={t('toggleNavigation')}
            title={t('toggleNavigation')}
            onClick={() => {
              if (window.matchMedia('(min-width: 900px)').matches) {
                setCollapsed(!collapsed)
                reveal(false)
              } else {
                focusOnOpen.current = !peek
                reveal(!peek)
              }
            }}
          >
            <span className="icon i-lucide-panel-left" aria-hidden="true" />
          </Button>
          <h2>{labels[folder]}</h2>
          {choice && (
            <Button className="return-list" onClick={() => setSelected(undefined)}>
              <span className="icon i-lucide-arrow-left" aria-hidden="true" />
              {labels[folder]}
            </Button>
          )}
          {result?.status === 'ok' && <span>{rows.length}</span>}
        </header>
        {!result ? (
          <p role="status">{t('loadingRecords')}</p>
        ) : result.status === 'error' ? (
          <p role="alert">{t('cannotRead')}</p>
        ) : !rows.length ? (
          <p role="status">{t('noRecords')}</p>
        ) : (
          <div className="rows" key={folder}>
            {rows.map((record) => (
              <Button
                key={record.recordRef}
                aria-current={selected === record}
                onClick={() => {
                  setFragment(undefined)
                  setSelected(record)
                  reveal(false)
                }}
              >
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
              </Button>
            ))}
          </div>
        )}
      </div>
      <div className="reading">
        {selected ? (
          <Detail
            fragment={fragment}
            follow={follow}
            onDuplicate={(item) => {
              setFragment(undefined)
              if (item.projectId !== projectId) switchProject(item)
              else {
                setFolder(item.record.lifecycle === 'archived' ? 'archive' : 'records')
                setSelected(item.record)
              }
            }}
            key={selected.uuid ?? selected.recordRef}
            viewId={listedView}
            record={selected}
          />
        ) : choice && result?.status === 'ok' ? (
          <div className="missing-record" role="status">
            <span className="i-lucide-file-question-mark" aria-hidden="true" />
            <p>
              {choice.number} · {choice.title || t('untitled')}
            </p>
            <b>{ambiguous ? t('ambiguousRecord') : t('lostRecord')}</b>
            <p>{ambiguous ? t('ambiguousReason') : t('lostReason')}</p>
            <Button onClick={refresh}>{t('refreshAgain')}</Button>
            <Button className="return-list" onClick={() => setSelected(undefined)}>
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
    </section>
  )
}
