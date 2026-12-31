import { classify, type RuleSettings, type InboxThread } from '../../../shared/inbox'
import { groups, type Entry, type Filter, type InboxProps, type RecordInbox } from './model'

export function decision(
  item: InboxThread,
  settings: RuleSettings,
  now: number,
  hasDraft?: InboxProps['hasDraft'],
) {
  if (hasDraft?.(item)) {
    return classify(
      {
        ...item,
        signals: { ...item.signals, at: now, hasDraft: true, facts: item.signals?.facts ?? {} },
      },
      settings,
      now,
    )
  }
  return classify(item, settings, now)
}

export function explainable(match: ReturnType<typeof decision>) {
  return !!(
    match.winner ||
    match.caution ||
    match.reasons.includes('major') ||
    match.reasons.includes('security')
  )
}

export function layout(
  items: Entry[],
  filter: Filter,
  now: number,
  records?: RecordInbox,
  settings?: RuleSettings,
  expanded = false,
  hasDraft?: InboxProps['hasDraft'],
  retries?: Map<string, string>,
) {
  const sections = groups(items, filter, now, records, retries)
  const labels = new Map<string, ReturnType<typeof decision>>()
  const folded = new Set<string>()
  let unread = 0
  if (settings?.enabled && (filter.view === 'all' || filter.view === 'unread')) {
    for (const group of sections)
      for (const row of group.rows)
        for (const entry of row.entries) {
          if (entry.source !== 'github') continue
          const item = entry.item
          const match = decision(item, settings, now, hasDraft)
          if (explainable(match)) labels.set(item.id, match)
          if (!match.winner) continue
          if (match.blocked || match.winner.effect !== 'fold') continue
          folded.add(item.id)
          if (item.unread) unread++
        }
  }
  // Regroup from the remaining sources, so a folded part cannot determine the
  // row title, its date, a bulk selector or a keyboard destination.
  const visible =
    expanded || !folded.size
      ? sections
      : groups(
          items.filter((entry) => entry.source !== 'github' || !folded.has(entry.item.id)),
          filter,
          now,
          records,
        )
  return { sections: visible, folded: folded.size, unread, labels }
}
