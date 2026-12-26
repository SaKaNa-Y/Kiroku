const defaults = {
  record: 200,
  progress: 150,
  verification: 160,
  next: 260,
  pin: 48,
  delivery: 160,
}
export type Field = keyof typeof defaults
type Side = 'left' | 'right' | 'center'
export type Column = { field: Field; width: number; hidden: boolean; side: Side }
export const initialColumns: Column[] = (Object.keys(defaults) as Field[]).map((field) => ({
  field,
  width: defaults[field],
  hidden: field === 'delivery',
  side: field === 'record' ? 'left' : 'center',
}))

export function effectiveColumns(layout: Column[], width: number) {
  const columns = layout.filter((c) => !c.hidden)
  if (columns.reduce((sum, c) => sum + c.width, 0) <= width) return columns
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
  return columns.map((c) => (suspended.has(c) ? { ...c, side: 'center' as const } : c))
}

export function changeColumn(
  layout: Column[],
  field: Field,
  changes: Partial<Omit<Column, 'field'>>,
) {
  return layout.map((c) => (c.field === field ? { ...c, ...changes } : c))
}

export function reposition(layout: Column[], field: Field, target: Field, after: boolean) {
  if (target === field) return layout
  const moved = layout.find((c) => c.field === field)!
  const rest = layout.filter((c) => c.field !== field)
  const i = rest.findIndex((c) => c.field === target)
  rest.splice(i + Number(after), 0, { ...moved, side: rest[i].side })
  return rest
}

export function freeze(layout: Column[], field: Field, side: Side) {
  const moved = layout.find((c) => c.field === field)!
  if (moved.side === side) return layout
  const rest = layout.filter((c) => c.field !== field)
  const index =
    side === 'left' || (side === 'center' && moved.side === 'left')
      ? rest.filter((c) => c.side === 'left').length
      : rest.filter((c) => c.side !== 'right').length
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
  const sides = ['left', 'center', 'right']
  if (
    !Array.isArray(data) ||
    data.length !== initialColumns.length ||
    !initialColumns.every(({ field }) => data.some((c) => c.field === field)) ||
    !data.every(
      (c, i) =>
        Number.isFinite(c.width) &&
        (c.field === 'pin' ? c.width === defaults.pin : c.width >= 96 && c.width <= 900) &&
        typeof c.hidden === 'boolean' &&
        !(c.hidden && c.field === 'record') &&
        sides.includes(c.side) &&
        (!i || sides.indexOf(c.side) >= sides.indexOf(data[i - 1].side)),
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
  for (const [i, c] of before.entries()) {
    if (
      c.side === 'center' &&
      after[i].side === 'center' &&
      offset >= x + old.left &&
      offset + c.width <= x + old.right &&
      c.width <= now.right - now.left &&
      c.width > best
    ) {
      best = c.width
      result = Math.max(offset + c.width - now.right, Math.min(x, offset - now.left))
    }
    offset += c.width
  }
  return result
}
