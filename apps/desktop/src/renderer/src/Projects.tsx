import type { DeliveryLink } from './Progress'
import { rememberPage, type WorkPage } from './workPage'
import type { KeyboardEvent, ReactNode } from 'react'
import type { CollectionView, DuplicateRecord } from '../../shared/bridge'
import { Button } from '@base-ui/react/button'
import { Input } from '@base-ui/react/input'
import { useEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Popover } from '@base-ui/react/popover'
import { Reader } from './Reader'
import { Overview, type Folder } from './Overview'
import { Home } from './Home'
import type { HomeItem } from './homeItems'
import type { RecordSummary } from '../../shared/bridge'
import './projects.css'

type Project = CollectionView['projects'][number]

function repositoryKey(address: string) {
  // Only fold GitHub clone aliases. Other hosts may use significant ports or suffixes.
  const github =
    /^(?:https:\/\/github\.com(?::0*443)?\/|ssh:\/\/git@github\.com\/|git@github\.com:)([^/]+\/[^/]+)\/?$/i.exec(
      address,
    )
  return github ? github[1].toLowerCase().replace(/\.git$/, '') : address
}

function nameKey(value: string) {
  return value.trim().replace(/\s+/g, ' ').normalize().toLowerCase()
}

function projectDetails(projects: Project[]) {
  const groups = new Map<string, Project[]>()
  const details = new Map<string, string>()
  for (const project of projects) {
    const name = nameKey(project.label)
    const group = groups.get(name) ?? []
    group.push(project)
    groups.set(name, group)
  }
  // Filtering must not change the distinguishing detail of a matching project.
  for (const group of groups.values()) {
    if (group.length < 2) continue
    const addresses = new Set(
      group.map(({ repositoryUrl }) => repositoryUrl && repositoryKey(repositoryUrl)),
    )
    const distinct = !addresses.has(undefined) && addresses.size === group.length
    for (const item of group)
      details.set(item.projectId, distinct ? item.repositoryUrl! : item.path)
  }
  return details
}

function Mark({ label }: { label: string }) {
  const initials = label
    .trim()
    .split(/\s+/, 2)
    .map((word) => Array.from(word)[0])
    .join('')
  return (
    <span aria-hidden="true" className="project-mark">
      {initials.toUpperCase()}
    </span>
  )
}

