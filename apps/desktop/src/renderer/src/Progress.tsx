import { useEffect, useLayoutEffect, useMemo, useRef, type CSSProperties } from 'react'
import { Popover } from '@base-ui/react/popover'
import {
  compareRows,
  defaultState,
  indicators,
  matchesFilters,
  unavailablePins,
  type TableState,
} from './progressRows'
import { effectiveColumns, readingOffset, type Field } from './progressLayout'
import { useColumns } from './ProgressColumns'
import './progress.css'

import type { CollectionView, RecordSummary } from '../../shared/bridge'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { type Pin, pinFor, savePin, usePins } from './progressPins'

function TogglePin({ source, pin, active }: { source: string; pin?: Pin; active: boolean }) {
  const { t } = useTranslation()
  const [failed, setFailed] = useState(false)
  const label = !pin
    ? t('progressTable.ambiguous')
    : active
      ? t('progressTable.unpin')
      : t('progressTable.pin')
  return (
    <>
      <button
        type="button"
        aria-label={label}
        title={label}
        disabled={!pin}
        onClick={() => {
          if (!pin) return
          try {
            savePin(source, pin, !active)
            setFailed(false)
          } catch {
            setFailed(true)
          }
        }}
      >
        <span
          aria-hidden="true"
          className={active ? 'icon i-lucide-pin-off' : 'icon i-lucide-pin'}
        />
      </button>
      {failed && <span role="alert">{t('progressTable.failed')}</span>}
    </>
  )
}

export function PinButton({
  view,
  record,
  projectId,
}: {
  view: CollectionView
  record: RecordSummary
  projectId: string
}) {
  const { t } = useTranslation()
  const source = view.collection.sourceId
  const { pins, failed } = usePins(source)
  const pin = pinFor(record, projectId)
  return (
    <>
      <TogglePin source={source} pin={pin} active={!!pin && pins.has(pin.uuid)} />
      {failed && <span role="alert">{t('progressTable.failed')}</span>}
    </>
  )
}
interface ProgressProps {
  view: CollectionView
  projectId?: string
  onOpen: (projectId: string, record: RecordSummary, passage?: string) => void
  onBack: () => void
}

type Group = {
  project: CollectionView['projects'][number]
  records: RecordSummary[]
}

type Session = { state: TableState; x: number; y: number; selected?: string }
const sessions = new Map<string, Session>()

function Highlight({ value, query }: { value: string; query: string }) {
  if (!query) return value
  const pieces = value.split(
    new RegExp('(' + query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + ')', 'ig'),
  )
  return pieces.map((text, index) => (index % 2 === 0 ? text : <mark key={index}>{text}</mark>))
}

function FilterMenu({
  state,
  set,
  all,
}: {
  state: TableState
  set: (s: TableState) => void
  all: boolean
}) {
  const { t } = useTranslation()
  const filters = state.filters
  const groups = {
    type: ['finding', 'improvement', 'exploration', 'unknown'],
    assessment: ['confirmed', 'suspected', 'proposed', 'disproved', 'unknown'],
    indicators: ['decisionPending', 'reviewHold', 'conflict'],
  } as const
  function toggle(group: keyof typeof groups, value: string) {
    const choices = filters[group]
    set({
      ...state,
      filters: {
        ...filters,
        [group]: choices.includes(value) ? choices.filter((c) => c !== value) : [...choices, value],
      },
    })
  }
  const count =
    filters.type.length +
    filters.assessment.length +
    filters.indicators.length +
    Number(filters.pinned)
  return (
    <Popover.Root>
      <Popover.Trigger>
        {t('progressTable.filters')}
        {count > 0 && ' · ' + count}
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Positioner sideOffset={6}>
          <Popover.Popup className="progress-menu" aria-label={t('progressTable.filters')}>
            {(Object.keys(groups) as Array<keyof typeof groups>).map((group) => (
              <fieldset key={group}>
                <legend>{t(`progressTable.${group}`)}</legend>
                {groups[group].map((value) => (
                  <label key={value}>
                    <input
                      type="checkbox"
                      checked={filters[group].includes(value)}
                      onChange={() => toggle(group, value)}
                    />
                    {group === 'type'
                      ? t(`kind.${value as RecordSummary['type']}`)
                      : group === 'assessment'
                        ? t(`assessment.${value as RecordSummary['assessment']}`)
                        : t(value as 'decisionPending' | 'reviewHold' | 'conflict')}
                  </label>
                ))}
              </fieldset>
            ))}
            {!all && (
              <label>
                <input
                  type="checkbox"
                  checked={filters.pinned}
                  onChange={() =>
                    set({ ...state, filters: { ...filters, pinned: !filters.pinned } })
                  }
                />
                {t('progressTable.pinned')}
              </label>
            )}
            <button onClick={() => set({ ...state, filters: defaultState.filters })}>
              {t('progressTable.clear')}
            </button>
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  )
}

