import type {
  Attempt,
  Build,
  EvidenceCitation,
  Reading,
  ReadingText,
  VerificationCase,
} from '../bridge'
import type { Citation, Field, RecordFacts, Result } from '@kiroku/records'
import { commitIdentity } from '@kiroku/records'
import { conflicts } from './progress'

function prose(field: Field): ReadingText {
  return { text: field.description ?? '', line: field.at.line }
}

type CitationIds = (links: Citation[], kind?: 'comparison') => string[]

function dispositions(result: Result, ids?: CitationIds): Attempt['dispositions'] {
  if (result.status !== 'failed' && result.status !== 'blocked') return []
  const counts = new Map<string, number>()
  for (const { stage } of result.dispositions) {
    if (stage) counts.set(stage, (counts.get(stage) ?? 0) + 1)
  }
  return result.dispositions.flatMap((entry) => {
    const { stage, action, reason, by, on } = entry
    if (!stage || !action || !reason) return []
    if (counts.get(stage) !== 1) return []
    return [{ ...prose(entry), citationIds: ids?.(entry.links), stage, action, reason, by, on }]
  })
}

function reviewHeld(entry: Attempt['dispositions'][number]) {
  return entry.stage === 'review' && entry.action === 'hold'
}

// Use the same active decisions and build for Home and the Inbox. A tool
// failure can stop review even when it does not cover a verification case.
export function* reviewResults(record: RecordFacts) {
  const cases = agreedCases(record)
  const { current: target, identify } = targets(record)
  const current = new Set(
    record.decisions.filter((decision) => decision.effective).map((decision) => decision.id),
  )
  for (const check of record.checks) {
    const decision = check.group?.decisionId
    const phase = check.group?.phase
    if (!phase || (decision && !current.has(decision))) continue
    const build = identify(check)?.id
    if (target && build !== target.id) continue
    for (const result of check.results) {
      if (result.status !== 'failed' && result.status !== 'blocked') continue
      const review = dispositions(result).find((d) => d.stage === 'review')
      const key = [decision, build, phase, result.conditions, result.id ?? check.links[0]?.url]
      if (result.tool)
        yield {
          key: ['tool', result.tool, ...key],
          line: check.at.line,
          result,
          review,
          text: result.tool,
        }
      for (const at of result.resolvedCases) {
        const row = cases.get(at.start)
        if (row)
          yield { key: ['case', row.id, ...key], line: row.line, result, review, text: row.text }
      }
    }
  }
}

export function hasReviewHold(record: RecordFacts) {
  for (const { review } of reviewResults(record)) if (review?.action === 'hold') return true
  return false
}

function revision(target: Citation): Build | undefined {
  const identity = commitIdentity(target.url)
  if (identity) return { id: 'commit:' + identity, label: identity }
}

// A direct, self-named local build section can identify a target without opening
// an attachment. Report links, repeated labels and arbitrary prose cannot.
function localSections(record: RecordFacts, delivery?: Citation, task?: Citation) {
  const sections = new Map<string, string | undefined>()
  for (const { text } of record.headings) {
    const key = '#' + text.toLowerCase().replaceAll(' ', '-')
    sections.set(key, sections.has(key) ? undefined : text)
  }
  const seen = new Set<string>()
  const repeated = new Set<string>()
  for (const check of record.checks) {
    // Tool diagnostics provide no evidence about the identity of case attempts.
    if (!check.results.some((result) => result.resolvedCases.length)) continue
    for (const { url } of check.links) {
      if (seen.has(url) && url !== delivery?.url && url !== task?.url) repeated.add(url)
      seen.add(url)
    }
  }
  return (link: Citation): Build | null | undefined => {
    const name = sections.get(link.url)
    if (!name || name !== link.label || !/^[\w .-]+$/.test(name)) return
    const namedVersion = /(?:^| )(?:build|preview) (?:[A-Z]|v?\d+(?:\.\d+)*)$/
    const originalBuild = /^Original (?:[\w-]+ )*build$/
    if (!namedVersion.test(name) && !originalBuild.test(name)) return
    // A repeated section still competes with other builds on the same check.
    if (repeated.has(link.url)) return null
    return { id: 'section:' + link.url, label: name }
  }
}

