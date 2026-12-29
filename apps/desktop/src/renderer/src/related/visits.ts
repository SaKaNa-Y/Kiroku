import type { Level } from '../recap/context'

// A visit stores a position, never the title, body or prior authorization.
interface Position {
  top: number
  anchor?: string
  reply?: { id: string; level?: Level }
}
export interface Visits {
  items: { id: string; position?: Position }[]
  index: number
}
export interface Move {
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
  items[old.index] = { id: items[old.index].id, position: move.from }
  if (move.to !== 'link') {
    if (items[move.to]?.id !== id) return { items: [{ id }], index: 0 }
    return { items, index: move.to }
  }
  items.splice(old.index + 1, items.length, { id })
  // Retain the original conversation even across a long chain of links.
  if (items.length > 100) items.splice(1, items.length - 100)
  return { items, index: items.length - 1 }
}