export function Progress(props: ProgressProps) {
  const { view, projectId } = props
  const identity = JSON.stringify([view.connectionId, view.collection.sourceId, projectId])
  return <ProjectTable key={identity} sessionKey={identity} {...props} />
}

function ProjectTable({
  view,
  projectId,
  onOpen,
  onBack,
  sessionKey,
}: ProgressProps & { sessionKey: string }) {
  const { t } = useTranslation()
  const source = view.collection.sourceId
  const all = projectId === undefined
  const { pins, failed } = usePins(source)
  const [session] = useState<Session>(
    () => sessions.get(sessionKey) ?? { state: defaultState, x: 0, y: 0 },
  )
  const [state, update] = useState(session.state)
  const [result, received] = useState<{ viewId: string; groups?: Group[] }>()
  const scroller = useRef<HTMLDivElement>(null)
  const [width, measure] = useState(0)
  const { layout, dragging, controls, open, handle, error } = useColumns(
    source,
    projectId,
    width,
    scroller,
  )
  const lastWidth = useRef(0)
  useLayoutEffect(() => {
    const element = scroller.current
    if (element && width && lastWidth.current && lastWidth.current !== width) {
      element.scrollLeft = readingOffset(layout, lastWidth.current, width, element.scrollLeft)
    }
    lastWidth.current = width
  }, [layout, width])
  const columns = useMemo(() => effectiveColumns(layout, width), [layout, width])
  const query = state.query.trim()
  const totalWidth = columns.reduce((sum, c) => sum + c.width, 0)
  const styles = columns.map((c, i): CSSProperties => ({
    width: c.width,
    position: c.side !== 'center' ? 'sticky' : undefined,
    left: c.side === 'left' ? columns.slice(0, i).reduce((sum, v) => sum + v.width, 0) : undefined,
    right:
      c.side === 'right' ? columns.slice(i + 1).reduce((sum, v) => sum + v.width, 0) : undefined,
  }))
  useEffect(() => {
    let stale = false
    const projects = view.projects.filter((p) => all || p.projectId === projectId)
    async function load() {
      const groups: Group[] = []
      for (const project of projects) {
        const reply = await window.kiroku.listRecords({
          viewId: view.viewId,
          projectId: project.projectId,
          work: true,
        })
        if (stale) return
        if (reply.status === 'error') {
          received({ viewId: view.viewId })
          return
        }
        groups.push({ project, records: reply.data })
      }
      received({ viewId: view.viewId, groups })
    }
    void load().catch(() => {
      if (!stale) received({ viewId: view.viewId })
    })
    return () => {
      stale = true
    }
  }, [all, projectId, view.projects, view.viewId])
  const ready = result?.viewId === view.viewId
  const groups = ready ? result?.groups : undefined
  useLayoutEffect(() => {
    sessions.set(sessionKey, session)
    const element = scroller.current!
    const observer = new ResizeObserver(() => measure(element.clientWidth))
    observer.observe(element)
    measure(element.clientWidth)
    return () => observer.disconnect()
  }, [sessionKey, session])
  useLayoutEffect(() => {
    const position = sessions.get(sessionKey)
    if (groups && position) scroller.current?.scrollTo(position.x, position.y)
  }, [groups, sessionKey])
  function set(next: TableState) {
    sessions.set(sessionKey, { ...sessions.get(sessionKey)!, state: next, y: 0 })
    if (scroller.current) scroller.current.scrollTop = 0
    update(next)
  }
  function sort(field: TableState['sort']) {
    set({
      ...state,
      sort: field,
      descending: field === state.sort ? !state.descending : field !== 'title',
    })
  }
  const filtered = useMemo(
    () =>
      groups?.map(({ project, records }) => {
        const visible = records
          .flatMap((record) => {
            const pin = pinFor(record, project.projectId)
            const active = !!pin && pins.has(pin.uuid)
            if (all ? !active : record.lifecycle !== 'active') return []
            if (!matchesFilters(record, state.filters, active)) return []
            const work = record.work
            const text: Record<Field, string> = {
              record: [
                record.number + '  ' + (record.title || t('untitled')),
                [
                  t(`kind.${record.type}`),
                  t(`assessment.${record.assessment}`),
                  record.lifecycle === 'archived' && t('progressTable.archived'),
                ]
                  .filter(Boolean)
                  .join(' · '),
              ].join('\n'),
              progress: [...indicators(record).map((key) => t(key)), work?.progress]
                .filter(Boolean)
                .join('\n'),
              verification:
                work && 'unknown' in work && work.unknown === 'target'
                  ? [t('targetUnknown'), work.verification === '—' ? '' : work.verification]
                      .filter(Boolean)
                      .join(' · ')
                  : work && 'unknown' in work && work.unknown === 'cases'
                    ? t('noCases')
                    : work?.verification || t('progressTable.unknown'),
              next: work
                ? [
                    ...work.now,
                    ...work.waiting.map((step) => t('progressTable.wait') + ' · ' + step),
                  ].join('\n')
                : '',
              delivery: work?.delivery ?? '',
              pin: '',
            }
            if (
              query &&
              !columns.some((c) => text[c.field].toLowerCase().includes(query.toLowerCase()))
            )
              return []
            return [{ record, text, pin, active }]
          })
          .sort((a, b) => compareRows(a.record, b.record, state))
        return { project, visible, count: records.filter((r) => r.lifecycle === 'active').length }
      }),
    [all, columns, groups, pins, query, state, t],
  )
  const unavailable =
    all && groups
      ? unavailablePins(
          pins,
          groups.flatMap((group) => group.records),
        )
      : []
  const total = filtered?.reduce((n, g) => n + g.visible.length, 0) ?? 0
  return (
    <section className="progress-page">
      <header>
        <button
          onClick={onBack}
          title={t('progressTable.back')}
          aria-label={t('progressTable.back')}
        >
          <span aria-hidden className="icon i-lucide-arrow-left" />
        </button>
        <h1>
          {all
            ? t('progressTable.all')
            : t('progressTable.progress') +
              ' · ' +
              view.projects.find((p) => p.projectId === projectId)?.label}
        </h1>
        <small role="status">{t('progressTable.rows', { total })}</small>
      </header>
      <div className="progress-tools">
        <input
          type="search"
          aria-label={t('progressTable.find')}
          placeholder={t('progressTable.find')}
          value={state.query}
          onChange={(event) => set({ ...state, query: event.target.value })}
        />
        <FilterMenu state={state} set={set} all={all} />
        <select
          aria-label={t('progressTable.sort')}
          value={state.sort}
          onChange={(event) => sort(event.target.value as TableState['sort'])}
        >
          {(['number', 'title', 'date'] as const).map((key) => (
            <option key={key} value={key}>
              {t(`progressTable.${key}`)}
            </option>
          ))}
        </select>
        <button
          aria-label={
            state.descending ? t('progressTable.descending') : t('progressTable.ascending')
          }
          onClick={() => sort(state.sort)}
        >
          {state.descending ? '↓' : '↑'}
        </button>
        {controls}
      </div>
      {error && <span role="alert">{t('progressTable.layoutError')}</span>}
      {failed && <span role="alert">{t('progressTable.failed')}</span>}
      <div
        ref={scroller}
        className="progress-scroll"
        onScroll={(e) => {
          if (groups) {
            sessions.set(sessionKey, {
              ...sessions.get(sessionKey)!,
              x: e.currentTarget.scrollLeft,
              y: e.currentTarget.scrollTop,
            })
          }
        }}
      >
        {!ready ? (
          <p role="status">{t('loadingRecords')}</p>
        ) : !filtered ? (
          <p role="alert">{t('cannotRead')}</p>
        ) : (
          <>
            <table style={{ width: totalWidth }}>
              <thead>
                <tr>
                  {columns.map((col, i) => (
                    <th
                      key={col.field}
                      scope="col"
                      {...dragging(col)}
                      tabIndex={0}
                      onContextMenu={(event) => {
                        event.preventDefault()
                        open(col.field)
                      }}
                      onKeyDown={(event) => {
                        if (
                          event.key === 'ContextMenu' ||
                          (event.shiftKey && event.key === 'F10')
                        ) {
                          event.preventDefault()
                          open(col.field)
                        }
                      }}
                      style={styles[i]}
                      data-side={col.side}
                      aria-sort={
                        col.field === 'record' && state.sort === 'number'
                          ? state.descending
                            ? 'descending'
                            : 'ascending'
                          : undefined
                      }
                    >
                      {col.field === 'record' ? (
                        <button onClick={() => sort('number')}>
                          {t('progressTable.record')}{' '}
                          {state.sort === 'number' ? (state.descending ? '↓' : '↑') : ''}
                        </button>
                      ) : (
                        t(`progressTable.${col.field}`)
                      )}
                      {handle(col)}
                    </th>
                  ))}
                </tr>
              </thead>
              {filtered.map(({ project, visible, count }) => (
                <tbody key={project.projectId}>
                  {all && (
                    <tr>
                      <th scope="rowgroup" colSpan={columns.length}>
                        <span>
                          {project.label} · {project.path} ·{' '}
                          {count === 1 ? t('oneRecord') : t('recordCount', { count })}
                        </span>
                      </th>
                    </tr>
                  )}
                  {visible.map(({ record, text, pin, active }) => (
                    <tr
                      key={record.recordRef}
                      data-selected={!!record.uuid && session.selected === record.uuid}
                    >
                      {columns.map((col, i) => (
                        <td
                          data-field={col.field}
                          key={col.field}
                          style={styles[i]}
                          data-side={col.side}
                        >
                          {col.field === 'pin' ? (
                            <TogglePin source={source} pin={pin} active={active} />
                          ) : col.field === 'record' ? (
                            <button
                              className="progress-open"
                              onClick={() => {
                                sessions.set(sessionKey, {
                                  ...sessions.get(sessionKey)!,
                                  selected: record.uuid,
                                })
                                onOpen(project.projectId, record)
                              }}
                            >
                              <Highlight value={text.record} query={query} />
                            </button>
                          ) : (
                            <>
                              <Highlight value={text[col.field] || '—'} query={query} />
                              {col.field === 'delivery' &&
                                record.work?.deliveryLinks.map((link) => (
                                  <button
                                    className="progress-open"
                                    key={link.start}
                                    onClick={() =>
                                      onOpen(
                                        project.projectId,
                                        record,
                                        link.fragment
                                          ? 'heading:' + link.fragment
                                          : 'citation:' + link.start,
                                      )
                                    }
                                  >
                                    {link.label}
                                  </button>
                                ))}
                            </>
                          )}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              ))}
            </table>
            {!total && !all && <p role="status">{t('noRecords')}</p>}
            {unavailable.map((pin) => (
              <p key={pin.uuid}>
                {pin.projectId} · {pin.number} · {t('progressTable.unavailable')}{' '}
                <TogglePin pin={pin} active source={source} />
              </p>
            ))}
          </>
        )}
      </div>
    </section>
  )
}
