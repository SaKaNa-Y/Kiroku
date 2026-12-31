import { isDay, type RecordFacts } from '@kiroku/records'
import { projectReading } from './reading'
import { actionGroups } from './outline'
import { progressFor, conflictLines } from './progress'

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
  const checks = cases.map((c) => ({
    id: c.decisionId && c.decisionId + '/' + c.id,
    line: c.line,
    hold: c.reviewHold,
    conflictLines: conflictLines(c.attempts, currentBuild),
    holdLines: c.attempts.flatMap((a) =>
      a.reviewHold && (!currentBuild || a.build === currentBuild)
        ? [
            a.line,
            ...a.dispositions
              .filter((d) => d.stage === 'review' && d.action === 'hold')
              .map((d) => d.line),
          ]
        : [],
    ),
    continued: c.attempts.flatMap((a) => {
      if (currentBuild && a.build !== currentBuild) return []
      const review = a.dispositions.filter((d) => d.stage === 'review')
      return review.some((d) => d.action === 'continue')
        ? [a.line, ...review.map((d) => d.line)]
        : []
    }),
  }))
  const attention = [
    ...decisions
      .filter((d) => d.effective)
      .map((d) => ({ text: d.description ?? '', line: d.at.line })),
    ...cases.filter((_, i) => checks[i].hold || checks[i].conflictLines.length),
  ].filter((item) => item.text)
  return {
    date,
    ...((questions.length || checks.length) && { questions, checks }),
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
