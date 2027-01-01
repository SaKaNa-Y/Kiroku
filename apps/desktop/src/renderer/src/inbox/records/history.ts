import * as z from 'zod/mini'
import { reminderTime } from '../../../../shared/inbox'
import type { LocalAction, RecordNotice } from '../model'
import type { Destination } from './facts'

const instant = z.int().check(z.minimum(0), z.maximum(8640000000000000))
const event = z.strictObject({
  id: z.uuidv4(),
  group: z.uuidv4(),
  uuid: z.string(),
  kind: z.enum(['decision', 'hold', 'conflict', 'ready', 'closed']),
  anchor: z.string(),
  requiresSync: z.optional(z.boolean()),
  link: z.optional(z.string()),
  at: instant,
  unread: z.boolean(),
  saved: z.optional(z.boolean()),
  expires: z.optional(instant),
  detached: z.optional(z.boolean()),
  remindAt: z.optional(instant),
  morning: z.optional(z.iso.date()),
})
const schema = z.strictObject({
  states: z.record(z.string(), z.enum(['active', 'open', 'closed', 'merged'])),
  events: z.array(event),
})

export type Notice = z.infer<typeof event>
export type History = z.infer<typeof schema>

export function resolve(targets: Map<string, Destination>, notice: Notice) {
  const target = targets.get(notice.uuid)
  if (!target) return
  const fact = target.facts.get(notice.anchor)
  // Sync-derived destinations require a currently authorized observation.
  // Never substitute a different pull request after an instruction changes.
  if (notice.requiresSync && !fact?.observed) return
  if (notice.link && (!fact?.state || fact.link?.url !== notice.link)) return
  return { target, fact }
}

// A reader can clear their own reminder while the destination is unavailable.
// Never reuse the private title, PR identifier, grouping or saved link.
export function unavailableReminder(
  notice: Notice,
  title: string,
  description: string,
): RecordNotice | undefined {
  if (!notice.remindAt || notice.detached || notice.expires) return
  return {
    id: notice.id,
    title,
    description,
    unavailable: true,
    updatedAt: new Date(notice.at).toISOString(),
    unread: notice.unread,
    done: false,
    remindAt: notice.remindAt,
    morning: notice.morning,
  }
}

// Link only retained, currently accessible observations of this exact
// condition. Newest first, including when a clock gives them the same time.
export function relatedNotices(visible: Notice[]) {
  const series = new Map<string, string[]>()
  const links = new Map<string, { latest?: string; previous?: string }>()
  for (const notice of visible) {
    if (notice.detached) continue
    const key = JSON.stringify([notice.uuid, notice.anchor, notice.kind, notice.link])
    const ids = series.get(key) ?? []
    ids.push(notice.id)
    series.set(key, ids)
  }
  for (const ids of series.values()) {
    if (ids.length < 2) continue
    ids.forEach((id, i) =>
      links.set(id, { previous: ids[i + 1], latest: i > 0 ? ids[0] : undefined }),
    )
  }
  return links
}

export function storageKey(source: string) {
  return 'kiroku.record-inbox.v1.' + JSON.stringify(source)
}

export function readHistory(key: string) {
  try {
    const saved = localStorage.getItem(key)
    return saved === null ? null : schema.parse(JSON.parse(saved))
  } catch {
    // A failed read is not a first import. Never overwrite unknown history.
    return undefined
  }
}

export function writeHistory(key: string, history: History) {
  try {
    localStorage.setItem(key, JSON.stringify(history))
    return true
  } catch {
    return false
  }
}

// Keep just the destination identifiers and the last observed conditions.
// Always resolve current titles, text and recordRefs from the authorized view.
export function refresh(
  before: History | null,
  targets: Map<string, Destination>,
  now: number,
): History {
  const states = { ...before?.states }
  const arrivals: Notice[] = []
  for (const [uuid, target] of targets) {
    if (target.record.lifecycle !== 'active') continue
    let group: string | undefined
    for (const [anchor, fact] of target.facts) {
      const { kind, state } = fact
      if (!state) continue
      const key = uuid + '/' + anchor
      const previous = before?.states[key]
      if (state === 'inactive') delete states[key]
      else states[key] = state
      if (!before || state === previous) continue
      if (state !== 'active' && !(state === 'closed' && previous === 'open')) continue
      const url = fact.link?.url
      // A hold lifting after a known merge makes the step available,
      // but cannot attribute that change to the old merge.
      const direct = url && before.states[key + '/' + url] !== 'merged' ? url : undefined
      group ??= crypto.randomUUID()
      arrivals.push({
        uuid,
        anchor,
        kind,
        link: direct,
        requiresSync: fact.requiresSync,
        at: now,
        id: crypto.randomUUID(),
        group,
        unread: true,
      })
    }
  }
  return expire({ states, events: [...arrivals, ...(before?.events ?? [])] }, now)
}

// Three calendar months, clamping the last days of a long month.
function expiry(now: number) {
  const day = new Date(now)
  const last = new Date(day.getFullYear(), day.getMonth() + 4, 0)
  last.setDate(Math.min(day.getDate(), last.getDate()))
  return last.getTime()
}

export function expire(history: History, now: number): History {
  const events = history.events.flatMap((item) => {
    if (!item.expires || item.expires > now) return [item]
    if (!item.saved) return []
    return [{ ...item, unread: false, detached: true, expires: undefined }]
  })
  return { ...history, events }
}

export function update(
  history: History,
  id: string,
  action: LocalAction | 'displayed',
  now: number,
  until?: number,
  morning?: string,
): History | undefined {
  const item = history.events.find((e) => e.id === id)
  if (!item || (item.expires && item.expires <= now)) return
  if (item.detached) {
    if (action !== 'unsave') return
    return { ...history, events: history.events.filter((e) => e !== item) }
  }
  const next = { ...item }
  const clear = () => {
    delete next.remindAt
    delete next.morning
  }
  switch (action) {
    case 'read':
    case 'unread':
      next.unread = action === 'unread'
      break
    case 'displayed':
      next.unread = false
      if ((reminderTime(next) ?? Infinity) <= now) clear()
      break
    case 'done':
      next.expires ??= expiry(now)
      clear()
      break
    case 'restore':
      delete next.expires
      break
    case 'save':
    case 'unsave':
      next.saved = action === 'save'
      break
    case 'snooze':
      if (item.expires || !until || !instant.safeParse(until).success || until <= now) return
      if (
        morning !== undefined &&
        (!z.iso.date().safeParse(morning).success || reminderTime({ morning }) !== until)
      )
        return
      next.remindAt = until
      next.morning = morning
      break
    case 'clear':
      clear()
      break
  }
  return { ...history, events: history.events.map((e) => (e === item ? next : e)) }
}
