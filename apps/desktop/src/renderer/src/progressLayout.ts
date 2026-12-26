export const defaults = {
  record: 200,
  progress: 150,
  verification: 160,
  next: 260,
  pin: 48,
  delivery: 160,
}
export type Field = keyof typeof defaults
export type Side = 'left' | 'right' | 'center'
export type Column = { field: Field; width: number; hidden: boolean; side: Side }
export const initialColumns: Column[] = (Object.keys(defaults) as Field[]).map((field) => ({
  field,
  width: defaults[field],
  hidden: field === 'delivery',
  side: field === 'record' ? 'left' : 'center',
}))

const sides: Side[] = ['left', 'center', 'right']

// A drop beside a suspended column can interleave saved sides. Group only
// the active freezes so the scrolling area keeps the reader's drop order.
function bySide(columns: Column[]) {
  return columns.sort((a, b) => sides.indexOf(a.side) - sides.indexOf(b.side))
}

export function resizeFrom(column: Column, start: number) {
  const direction = column.side === 'right' ? -1 : 1
  return (x: number) =>
    Math.max(96, Math.min(900, Math.round(column.width + (x - start) * direction)))
}

export function effectiveColumns(layout: Column[], width: number, includeHidden = false) {
  const columns = layout.filter((c) => !c.hidden)
  const items = includeHidden ? [...layout] : columns
  if (columns.reduce((sum, c) => sum + c.width, 0) <= width) return bySide(items)
  const left = columns.filter((c) => c.side === 'left')
  const right = columns.filter((c) => c.side === 'right')
  let free = width - [...left, ...right].reduce((sum, c) => sum + c.width, 0)
  const suspended = new Set<Column>()
  while (free < defaults.next && (left.length || right.length)) {
    const dropRight =
      !left.length ||
      (right.length &&
        (left.at(-1)?.field === 'record' ||
          (right[0].field !== 'record' && right.length >= left.length)))
    const column = (dropRight ? right.shift() : left.pop())!
    free += column.width
    suspended.add(column)
  }
  return bySide(items.map((c) => (suspended.has(c) ? { ...c, side: 'center' as const } : c)))
}

export function changeColumn(
  layout: Column[],
  field: Field,
  changes: Partial<Omit<Column, 'field'>>,
) {
  return layout.map((c) => (c.field === field ? { ...c, ...changes } : c))
}

export function reposition(layout: Column[], field: Field, target: Column, after: boolean) {
  if (target.field === field) return layout
  const moved = layout.find((c) => c.field === field)!
  const rest = layout.filter((c) => c.field !== field)
  const i = rest.findIndex((c) => c.field === target.field)
  rest.splice(i + Number(after), 0, { ...moved, side: target.side })
  return rest
}

export function freeze(layout: Column[], field: Field, side: Side) {
  const moved = layout.find((c) => c.field === field)!
  if (moved.side === side) return layout
  const rest = layout.filter((c) => c.field !== field)
  const right = rest.findIndex((c) => c.side === 'right')
  const index =
    side === 'left' || (side === 'center' && moved.side === 'left')
      ? rest.findLastIndex((c) => c.side === 'left') + 1
      : right < 0
        ? rest.length
        : right
  rest.splice(index, 0, { ...moved, side })
  return rest
}

export function fits(layout: Column[], width: number) {
  return effectiveColumns(layout, width).every(
    (col) => col.side === layout.find((c) => c.field === col.field)?.side,
  )
}

export const baseLayoutKey = 'kiroku.layout.v1.default'

export function readLayout(key: string, isAll: boolean) {
  const raw = localStorage.getItem(key) ?? (!isAll ? localStorage.getItem(baseLayoutKey) : null)
  if (!raw) return initialColumns
  const data: Column[] = JSON.parse(raw)
  if (
    !Array.isArray(data) ||
    data.length !== initialColumns.length ||
    !initialColumns.every(({ field }) => data.some((c) => c.field === field)) ||
    !data.every(
      (c) =>
        Number.isFinite(c.width) &&
        (c.field === 'pin' ? c.width === defaults.pin : c.width >= 96 && c.width <= 900) &&
        typeof c.hidden === 'boolean' &&
        !(c.hidden && c.field === 'record') &&
        sides.includes(c.side),
    )
  ) {
    throw new Error('Unsupported progress layout')
  }
  return data
}

// Prefer the widest fully readable passage when a narrower pane releases a freeze.
export function readingOffset(layout: Column[], oldWidth: number, width: number, x: number) {
  const before = effectiveColumns(layout, oldWidth)
  const after = effectiveColumns(layout, width)
  function edges(columns: Column[], size: number) {
    const sum = (side: Side) =>
      columns.filter((c) => c.side === side).reduce((n, c) => n + c.width, 0)
    return { left: sum('left'), right: size - sum('right') }
  }
  const old = edges(before, oldWidth)
  const now = edges(after, width)
  let offset = 0
  let best = 0
  let result = x
  for (const c of before) {
    const index = after.findIndex((item) => item.field === c.field)
    if (
      c.side === 'center' &&
      after[index].side === 'center' &&
      offset >= x + old.left &&
      offset + c.width <= x + old.right &&
      c.width <= now.right - now.left &&
      c.width > best
    ) {
      best = c.width
      const start = after.slice(0, index).reduce((sum, item) => sum + item.width, 0)
      result = Math.max(start + c.width - now.right, Math.min(x, start - now.left))
    }
    offset += c.width
  }
  return result
}
