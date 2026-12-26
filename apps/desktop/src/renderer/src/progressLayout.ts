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