function agreedCases(record: RecordFacts, previous?: Map<number, VerificationCase>) {
  // Only a resolved replacement identifies an earlier decision. A conflict
  // alone cannot turn one of the competing choices into a former rule.
  const replaced = previous && new Set(record.decisions.map((d) => d.predecessor?.start))
  const cases = new Map<number, VerificationCase>()
  const invalid = new Set(record.diagnostics.map((issue) => issue.at.start))
  for (const decision of record.decisions) {
    if (decision.choice !== 'selected' || invalid.has(decision.at.start)) continue
    const rows = decision.effective
      ? cases
      : replaced?.has(decision.at.start)
        ? previous
        : undefined
    if (!rows) continue
    if (decision.cases.some((entry) => !entry.id || invalid.has(entry.at.start))) continue
    for (const entry of decision.cases) {
      rows.set(entry.at.start, {
        ...prose(entry),
        decisionId: decision.id,
        id: entry.id!,
        attempts: [],
        reuses: [],
        reviewHold: false,
      })
    }
  }
  return cases
}

function targets(record: RecordFacts) {
  const fixes = record.deliveries.filter((item) => item.role === 'fix')
  const delivery = fixes.length === 1 && fixes[0].ownership ? fixes[0].target : undefined
  // An instruction can move verification away from the recorded delivery.
  // Do not fall back to that delivery when the task is ambiguous.
  const candidates = record.nextActions.filter((entry) => entry.when !== 'after-merge')
  const action = candidates.length === 1 && candidates[0].when === 'now' ? candidates[0] : undefined
  const task = action?.links.length === 1 ? action.links[0] : undefined
  const target = record.nextActions.length ? task : delivery
  const section = localSections(record, delivery, task)
  const instructed = action?.build
  const current =
    instructed === null
      ? undefined
      : instructed
        ? { id: 'local:' + instructed, label: instructed }
        : target
          ? (revision(target) ?? section(target) ?? undefined)
          : undefined
  const invalidTargets = new Set(
    record.diagnostics
      .filter((issue) => issue.field === 'Group' || issue.field === 'Check')
      .map((issue) => issue.at.start),
  )

  function identify(check: RecordFacts['checks'][number]) {
    const { group, build, links } = check
    if (
      !group?.phase ||
      build === null ||
      invalidTargets.has(group.at.start) ||
      invalidTargets.has(check.at.start)
    )
      return
    if (group.commit) return revision(group.commit)
    if (build) return { id: 'local:' + build, label: build }
    // A log or a review note can accompany a single named build.
    let candidate: Build | undefined
    for (const link of links) {
      const match = section(link)
      if (match === null) return
      if (!match) continue
      if (candidate && candidate.id !== match.id) return
      candidate = match
    }
    return candidate
  }
  return { current, identify }
}

