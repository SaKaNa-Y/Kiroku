import type { Level } from '../recap/context'

// A visit stores a position, never the title, body or prior authorization.
interface Position {
  top: number
  anchor?: string
  reply?: { id: string; level?: Level }
}
export interface Visits {
  items: { id: string; record?: string; position?: Position }[]
  index: number
}
export interface Move {
  record?: string
  from: Position
  to: number | 'link'
}
export const initialVisits: Visits = { items: [], index: 0 }

export function arrive(old: Visits, id: string, move?: Move): Visits {
  if (!move || !old.items.length) {
    if (old.items[old.index]?.id === id) return old
    return { items: [{ id }], index: 0 }
  }
  const items = old.items.slice()
  items[old.index] = { ...items[old.index], position: move.from }
  if (move.to !== 'link') {
    if (items[move.to]?.id !== id) return { items: [{ id }], index: 0 }
    return { items, index: move.to }
  }
  const { record } = move
  items.splice(old.index + 1, items.length, {
    id,
    ...(record && { record }),
  })
  // Retain the original conversation even across a long chain of links.
  if (items.length > 100) items.splice(1, items.length - 100)
  return { items, index: items.length - 1 }
}
