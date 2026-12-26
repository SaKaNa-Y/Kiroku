import { isDay, type RecordFacts } from '@kiroku/records'
import { projectReading } from './reading'
import { actionGroups } from './outline'
import { progressFor, conflicts } from './progress'

export function workSummary(record: RecordFacts) {
  const reading = projectReading(record)
  const { currentBuild, cases } = reading
  const { now, waiting } = actionGroups(reading.nextActions, record.directory === 'archive')
  const build = reading.builds.find((b) => b.id === currentBuild)
  let verification = '—'
  if (build && cases.length) {
    const { passed, reused } = progressFor(cases, build.id)
    verification = `${passed + reused}/${cases.length} · ${build.label}`
  }
  if (!build && cases.length) {
    const observed = reading.builds.filter((b) =>
      cases.some((c) => c.attempts.some((a) => a.build === b.id)),
    )
    if (observed.length)
      verification = observed
        .map((b) => {
          const { passed, reused } = progressFor(cases, b.id)
          return `${passed + reused}/${cases.length} · ${b.label}`
        })
        .join(' · ')
  }
  const [state, level] = record.priority?.values ?? []
  const date = record.headings
    .filter((h) => h.depth === 2 && isDay(h.text))
    .map((h) => h.text)
    .sort()
    .at(-1)
  const attention = [
    ...record.decisions
      .filter((d) => d.effective && d.choice === 'pending')
      .map((d) => ({ text: d.description ?? '', line: d.at.line })),
    ...cases.filter((c) => c.reviewHold || conflicts(c.attempts, currentBuild)),
  ].filter((item) => item.text)
  return {
    date,
    priority:
      level && (state === 'chosen' || state === 'suggested') && record.priority?.values.length === 2
        ? { level, chosen: state === 'chosen' }
        : undefined,
    now: now.map((a) => a.text),
    waiting: waiting.map((a) => a.text),
    attention: attention.map((item) => item.text),
    lines: {
      actions: now.map((item) => item.line),
      attention: attention.map((item) => item.line),
      waiting: waiting.map((item) => item.line),
    },
    progress: record.work?.description || reading.assessment?.text || '',
    ...(!cases.length
      ? { unknown: 'cases' as const }
      : !build
        ? { unknown: 'target' as const }
        : {}),
    verification,
    deliveryLinks: record.deliveries.flatMap((d) =>
      d.links.map((link) => ({
        label: link.label,
        start: link.at.start,
        fragment: link.url.startsWith('#') ? link.url.slice(1) : undefined,
      })),
    ),
    delivery: reading.implementation.map((i) => i.text).join(' · '),
  }
}
