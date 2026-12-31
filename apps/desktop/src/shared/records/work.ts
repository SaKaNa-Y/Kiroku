import { isDay, stopsActions, type RecordFacts } from '@kiroku/records'
import { projectReading, reviewResults } from './reading'
import { actionGroups } from './outline'
import { progressFor, comparisons } from './progress'

export function workSummary(record: RecordFacts, identify: (instruction: string) => string) {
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
  // The Inbox follows the same decisions and cases as Home across edits.
  // Line numbers locate the current passage, never identify it across imports.
  const decisions = record.decisions.filter((d) => d.choice === 'pending')
  const answered = new Map(
    record.decisions
      .filter((d) => d.choice === 'selected' || d.choice === 'rejected')
      .map((d) => [d.predecessor?.line, d.at.line] as const),
  )
  const questions = decisions.map((d) => ({
    id: d.id,
    line: d.at.line,
    pending: !!d.effective,
    answer: answered.get(d.at.line),
  }))
  const stops = record.decisions.filter(stopsActions).map((d) => d.at.line)
  const holds = new Map<
    string,
    { line: number; text: string; held: number[]; continued: number[] }
  >()
  for (const { key, result, review, line, text } of reviewResults(record)) {
    const id = identify(JSON.stringify(key))
    const entry = holds.get(id) ?? { line, text, held: [], continued: [] }
    if (review?.action === 'hold') entry.held.push(result.at.line, review.line)
    if (review?.action === 'continue') entry.continued.push(result.at.line, review.line)
    holds.set(id, entry)
  }
  const disputed = new Set<number>()
  const checks = cases.flatMap((c) =>
    [...comparisons(c.attempts, currentBuild)].map(([scope, { lines }]) => {
      if (lines.length) disputed.add(c.line)
      return {
        id: identify(JSON.stringify([c.decisionId, c.id, scope])),
        line: c.line,
        lines,
      }
    }),
  )
  const attention = [
    ...decisions
      .filter((d) => d.effective)
      .map((d) => ({ text: d.description ?? '', line: d.at.line })),
    ...cases.filter((c) => c.reviewHold || disputed.has(c.line)),
  ].filter((item) => item.text)
  return {
    date,
    ...((questions.length || checks.length) && { questions, checks }),
    ...(holds.size && { holds: [...holds].map(([id, value]) => ({ id, ...value })) }),
    ...(stops.length && { stops }),
    priority:
      level && (state === 'chosen' || state === 'suggested') && record.priority?.values.length === 2
        ? { level, chosen: state === 'chosen' }
        : undefined,
    stepIds: Object.fromEntries(
      [...now, ...waiting].map((a) => [
        a.line,
        identify(a.text.trim().replace(/[.!?。！？]+$/u, '')),
      ]),
    ),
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
