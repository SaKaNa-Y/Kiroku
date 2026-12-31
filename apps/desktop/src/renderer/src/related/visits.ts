import type { Level } from '../recap/context'

// Readers in the same frame share an order, including embedded readers.
// The main process uses its own permission checks for every request.
let sequence = 0
export function nextRead() {
  return ++sequence
}

// A visit stores a position, never the title, body or prior authorization.
interface Position {
  top: number
  anchor?: string
  reply?: { id: string; level?: Level }
}
export interface Visits {
  items: { id: string; record?: string; position?: Position }[]
  index: number
  missingRecord?: boolean
}
export interface Move {
  record?: string
  from: Position
  to: number | 'link'
}
export const initialVisits: Visits = { items: [], index: 0 }

export function dropRecord(old: Visits, selection: string): Visits {
  const { index, items } = old
  if (!index || items[index]?.record !== selection) return old
  return { items: items.filter((_, i) => i !== index), index: index - 1, missingRecord: true }
}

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
