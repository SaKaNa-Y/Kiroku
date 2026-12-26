import { useEffect, useMemo, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { Popover } from '@base-ui/react/popover'
import type { CollectionView } from '../../shared/bridge'
import type { Group, HomeItem, HomeView, Project, Reason, Sort } from './homeItems'
import {
  homeRows,
  matches,
  readSelection,
  readSort,
  reasons,
  savePreference,
  workSteps,
  visibleSteps,
} from './homeItems'
import { WorkPreview } from './WorkPreview'
import './home.css'

export interface BoardProps {
  view: CollectionView
  details: Map<string, string>
  open: (item: HomeItem, line?: number) => void
}

export function useWork(viewId: string, projects: Project[]) {
  const [snapshot, setSnapshot] = useState<{
    viewId: string
    items: HomeItem[]
    failed: boolean
    projects: Project[]
  }>()
  useEffect(() => {
    let current = true
    async function load() {
      const items: HomeItem[] = []
      let failed = false
      for (const project of projects) {
        if (!current) return
        const reply = await window.kiroku.listRecords({
          viewId,
          projectId: project.projectId,
          work: true,
        })
        if (reply.status === 'ok') for (const record of reply.data) items.push({ project, record })
        else failed = true
      }
      if (current) setSnapshot({ viewId, projects, items, failed })
    }
    void load()
    return () => {
      current = false
    }
  }, [viewId, projects])
  return snapshot?.viewId === viewId && snapshot.projects === projects ? snapshot : undefined
}

function ProjectFilter({
  view,
  details,
  selected,
  change,
}: Pick<BoardProps, 'view' | 'details'> & { selected: string[]; change: (ids: string[]) => void }) {
  const { t } = useTranslation()
  const [query, setQuery] = useState('')
  const search = useRef<HTMLInputElement>(null)
  return (
    <>
      <Popover.Root onOpenChange={() => setQuery('')}>
        <Popover.Trigger className="home-control" data-filtered={!!selected.length}>
          <span className="icon i-lucide-list-filter" aria-hidden="true" />
          {selected.length ? t('board.selected', { count: selected.length }) : t('board.all')}
        </Popover.Trigger>
        <Popover.Portal>
          <Popover.Positioner align="start" sideOffset={5}>
            <Popover.Popup
              className="project-picker home-picker"
              initialFocus={search}
              aria-label={t('projects')}
            >
              <input
                type="search"
                ref={search}
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                aria-label={t('searchProjects')}
                placeholder={t('searchProjects')}
              />
              {view.projects
                .filter((p) => matches(p.label, query) || matches(p.path, query))
                .map((p) => {
                  const checked = selected.includes(p.projectId)
                  return (
                    <label key={p.projectId}>
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() =>
                          change(
                            checked
                              ? selected.filter((id) => id !== p.projectId)
                              : [...selected, p.projectId],
                          )
                        }
                      />
                      <span>
                        {p.label}
                        <small>{details.get(p.projectId)}</small>
                      </span>
                    </label>
                  )
                })}
            </Popover.Popup>
          </Popover.Positioner>
        </Popover.Portal>
      </Popover.Root>
      {!!selected.length && (
        <button className="home-link" onClick={() => change([])}>
          {t('board.clear')}
        </button>
      )}
    </>
  )
}

export function WorkRow({
  items,
  index,
  viewId,
  group,
  open,
  query,
  expanded,
  toggle,
  details,
}: {
  items: HomeItem[]
  index: number
  viewId: string
  group: Group
  open: BoardProps['open']
  query: string
  expanded: boolean
  toggle: () => void
  details?: BoardProps['details']
}) {
  const { t } = useTranslation()
  const item = items[index]
  const [preview, show] = useState(false)
  const { project, record: r } = item
  const lines = workSteps(r, group)
  const matches = visibleSteps(lines, query, false)
  const shown = expanded ? lines : matches
  const hidden = lines.length - matches.length
  const priority = r.work?.priority
  const reason =
    group === 'attention'
      ? reasons
          .filter((key) => r[key])
          .map((key) => t(key))
          .join(' · ')
      : ''
  return (
    <div className="home-row">
      <div className="home-meta">
        <span>
          {project.label} {details?.get(project.projectId)} · {r.number}
        </span>
        {priority && (
          <span>
            {priority.level}
            {!priority.chosen && ' · ' + t('board.suggested')}
          </span>
        )}
        <time>{r.work?.date}</time>
      </div>
      <button className="home-link home-preview" onClick={() => show(true)}>
        {t('board.preview')}
      </button>
      {preview && (
        <WorkPreview
          items={items}
          details={details}
          initial={index}
          viewId={viewId}
          group={group}
          query={query}
          open={open}
          close={() => show(false)}
        />
      )}
      <button
        className="home-title"
        onClick={() => open(item, matches[0]?.line)}
        onKeyDown={(event) => {
          if (event.key === ' ') {
            event.preventDefault()
            show(true)
          }
        }}
      >
        {r.title || t('untitled')}
      </button>
      {reason && <div className="home-reason">{reason}</div>}
      {shown.map((step) => (
        <button className="home-step" key={step.line} onClick={() => open(item, step.line)}>
          {step.text}
        </button>
      ))}
      {hidden > 0 && (
        <button className="home-link" aria-expanded={expanded} onClick={toggle}>
          {expanded ? t('board.less') : t('board.more', { count: hidden })}
        </button>
      )}
    </div>
  )
}

