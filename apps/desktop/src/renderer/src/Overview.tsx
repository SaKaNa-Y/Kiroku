import { lazy, Suspense, useState, useMemo, useRef, useEffect } from 'react'
import type { ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import type { EvidenceCitation, EvidencePreview } from '../../shared/bridge'
import { useWork, WorkRow, type BoardProps } from './Home'
import { overviewRows, type Group, type Project, type HomeItem } from './homeItems'
import { lastRecord } from './workPage'
const Body = lazy(() => import('./Body'))
const Preview = lazy(() => import('./Evidence').then((module) => ({ default: module.Preview })))
const folders = ['records', 'findings', 'improvements', 'explorations', 'archive'] as const
export type Folder = (typeof folders)[number]

function IntroductionLink({
  viewId,
  citation,
  close,
}: {
  viewId: string
  citation: EvidenceCitation
  close: () => void
}) {
  const { t } = useTranslation()
  const [preview, setPreview] = useState<EvidencePreview | null>()
  const dialog = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const node = dialog.current!
    node.showModal()
    let live = true
    if (citation.recordRef)
      void window.kiroku
        .openEvidence({
          viewId,
          recordRef: citation.recordRef,
          target: { kind: 'citation', citationId: citation.citationId },
        })
        .then((reply) => {
          if (live) setPreview(reply.status === 'ok' ? reply.data : null)
        })

    return () => {
      live = false
      node.close()
    }
  }, [viewId, citation])
  return (
    <dialog ref={dialog} className="board-dialog" aria-label={citation.name} onCancel={close}>
      <header className="home-bar">
        <h2>{citation.name}</h2>
        <button className="home-control" onClick={close}>
          {t('close')}
        </button>
      </header>
      <div className="board-document">
        {!citation.recordRef || preview === null ? (
          <p role="alert">{t('previewUnavailable')}</p>
        ) : preview ? (
          <Suspense fallback={t('loadingRecords')}>
            <Preview preview={preview} />
          </Suspense>
        ) : (
          t('loadingRecords')
        )}
      </div>
    </dialog>
  )
}

function Introduction({ project, viewId }: { project: Project; viewId: string }) {
  const { t } = useTranslation()
  const [citation, choose] = useState<EvidenceCitation>()
  const [expanded, toggle] = useState(false)
  const [long, setLong] = useState(false)
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const node = ref.current!
    const observer = new ResizeObserver(() => {
      setLong(node.scrollHeight > Math.ceil(parseFloat(getComputedStyle(node).fontSize) * 5))
    })
    observer.observe(node)
    return () => observer.disconnect()
  }, [])
  const collapsible = long && !!project.recordCount
  return (
    <div className="overview-intro">
      <div ref={ref} data-clamp={collapsible && !expanded} onFocus={() => toggle(true)}>
        <Body text={project.introduction!} citations={project.introductionLinks} choose={choose} />
      </div>
      {collapsible && (
        <button className="home-link" aria-expanded={expanded} onClick={() => toggle(!expanded)}>
          {expanded ? t('board.less') : t('board.read')}
        </button>
      )}
      {citation && (
        <IntroductionLink viewId={viewId} citation={citation} close={() => choose(undefined)} />
      )}
    </div>
  )
}

function Section({
  viewId,
  items,
  group,
  open,
}: {
  viewId: string
  items: HomeItem[]
  group: Group
  open: BoardProps['open']
}) {
  const { t } = useTranslation()
  const [expanded, toggle] = useState(false)
  const [unfolded, change] = useState<string[]>([])
  const { rows, total, remaining } = overviewRows(items, group, expanded)
  return (
    <section className="overview-group">
      <h2>
        {t(`board.${group}`)} <span className="home-total">{total}</span>
      </h2>
      {rows.map((item, index) => {
        const id = item.record.uuid ?? item.record.recordRef
        return (
          <WorkRow
            key={id}
            items={rows}
            index={index}
            viewId={viewId}
            group={group}
            query=""
            expanded={unfolded.includes(id)}
            toggle={() =>
              change((prev) => (prev.includes(id) ? prev.filter((i) => i !== id) : [...prev, id]))
            }
            open={open}
          />
        )
      })}
      {remaining > 0 && (
        <button className="home-link" aria-expanded={expanded} onClick={() => toggle(!expanded)}>
          {expanded ? t('board.less') : t('board.more', { count: remaining })}
        </button>
      )}
    </section>
  )
}

export function Overview({
  view,
  project,
  open,
  folder,
  navigation,
  title,
}: Pick<BoardProps, 'open' | 'view'> & {
  project: Project
  folder: (name: Folder) => void
  navigation: ReactNode
  title: ReactNode
}) {
  const { t } = useTranslation()
  const projects = useMemo(() => [project], [project])
  const work = useWork(view.viewId, projects)
  const last = lastRecord(view.connectionId, project.projectId)
  const resume = last && work?.items.find(({ record }) => record.uuid === last)
  return (
    <section className="home-screen overview">
      <header className="home-bar">
        {title}
        {navigation}
      </header>
      <div className="overview-content">
        <h2>{t('overview')}</h2>
        {project.introduction && (
          <Suspense fallback={t('loadingRecords')}>
            <Introduction project={project} key={view.viewId} viewId={view.viewId} />
          </Suspense>
        )}
        {!work ? (
          <p role="status">{t('loadingRecords')}</p>
        ) : work.failed ? (
          <p role="alert">{t('cannotRead')}</p>
        ) : (
          <>
            <nav className="home-navigation">
              {folders.map((name) => (
                <button key={name} className="home-control" onClick={() => folder(name)}>
                  {t(name)}{' '}
                  {
                    work.items.filter(({ record: r }) =>
                      r.lifecycle === 'archived'
                        ? name === 'archive'
                        : name === 'records' || name === r.type + 's',
                    ).length
                  }
                </button>
              ))}
            </nav>
            {resume && (
              <button className="home-link" onClick={() => open(resume)}>
                {t('board.resume')} · {resume.record.number} {resume.record.title}
              </button>
            )}
            {work.items.length ? (
              <div className="home-columns">
                <Section viewId={view.viewId} group="actions" items={work.items} open={open} />
                <div>
                  <Section viewId={view.viewId} group="attention" items={work.items} open={open} />
                  <Section viewId={view.viewId} group="waiting" items={work.items} open={open} />
                </div>
              </div>
            ) : (
              <p>{t('noRecords')}</p>
            )}
          </>
        )}
      </div>
    </section>
  )
}
