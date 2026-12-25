import type { KeyboardEvent, ReactNode } from 'react'
import type { CollectionView, DuplicateRecord } from '../../shared/bridge'
import { Button } from '@base-ui/react/button'
import { Input } from '@base-ui/react/input'
import { useEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Popover } from '@base-ui/react/popover'
import { Reader } from './Reader'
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
  settings,
  refresh,
}: {
  refresh: () => void
  view: CollectionView
  settings: ReactNode
}) {
  const { t } = useTranslation()
  const { projects } = view
  const [choice, setSelected] = useState<Project | undefined>(
    projects.length === 1 ? projects[0] : undefined,
  )
  const [duplicate, setDuplicate] = useState<DuplicateRecord>()
  const selected = projects.find((p) => p.projectId === choice?.projectId)
  const [collapsed, setCollapsed] = useState(false)
  const [menu, setMenu] = useState(false)
  const [menuQuery, setMenuQuery] = useState('')
  const [query, setQuery] = useState('')
  const search = useRef<HTMLInputElement>(null)
  const heading = useRef<HTMLHeadingElement>(null)
  const details = useMemo(() => projectDetails(projects), [projects])
  const countLabel = (count: number) =>
    count === 1 ? t('oneRecord') : count ? t('recordCount', { count }) : t('noRecords')

  useEffect(() => {
    const target = search.current ?? heading.current
    target?.focus()
  }, [selected?.projectId])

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

  function choices(onPick: (project: Project) => void, inMenu = false) {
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
      if (target !== search.current && key === '/') {
        event.preventDefault()
        search.current?.focus()
        return
      }
      if (!matches.length) return
      if (target === search.current && key === 'Enter') {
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
            ref={search}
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

  if (!selected)
    return (
      <section className="project-pane">
        <h1>{t('chooseProject')}</h1>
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
                    setSelected(next)
                  }, true)}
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
    <Reader
      refresh={refresh}
      key={selected.projectId}
      viewId={view.viewId}
      projectId={selected.projectId}
      initialDuplicate={duplicate?.projectId === selected.projectId ? duplicate.record : undefined}
      switchProject={(item) => {
        setDuplicate(item)
        setSelected(projects.find((p) => p.projectId === item.projectId))
      }}
      project={project}
      menu={menu}
      collapsed={collapsed}
      setCollapsed={setCollapsed}
      settings={settings}
      back={
        projects.length > 1 && (
          <Button className="project-back" onClick={() => setSelected(undefined)}>
            <span aria-hidden="true" className="icon i-lucide-arrow-left" />
            {t('backToProjects')}
          </Button>
        )
      }
    />
  )
}