function ActionView({
  viewId,
  group,
  items,
  selected,
  details,
  open,
}: Pick<BoardProps, 'details' | 'open'> & {
  group: HomeView
  viewId: string
  items: HomeItem[]
  selected: string[]
}) {
  const { t } = useTranslation()
  const key = 'kiroku.home.sort.' + group
  const [sort, setSort] = useState(() => readSort(key, group))
  const [query, setQuery] = useState('')
  const [reason, setReason] = useState<Reason | ''>('')
  const [expanded, setExpanded] = useState<string[]>([])
  const [temporary, setTemporary] = useState<string[]>([])
  const list = useRef<HTMLDivElement>(null)
  const scroll = useRef(0)
  const searching = !!query.trim()
  const rows = useMemo(
    () =>
      homeRows(items, group, sort, selected, reason, query, {
        decisionPending: t('decisionPending'),
        reviewHold: t('reviewHold'),
        conflict: t('conflict'),
      }),
    [items, group, sort, selected, reason, query, t],
  )
  function change(next: Sort) {
    setSort(next)
    savePreference(key, next)
  }
  function find(value: string) {
    if (!searching) scroll.current = list.current?.scrollTop ?? 0
    setTemporary([])
    setQuery(value)
    requestAnimationFrame(() => list.current?.scrollTo(0, value.trim() ? 0 : scroll.current))
  }
  const openRows = searching ? temporary : expanded
  const update = searching ? setTemporary : setExpanded
  return (
    <>
      <div className="home-tools">
        <input
          type="search"
          value={query}
          placeholder={t('board.search')}
          aria-label={t('board.search')}
          onChange={(event) => find(event.target.value)}
        />
        {group === 'attention' && (
          <select
            value={reason}
            aria-label={t('board.reasons')}
            onChange={(event) => setReason(event.target.value as Reason | '')}
          >
            <option value="">{t('board.reasons')}</option>
            {reasons.map((r) => (
              <option value={r} key={r}>
                {t(r)}
              </option>
            ))}
          </select>
        )}
        <select
          value={sort.field}
          aria-label={t('board.sort')}
          onChange={(event) => {
            const field = event.target.value as Sort['field']
            change({ field, reverse: field === 'date' })
          }}
        >
          {(['date', 'priority', 'project', 'title'] as const).map((field) => (
            <option key={field} value={field}>
              {t(`board.${field}`)}
            </option>
          ))}
        </select>
        <button
          className="home-control"
          aria-label={t('board.reverse')}
          title={t('board.reverse')}
          onClick={() => change({ ...sort, reverse: !sort.reverse })}
        >
          {sort.reverse ? '↓' : '↑'}
        </button>
        <span className="home-total">{rows.length}</span>
      </div>
      <div className="home-results" ref={list}>
        {!rows.length && <p role="status">{t('board.none')}</p>}
        {rows.map((item, index) => {
          const id = JSON.stringify([
            item.project.projectId,
            item.record.uuid ?? item.record.recordRef,
          ])
          return (
            <WorkRow
              key={id}
              items={rows}
              index={index}
              viewId={viewId}
              details={details}
              group={group}
              query={query}
              open={open}
              expanded={openRows.includes(id)}
              toggle={() =>
                update((prev) =>
                  prev.includes(id) ? prev.filter((row) => row !== id) : [...prev, id],
                )
              }
            />
          )
        })}
      </div>
    </>
  )
}

export function Home({
  view,
  open,
  details,
  directory,
  allProjects,
}: BoardProps & { directory: ReactNode; allProjects?: ReactNode }) {
  const { t } = useTranslation()
  const [tab, setTab] = useState<HomeView>('attention')
  const key =
    'kiroku.home.selection.' + JSON.stringify([view.connectionId, view.collection.sourceId])
  const [selection, setSelection] = useState(() => readSelection(key))
  const work = useWork(view.viewId, view.projects)
  return (
    <section className="home-screen">
      <header className="home-bar">
        <h1>{t('board.home')}</h1>
        <ProjectFilter
          view={view}
          details={details}
          selected={selection}
          change={(ids) => {
            setSelection(ids)
            savePreference(key, ids)
          }}
        />
        {allProjects}
      </header>
      <div className="home-columns">
        <div className="home-main">
          <div className="home-tabs">
            {(['attention', 'actions'] as const).map((value) => (
              <button key={value} aria-pressed={tab === value} onClick={() => setTab(value)}>
                {t(`board.${value}`)}
              </button>
            ))}
          </div>
          {!work ? (
            <p role="status">{t('loadingRecords')}</p>
          ) : work.failed ? (
            <p role="alert">{t('cannotRead')}</p>
          ) : null}
          {(['attention', 'actions'] as const).map((group) => (
            <div key={group} className="home-view" hidden={!work || group !== tab}>
              <ActionView
                viewId={view.viewId}
                group={group}
                items={work?.items ?? []}
                selected={selection}
                open={open}
                details={details}
              />
            </div>
          ))}
        </div>
        <aside className="home-directory">
          <h2>{t('projects')}</h2>
          {directory}
        </aside>
      </div>
    </section>
  )
}
