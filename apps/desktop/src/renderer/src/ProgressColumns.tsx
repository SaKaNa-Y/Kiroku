import type { DragEvent, RefObject } from 'react'
import { useRef, useState } from 'react'
import { Popover } from '@base-ui/react/popover'
import { useTranslation } from 'react-i18next'
import {
  baseLayoutKey,
  changeColumn,
  defaults,
  fits,
  freeze,
  initialColumns,
  readLayout,
  reposition,
  type Column,
  type Field,
  type Side,
} from './progressLayout'

function load(key: string, all: boolean) {
  try {
    return { columns: readLayout(key, all), error: false }
  } catch {
    return { columns: initialColumns, error: true }
  }
}

export function useColumns(
  source: string,
  projectId: string | undefined,
  width: number,
  scroller: RefObject<HTMLDivElement | null>,
) {
  const { t } = useTranslation()
  const all = projectId === undefined
  const key = all
    ? 'kiroku.layout.v1.all'
    : 'kiroku.layout.v1.' + JSON.stringify([source, projectId])
  const [saved, update] = useState(() => load(key, all))
  const columns = saved.columns
  const [menu, setMenu] = useState(false)
  const [edit, setEdit] = useState<Field>()
  const [drag, begin] = useState<Field>()
  const [marker, mark] = useState<{ field: Field; after: boolean; side: Side }>()
  const resize = useRef<{ field: Field; start: number; width: number } | undefined>(undefined)
  const [preview, setPreview] = useState<Column[]>()
  const active = columns.find((c) => c.field === edit)
  function save(next: Column[], target = key) {
    try {
      localStorage.setItem(target, JSON.stringify(next))
      update({ columns: next, error: false })
    } catch {
      update({ columns: next, error: true })
    }
  }
  function reset() {
    try {
      localStorage.removeItem(key)
      update(load(key, all))
    } catch {
      update({ columns, error: true })
    }
  }
  function setWidth(field: Field, w: number) {
    save(changeColumn(columns, field, { width: Math.max(96, Math.min(900, Math.round(w))) }))
  }
  function fit(field: Field) {
    const table = scroller.current
    const context = document.createElement('canvas').getContext('2d')
    if (!table || !context) return
    let max = 96
    for (const element of table.querySelectorAll<HTMLElement>('[data-field="' + field + '"]')) {
      const style = getComputedStyle(element)
      context.font = style.fontWeight + ' ' + style.fontSize + ' ' + style.fontFamily
      for (const line of element.innerText.split('\n'))
        max = Math.max(max, Math.ceil(context.measureText(line).width) + 36)
    }
    setWidth(field, max)
  }
  function canMove(next: Column[], field: Field) {
    const side = next.find((c) => c.field === field)?.side
    return (
      side === 'center' ||
      side === columns.find((c) => c.field === field)?.side ||
      fits(next, width)
    )
  }
  function apply(next: Column[], field: Field) {
    if (!canMove(next, field)) return
    save(next)
    requestAnimationFrame(() => {
      const pane = scroller.current
      const cell = pane?.querySelector<HTMLElement>('thead [data-field="' + field + '"]')
      if (!pane || !cell || cell.dataset.side !== 'center') return
      const bounds = pane.getBoundingClientRect()
      const box = cell.getBoundingClientRect()
      const edges = (side: Side) =>
        Array.from(pane.querySelectorAll<HTMLElement>('thead [data-side="' + side + '"]')).reduce(
          (sum, c) => sum + c.offsetWidth,
          0,
        )
      const left = bounds.left + edges('left')
      const right = bounds.right - edges('right')
      if (box.left < left) pane.scrollLeft += box.left - left
      else if (box.right > right) pane.scrollLeft += box.right - right
    })
  }
  function clearDrag() {
    begin(undefined)
    mark(undefined)
  }
  function dragging(column: Column) {
    function proposed(event: DragEvent<HTMLElement>) {
      if (!drag || drag === column.field) return
      const box = event.currentTarget.getBoundingClientRect()
      const after = event.currentTarget.matches('.progress-option')
        ? event.clientY > box.top + box.height / 2
        : event.clientX > box.left + box.width / 2
      const next = reposition(columns, drag, column.field, after)
      if (!canMove(next, drag)) return
      event.preventDefault()
      return { next, after }
    }
    return {
      draggable: true,
      'data-field': column.field,
      'data-drop': marker?.field === column.field ? (marker.after ? 'after' : 'before') : undefined,
      'data-action': marker?.field === column.field ? t(`progressTable.${marker.side}`) : undefined,
      onDragStart(event: DragEvent<HTMLElement>) {
        event.dataTransfer.effectAllowed = 'move'
        event.dataTransfer.setData('text/plain', column.field)
        begin(column.field)
      },
      onDragOver(event: DragEvent<HTMLElement>) {
        const value = proposed(event)
        mark(value ? { field: column.field, after: value.after, side: column.side } : undefined)
      },
      onDragLeave() {
        mark(undefined)
      },
      onDragEnd: clearDrag,
      onDrop(event: DragEvent<HTMLElement>) {
        const value = proposed(event)
        if (value && drag) apply(value.next, drag)
        clearDrag()
      },
    }
  }
  function handle(column: Column) {
    if (column.field === 'pin') return null
    return (
      <button
        type="button"
        className="progress-resize"
        aria-label={t('progressTable.resize', { name: t(`progressTable.${column.field}`) })}
        onPointerDown={(event) => {
          if (event.button !== 0) return
          event.preventDefault()
          event.currentTarget.setPointerCapture(event.pointerId)
          resize.current = { field: column.field, start: event.clientX, width: column.width }
        }}
        onPointerMove={(event) => {
          const origin = resize.current
          if (!origin || origin.field !== column.field) return
          const delta = (event.clientX - origin.start) * (column.side === 'right' ? -1 : 1)
          setPreview(
            changeColumn(columns, column.field, {
              width: Math.max(96, Math.min(900, Math.round(origin.width + delta))),
            }),
          )
        }}
        onPointerUp={() => {
          if (preview) save(preview)
          resize.current = undefined
          setPreview(undefined)
        }}
        onLostPointerCapture={() => {
          resize.current = undefined
          setPreview(undefined)
        }}
        onDoubleClick={() => fit(column.field)}
        onKeyDown={(event) => {
          if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
            event.preventDefault()
            setWidth(column.field, column.width + (event.key === 'ArrowLeft' ? -10 : 10))
          } else if (event.key === 'Enter') fit(column.field)
        }}
      />
    )
  }
  function open(field: Field) {
    setEdit(field)
    setMenu(true)
  }
  const label = t('progressTable.columns')
  const controls = (
    <Popover.Root
      open={menu}
      onOpenChange={(value) => {
        setMenu(value)
        setEdit(undefined)
      }}
    >
      <Popover.Trigger>{label}</Popover.Trigger>
      <Popover.Portal>
        <Popover.Positioner align="end" sideOffset={5}>
          <Popover.Popup className="progress-menu progress-columns" aria-label={label}>
            {columns.map((col, i) => (
              <div key={col.field} className="progress-option" {...dragging(col)}>
                <span className="icon i-lucide-grip-vertical" aria-hidden />
                <label>
                  <input
                    type="checkbox"
                    checked={!col.hidden}
                    disabled={col.field === 'record'}
                    onChange={() => save(changeColumn(columns, col.field, { hidden: !col.hidden }))}
                  />
                  {t(`progressTable.${col.field}`)}
                  {col.field === 'record' && ' · ' + t('progressTable.required')}
                </label>
                {[-1, 1].map((offset) => {
                  const target = columns[i + offset]
                  const next = target && reposition(columns, col.field, target.field, offset > 0)
                  return (
                    <button
                      key={offset}
                      disabled={!next || !canMove(next, col.field)}
                      aria-label={t(offset < 0 ? 'progressTable.earlier' : 'progressTable.later', {
                        name: t(`progressTable.${col.field}`),
                      })}
                      onClick={() => apply(next, col.field)}
                    >
                      {offset < 0 ? '↑' : '↓'}
                    </button>
                  )
                })}
                <button
                  aria-label={t(`progressTable.${col.field}`)}
                  aria-expanded={edit === col.field}
                  onClick={() => setEdit(edit === col.field ? undefined : col.field)}
                >
                  …
                </button>
              </div>
            ))}
            {active && (
              <fieldset>
                <legend>{t(`progressTable.${active.field}`)}</legend>
                {(['left', 'center', 'right'] as const).map((side) => {
                  const next = freeze(columns, active.field, side)
                  const disabled = !canMove(next, active.field)
                  return (
                    <button
                      key={side}
                      disabled={disabled}
                      title={disabled ? t('progressTable.room') : undefined}
                      aria-pressed={active.side === side}
                      onClick={() => apply(next, active.field)}
                    >
                      {t(`progressTable.${side}`)}
                    </button>
                  )
                })}
                {(['left', 'right'] as const).some(
                  (side) => !canMove(freeze(columns, active.field, side), active.field),
                ) && <p>{t('progressTable.room')}</p>}
                {active.field !== 'pin' && (
                  <div>
                    <input
                      type="number"
                      aria-label={t('progressTable.width')}
                      min={96}
                      max={900}
                      key={active.field + active.width}
                      defaultValue={active.width}
                      onKeyDown={(event) => {
                        if (event.key === 'Enter') event.currentTarget.blur()
                      }}
                      onBlur={(event) => {
                        const input = event.currentTarget
                        const next = Math.max(
                          96,
                          Math.min(900, Math.round(input.valueAsNumber || active.width)),
                        )
                        input.value = String(next)
                        if (active.width !== next) setWidth(active.field, next)
                      }}
                    />
                    <button onClick={() => fit(active.field)} disabled={active.hidden}>
                      {t('progressTable.fit')}
                    </button>
                    <button onClick={() => setWidth(active.field, defaults[active.field])}>
                      {t('progressTable.restore')}
                    </button>
                  </div>
                )}
              </fieldset>
            )}
            {!all && (
              <button onClick={() => save(columns, baseLayoutKey)}>
                {t('progressTable.default')}
              </button>
            )}
            <button onClick={reset}>{t('progressTable.reset')}</button>
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  )
  return { layout: preview ?? columns, dragging, controls, open, handle, error: saved.error }
}
