import type { RecordFacts } from './facts'
import { isDay } from './fields'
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
  const [state, level] = record.priority?.values ?? []
  const date = record.headings
    .filter((h) => h.depth === 2 && isDay(h.text))
    .map((h) => h.text)
    .sort()
    .at(-1)
  const attention = [
    ...record.decisions
      .filter((d) => d.effective && d.choice === 'pending')
      .map((d) => d.description ?? ''),
    ...cases.filter((c) => c.reviewHold || conflicts(c.attempts)).map((c) => c.text),
  ].filter(Boolean)
  return {
    date,
    priority:
      level && (state === 'chosen' || state === 'suggested') && record.priority?.values.length === 2
        ? { level, chosen: state === 'chosen' }
        : undefined,
    now: now.map((a) => a.text),
    waiting: waiting.map((a) => a.text),
    attention,
    progress: record.work?.description || reading.assessment?.text || '',
    verification,
    delivery: reading.implementation.map((i) => i.text).join(' · '),
  }
}