export function Projects({
  view,
  destination,
  settings,
  refresh,
  allProjects,
  progress,
  externalRecord,
  extraBack,
}: {
  allProjects?: ReactNode
  progress?: (projectId: string) => ReactNode
  externalRecord?: { projectId: string; record: RecordSummary; link?: DeliveryLink }
  extraBack?: ReactNode
  refresh: () => void
  view: CollectionView
  destination?: WorkPage | undefined
  settings: ReactNode
}) {
  const { t } = useTranslation()
  const { projects } = view
  const [initial, setInitial] = useState(destination)
  const [choice, select] = useState<Project | undefined>(
    externalRecord || destination?.project
      ? projects.find((p) => p.projectId === (externalRecord?.projectId ?? destination?.project))
      : projects.length === 1
        ? projects[0]
        : undefined,
  )
  const [page, showPage] = useState<'home' | 'reader' | 'overview'>(
    externalRecord
      ? 'reader'
      : destination?.dashboard === 'overview' && choice
        ? 'overview'
        : destination?.dashboard === 'home' || (destination?.project && !choice)
          ? 'home'
          : 'reader',
  )
  const [visitedHome, visitHome] = useState(page === 'home')
  const [visitedOverview, visitOverview] = useState(page === 'overview')
  const [folder, setFolder] = useState<Folder | undefined>(destination?.folder)
  const [origin, setOrigin] = useState<'home' | 'overview' | 'table' | undefined>(
    externalRecord ? 'table' : undefined,
  )
  const directorySearch = useRef<HTMLInputElement>(null)
  const [passage, setPassage] = useState<number>()
  function setSelected(project: Project | undefined) {
    setOrigin(undefined)
    setPassage(undefined)
    setFolder(undefined)
    showPage('reader')
    setInitial(undefined)
    select(project)
  }
  const [duplicate, setDuplicate] = useState<DuplicateRecord | undefined>(
    externalRecord ? { ...externalRecord, path: '' } : undefined,
  )
  const selected = projects.find((p) => p.projectId === choice?.projectId)
  const [menu, setMenu] = useState(false)
  const [menuQuery, setMenuQuery] = useState('')
  const [query, setQuery] = useState('')
  const search = useRef<HTMLInputElement>(null)
  const heading = useRef<HTMLHeadingElement>(null)
  const details = useMemo(() => projectDetails(projects), [projects])
  const countLabel = (count: number) =>
    count === 1 ? t('oneRecord') : count ? t('recordCount', { count }) : t('noRecords')

  useEffect(() => {
    const target = page === 'home' ? directorySearch.current : (search.current ?? heading.current)
    target?.focus()
  }, [selected?.projectId, page])

  if (!projects.length)
    return (
      <section className="project-pane">
        <h1 ref={heading} tabIndex={-1}>
          {t('projects')}
        </h1>
        {choice && <p role="status">{t('projectLost', { name: choice.label })}</p>}
        <p>{t('empty')}</p>
      </section>
    )

  function choices(onPick: (project: Project) => void, inMenu = false, searchRef = search) {
    const nameTerm = nameKey(inMenu ? menuQuery : query)
    const pathTerm = (inMenu ? menuQuery : query).trim().normalize().toLowerCase()
    const matches = projects.filter(
      ({ label, path }) =>
        (label !== path && nameKey(label).includes(nameTerm)) ||
        path.normalize().toLowerCase().includes(pathTerm),
    )
    function pick(project: Project) {
      setDuplicate(undefined)
      onPick(project)
    }
    function navigate(event: KeyboardEvent<HTMLElement>) {
      if (event.nativeEvent.isComposing || event.metaKey || event.altKey || event.ctrlKey) return
      const { key, target, currentTarget } = event
      if (target !== searchRef.current && key === '/') {
        event.preventDefault()
        searchRef.current?.focus()
        return
      }
      if (!matches.length) return
      if (target === searchRef.current && key === 'Enter') {
        event.preventDefault()
        pick(matches[0])
      } else if (key === 'ArrowUp' || key === 'ArrowDown') {
        event.preventDefault()
        const rows = Array.from(currentTarget.querySelectorAll<HTMLButtonElement>('.project-row'))
        const current = rows.findIndex((row) => row === target)
        const next =
          key === 'ArrowDown' ? current + 1 : current <= 0 ? rows.length - 1 : current - 1
        rows[next % rows.length].focus()
      }
    }

    return (
      <div onKeyDown={navigate}>
        <label className="project-search">
          <span className="icon i-lucide-search" aria-hidden="true" />
          <Input
            ref={searchRef}
            type="search"
            aria-label={t('searchProjects')}
            placeholder={t('searchProjects')}
            value={inMenu ? menuQuery : query}
            onValueChange={inMenu ? setMenuQuery : setQuery}
          />
          <kbd aria-hidden="true">/</kbd>
        </label>
        {!matches.length && <p role="status">{t('noMatches')}</p>}
        {matches.map((project) => {
          const active = inMenu && selected?.projectId === project.projectId
          const detail = details.get(project.projectId)
          return (
            <Button
              key={project.projectId}
              aria-current={active || undefined}
              className="project-row"
              onClick={() => pick(project)}
            >
              <Mark label={project.label} />
              <span className="project-name">
                {project.label}
                {detail && <small>{detail}</small>}
              </span>
              <span className="project-count">{countLabel(project.recordCount)}</span>
              <span
                aria-hidden="true"
                className={active ? 'icon i-lucide-check' : 'icon i-lucide-chevron-right'}
              />
            </Button>
          )
        })}
      </div>
    )
  }

  function home() {
    setMenu(false)
    visitHome(true)
    setQuery('')
    showPage('home')
    rememberPage(view.connectionId, undefined, undefined, 'home')
  }
  function open(item: HomeItem, line?: number) {
    setSelected(item.project)
    setOrigin(page === 'overview' ? 'overview' : 'home')
    setPassage(line)
    setDuplicate({
      projectId: item.project.projectId,
      path: item.project.path,
      record: item.record,
    })
  }
  const homeButton = (
    <Button className="home-link" onClick={home}>
      <span className="icon i-lucide-house" aria-hidden="true" />
      {t('board.home')}
    </Button>
  )
  function overview(project: Project) {
    setMenu(false)
    visitOverview(true)
    select(project)
    showPage('overview')
    rememberPage(view.connectionId, project.projectId, undefined, 'overview')
  }
  const directory = visitedHome && (
    <div className="board-page" hidden={page !== 'home'}>
      <Home
        view={view}
        open={open}
        details={details}
        allProjects={allProjects}
        directory={choices(overview, false, directorySearch)}
      />
    </div>
  )
  if (!selected && page === 'home') return directory
  if (!selected)
    return (
      <section className="project-pane">
        <div className="home-bar">
          <h1>{t('chooseProject')}</h1>
          {homeButton}
          {allProjects}
        </div>
        <p>
          {t('projectCount', { count: projects.length })} ·{' '}
          {countLabel(projects.reduce((sum, project) => sum + project.recordCount, 0))}
        </p>
        {choice && <p role="status">{t('projectLost', { name: choice.label })}</p>}
        {choices(setSelected)}
      </section>
    )

  const label = (
    <>
      <Mark label={selected.label} />
      <span>{selected.label}</span>
    </>
  )
  const project = (
    <>
      <h1 ref={heading} tabIndex={-1} className="project-title">
        {projects.length === 1 ? (
          label
        ) : (
          <Popover.Root
            open={menu}
            onOpenChange={(open) => {
              setMenu(open)
              setMenuQuery('')
            }}
          >
            <Popover.Trigger>
              {label}
              <span aria-hidden="true" className="icon i-lucide-chevrons-up-down" />
            </Popover.Trigger>
            <Popover.Portal>
              <Popover.Positioner align="start" sideOffset={6}>
                <Popover.Popup
                  className="project-picker"
                  initialFocus={search}
                  aria-label={t('chooseProject')}
                >
                  {choices((next) => {
                    setMenu(false)
                    overview(next)
                  }, true)}
                  {homeButton}
                </Popover.Popup>
              </Popover.Positioner>
            </Popover.Portal>
          </Popover.Root>
        )}
      </h1>
      <div className="project-info">
        <p className="project-path">
          {selected.path} · {countLabel(selected.recordCount)}
        </p>
        <p>{selected.projectId}</p>
        {selected.repositoryUrl && <p>{selected.repositoryUrl}</p>}
      </div>
    </>
  )
  return (
    <>
      {directory}
      {visitedOverview && (
        <div className="board-page" hidden={page !== 'overview'}>
          <Overview
            key={selected.projectId}
            project={selected}
            view={view}
            open={open}
            title={page === 'overview' ? project : null}
            navigation={
              <>
                {homeButton}
                {progress?.(selected.projectId)}
                {allProjects}
              </>
            }
            folder={(name) => {
              setSelected(selected)
              setFolder(name)
              setDuplicate(undefined)
            }}
          />
        </div>
      )}
      {page === 'reader' && (
        <Reader
          view={view}
          returnTo={
            origin === 'table' ? (
              extraBack
            ) : origin === 'home' ? (
              homeButton
            ) : origin === 'overview' ? (
              <Button onClick={() => overview(selected)}>{t('overview')}</Button>
            ) : undefined
          }
          delivery={origin === 'table' ? externalRecord?.link : undefined}
          initialLine={passage}
          initialFolder={folder}
          refresh={refresh}
          key={selected.projectId}
          connection={view.connectionId}
          restoreRecord={initial?.project === selected.projectId ? initial.record : undefined}
          viewId={view.viewId}
          projectId={selected.projectId}
          projectPath={selected.path}
          initialDuplicate={
            duplicate?.projectId === selected.projectId
              ? duplicate.record
              : folder || initial?.record
                ? undefined
                : view.initialRecord
          }
          switchProject={(item) => {
            setDuplicate(item)
            setSelected(projects.find((p) => p.projectId === item.projectId))
          }}
          project={project}
          menu={menu}
          settings={settings}
          back={
            <>
              <div className="home-navigation">
                <Button className="home-link" onClick={() => overview(selected)}>
                  {t('overview')}
                </Button>
                {homeButton}
                {progress?.(selected.projectId)}
                {allProjects}
              </div>
              {projects.length > 1 && (
                <Button
                  className="project-back"
                  onClick={() => {
                    rememberPage(view.connectionId)
                    setSelected(undefined)
                  }}
                >
                  <span aria-hidden="true" className="icon i-lucide-arrow-left" />
                  {t('backToProjects')}
                </Button>
              )}
            </>
          }
        />
      )}
    </>
  )
}