export function projectReading(record: RecordFacts, citations: EvidenceCitation[] = []): Reading {
  const byStart = new Map(citations.map((item) => [item.start, item]))
  const ids: CitationIds = (links, kind) =>
    links.flatMap(({ at }) => {
      const citation = byStart.get(at.start)
      if (!citation || citation.end !== at.end) return []
      // Without an inline explanation, only a local Markdown report can justify reuse.
      if (kind === 'comparison' && !/\.(md|markdown)$/i.test(citation.name)) return []
      return [citation.citationId]
    })
  const previous = new Map<number, VerificationCase>()
  const previousBuilds = new Map<string, Build>()
  const cases = agreedCases(record, previous)
  const { current, identify } = targets(record)
  const builds = new Map<string, Build>()
  if (current) builds.set(current.id, current)
  for (const check of record.checks) {
    const { group } = check
    if (!group?.phase) continue
    const identified = identify(check)
    for (const result of check.results) {
      if (!result.status) continue
      const judgments = dispositions(result, ids)
      const reviewHold = judgments.some(reviewHeld)
      for (const occurrence of result.resolvedCases) {
        const currentCase = cases.get(occurrence.start)
        const row = currentCase ?? previous.get(occurrence.start)
        if (!row) continue
        if (identified) (currentCase ? builds : previousBuilds).set(identified.id, identified)
        row.reviewHold ||= reviewHold && (!current || current.id === identified?.id)
        row.attempts.push({
          line: result.at.line,
          citationIds: ids([...check.links, ...result.links]),
          checkTarget: check.links[0]?.url,
          name: check.links[0]?.label,
          text: [check.description, result.description].filter(Boolean).join(' '),
          day: group.day,
          conditions: result.conditions,
          resultId: result.id,
          phase: group.phase,
          status: result.status,
          build: identified?.id,
          dispositions: judgments,
          reviewHold,
        })
      }
    }
  }
  projectReuse(record, cases, builds, ids)
  if (previous.size) projectReuse(record, previous, previousBuilds, ids)
  const implementation: Reading['implementation'] = record.deliveries.map((entry) => ({
    ...prose(entry),
    role: entry.role,
    ownership: entry.ownership,
  }))
  if (record.work) implementation.push(prose(record.work))
  return {
    assessment: record.assessment && prose(record.assessment),
    nextActions: record.nextActions.map((entry) => ({ ...prose(entry), when: entry.when })),
    implementation,
    cases: [...cases.values()],
    builds: [...builds.values()],
    previous: previous.size
      ? { cases: [...previous.values()], builds: [...previousBuilds.values()] }
      : undefined,
    currentBuild: current?.id,
  }
}

function projectReuse(
  record: RecordFacts,
  cases: Map<number, VerificationCase>,
  builds: Map<string, Build>,
  ids: CitationIds,
) {
  if (!record.reuses.length) return
  // Include even superseded checks when checking record-wide uniqueness.
  const owners = new Map<string, number>()
  for (const check of record.checks) {
    // A second id attribute invalidates the row but still claims both IDs.
    for (const result of check.results) {
      for (const value of result.values.slice(1)) {
        if (!value.startsWith('id=')) continue
        const id = value.slice(3)
        owners.set(id, (owners.get(id) ?? 0) + 1)
      }
    }
  }
  const rows = new Map([...cases.values()].map((row) => [row.decisionId + '=' + row.id, row]))
  const invalidGroups = new Set(
    record.diagnostics.filter((d) => d.field === 'Group').map((d) => d.at.start),
  )
  for (const reuse of record.reuses) {
    if (invalidGroups.has(reuse.group.at.start)) continue
    const target = 'local:' + reuse.build
    const row = rows.get(reuse.decisionId + '=' + reuse.caseId)
    if (!row) continue
    builds.set(target, { id: target, label: reuse.build })
    function gap(reason: 'identity' | 'scope' | 'comparison') {
      ;(row!.reuseGaps ??= []).push({ target, reason })
    }
    if (owners.get(reuse.from) !== 1) {
      gap('identity')
      continue
    }
    const original = row.attempts.find((a) => a.resultId === reuse.from)
    if (
      !original?.build ||
      original.build === target ||
      original.status !== 'passed' ||
      original.phase !== reuse.phase
    ) {
      gap('scope')
      continue
    }
    if (
      row.attempts.some(
        (a) => a.build === original.build && a.phase === original.phase && a.status === 'failed',
      )
    ) {
      gap('scope')
      continue
    }
    const citationIds = ids(reuse.links, reuse.inline ? undefined : 'comparison')
    if (!reuse.inline && citationIds.length !== 1) {
      gap('comparison')
      continue
    }
    row.reuses.push({
      ...prose(reuse),
      pending: !reuse.inline,
      target,
      sourceLine: original.line,
      sections: reuse.links.flatMap(({ url, label }) =>
        url.startsWith('#') && url.length > 1 ? [{ fragment: url.slice(1), label }] : [],
      ),
      citationIds,
    })
  }
}

export function hasConflict(record: RecordFacts) {
  if (!record.checks.some((c) => c.results.some((r) => r.conditions))) return false
  const { cases, currentBuild } = projectReading(record)
  return cases.some((c) => conflicts(c.attempts, currentBuild))
}
