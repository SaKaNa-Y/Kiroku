import { useState, type ComponentProps } from 'react'
import { useTranslation } from 'react-i18next'
import { Projects } from './Projects'
import { Progress, type DeliveryLink } from './Progress'
import { lastPage, rememberPage, type WorkPage } from './workPage'
import type { RecordSummary } from '../../shared/bridge'

type Table = { project?: string; origin?: WorkPage }
export function ProjectRoutes(props: ComponentProps<typeof Projects>) {
  const { view, destination } = props
  const { t } = useTranslation()
  const [page, setPage] = useState(destination)
  const [table, setTable] = useState<Table | undefined>(() => {
    if (destination?.dashboard === 'all') return {}
    if (
      destination?.dashboard === 'progress' &&
      view.projects.some((p) => p.projectId === destination.project)
    )
      return { project: destination.project }
  })
  const [from, setFrom] = useState<Table>()
  const [external, setExternal] = useState<{
    projectId: string
    record: RecordSummary
    link?: DeliveryLink
  }>()
  function show(next: Table) {
    rememberPage(view.connectionId, next.project, undefined, next.project ? 'progress' : 'all')
    setTable(next)
  }
  function link(project?: string) {
    return (
      <button className="home-link" onClick={() => show({ project, origin: lastPage() })}>
        {project ? t('progressTable.progress') : t('progressTable.all')}
      </button>
    )
  }
  const keepDashboard = (table ?? from)?.origin?.dashboard
  const board = keepDashboard === 'home' || keepDashboard === 'overview'
  const primary = (
    <Projects
      {...props}
      destination={board ? (table ?? from)?.origin : page}
      progress={link}
      allProjects={link()}
    />
  )
  return (
    <>
      {(board || (!external && !table)) && (
        <div className="route-host" hidden={!!external || !!table}>
          {primary}
        </div>
      )}
      {table ? (
        <Progress
          view={view}
          projectId={table.project}
          onBack={() => {
            const origin = table.origin?.connection === view.connectionId ? table.origin : undefined
            setPage(origin)
            setExternal(undefined)
            setFrom(undefined)
            rememberPage(
              view.connectionId,
              origin?.project,
              origin?.record,
              origin?.dashboard,
              origin?.folder,
            )
            setTable(undefined)
          }}
          onOpen={(projectId, record, link) => {
            setFrom(table)
            setExternal({ projectId, record, link })
            setPage(undefined)
            setTable(undefined)
          }}
        />
      ) : external ? (
        <Projects
          {...props}
          destination={page}
          progress={link}
          allProjects={link()}
          externalRecord={external}
          extraBack={
            from && (
              <button className="home-link" onClick={() => show(from)}>
                {t('progressTable.back')} ·{' '}
                {from.project ? t('progressTable.progress') : t('progressTable.all')}
              </button>
            )
          }
        />
      ) : null}
    </>
  )
}
