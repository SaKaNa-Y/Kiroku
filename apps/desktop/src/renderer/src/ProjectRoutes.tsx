import { useState, type ComponentProps } from 'react'
import { useTranslation } from 'react-i18next'
import { Projects } from './Projects'
import { Progress } from './Progress'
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
  const [external, setExternal] = useState<{ projectId: string; record: RecordSummary }>()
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
  if (table)
    return (
      <Progress
        view={view}
        projectId={table.project}
        onBack={() => {
          const origin = table.origin?.connection === view.connectionId ? table.origin : undefined
          setPage(origin)
          setExternal(undefined)
          setFrom(undefined)
          rememberPage(view.connectionId, origin?.project, origin?.record, origin?.dashboard)
          setTable(undefined)
        }}
        onOpen={(projectId, record) => {
          setFrom(table)
          setExternal({ projectId, record })
          setPage(undefined)
          setTable(undefined)
        }}
      />
    )
  return (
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
  )
}
