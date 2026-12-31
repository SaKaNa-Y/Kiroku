import type { InboxOutcome } from '../../../shared/inbox'
import type { Entry, LocalAction, RecordInbox, Row, TimeChoice } from './model'
import { entryKey } from './model'
import type { Send } from './useFeed'

export type Command = LocalAction | 'unsubscribe' | 'displayed'
export interface Plan {
  action: Command
  targets: Entry[]
  rows: number
  time?: TimeChoice
  extended?: boolean
  advance?: boolean
}

export function eligible(action: Command, entry: Entry, manual: boolean) {
  const { item } = entry
  if (entry.source === 'records' && entry.item.unavailable) return action === 'clear'
  if (entry.item.detached) return action === 'unsave'
  const writable = entry.source === 'records' || (manual && !entry.item.unknown)
  switch (action) {
    case 'done':
      return !item.done && writable
    case 'read':
      return !item.done && item.unread && writable
    case 'unread':
      return !item.unread && entry.source === 'records'
    case 'restore':
      return item.done && entry.source === 'records'
    case 'snooze':
      return !item.done
    case 'clear':
      return !!item.remindAt
    case 'save':
      return !item.saved
    case 'unsave':
      return !!item.saved
    case 'unsubscribe':
      return (
        entry.source === 'github' &&
        !item.done &&
        writable &&
        !entry.item.unsubscribed &&
        (entry.item.kind === 'PullRequest' || entry.item.kind === 'Issue')
      )
    case 'displayed':
      return !item.done && entry.source === 'github'
  }
}

export function plan(
  action: Command,
  rows: Row[],
  manual: boolean,
  source?: Entry['source'],
): Plan {
  const targets: Entry[] = []
  let count = 0
  for (const row of rows) {
    const chosen = row.entries.filter(
      (entry) => (!source || source === entry.source) && eligible(action, entry, manual),
    )
    if (!chosen.length) continue
    count++
    targets.push(...chosen)
  }
  return { action, targets, rows: count }
}

export interface Report {
  plan: Plan
  succeeded: number
  failed: Entry[]
  unknown: Entry[]
}

async function apply(
  { action, time }: Plan,
  entry: Entry,
  send: Send,
  records?: RecordInbox,
  ticket?: string,
): Promise<InboxOutcome> {
  const { id, updatedAt } = entry.item
  if (entry.source === 'records') {
    if (!records || action === 'unsubscribe' || action === 'displayed') return 'stale'
    return (await records.change(id, action, time?.until, time?.morning)) ? 'ok' : 'failed'
  }
  const key = { id, updatedAt, activity: entry.item.activity }
  if (action === 'restore' || action === 'unread') return 'stale'
  if (action === 'snooze')
    return time ? (await send({ kind: 'snooze', ...key, ...time })).outcome : 'stale'
  if (action === 'unsubscribe')
    return (await send({ kind: 'unsubscribe', ...key, confirmed: true, ticket })).outcome
  return (await send({ kind: 'action', action, ...key, ticket })).outcome
}

export async function perform(
  task: Plan,
  send: Send,
  present: () => Entry[] | undefined,
  records?: RecordInbox,
) {
  const report: Report = { plan: task, succeeded: 0, failed: [], unknown: [] }
  const { action } = task
  const targets = task.targets.flatMap(({ source, item }) =>
    source === 'github'
      ? [{ id: item.id, activity: item.activity, updatedAt: item.updatedAt }]
      : [],
  )
  const batch =
    targets.length > 1 && (action === 'done' || action === 'read' || action === 'unsubscribe')
  let ticket: string | undefined
  if (batch && present()) {
    const grant = await send({ kind: 'batch', action, confirmed: true, targets }).catch(
      () => undefined,
    )
    if (grant?.outcome === 'ok') ticket = grant.ticket
  }
  for (const target of task.targets) {
    const live = present()
    if (!live) break
    if (
      (target.source === 'github' && batch && !ticket) ||
      !live.some((entry) => entryKey(entry) === entryKey(target))
    ) {
      report.failed.push(target)
      continue
    }
    const outcome = await apply(task, target, send, records, ticket).catch(() => 'unknown' as const)
    if (outcome === 'ok') report.succeeded++
    else if (outcome === 'unknown') report.unknown.push(target)
    else report.failed.push(target)
  }
  return report
}
