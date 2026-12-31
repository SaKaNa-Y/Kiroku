import type { Field, RecordFacts } from '@kiroku/records'
import type { EvidenceCitation, Reading, RecordLink } from '../bridge'

type Purpose =
  | 'background'
  | 'decisions'
  | 'implementation'
  | 'verification'
  | 'reviewEvidence'
  | 'relatedWork'
  | 'history'
  | 'actions'

function isHistory(title: string) {
  return /^\d{4}-\d\d-\d\d$|^Undated$/.test(title)
}

function label(field?: Field) {
  if (field) return [...field.values, field.description].filter(Boolean).join(' · ')
}

// Use parsed ownership, never a filename or a phrase in the surrounding prose.
export function projectOutline(record: RecordFacts, links: RecordLink[] = []) {
  // Keep the author's URL for the browser. Use the same canonical destination
  // as the recap for the app button, only on the delivery's actual target.
  const destinations = new Map<number, string>()
  for (const link of links) {
    if (link.recordRef !== record.recordRef) continue
    for (const { role, line } of link.roles) if (role !== 'wait') destinations.set(line, link.url)
  }
  const targets = new Map(
    record.deliveries.map(({ at, target }) => [target?.at.start, destinations.get(at.line)]),
  )
  const purposes: Record<number, Purpose> = {}
  const owners: Record<number, number> = {}
  const localTargets = record.deliveries.flatMap(({ at, target }) =>
    target?.url.startsWith('#')
      ? [{ line: at.line, fragment: target.url.slice(1), label: target.label }]
      : [],
  )
  function assign(field: Field | undefined, purpose: Purpose) {
    if (!field) return
    for (const link of field.links) {
      purposes[link.at.start] = purpose
      owners[link.at.start] = field.at.line
    }
  }
  assign(record.assessment, 'background')
  assign(record.options, 'decisions')
  assign(record.work, 'implementation')
  for (const entry of record.deliveries) assign(entry, 'implementation')
  for (const entry of record.nextActions) assign(entry, 'actions')
  for (const entry of record.decisions) {
    assign(entry, 'decisions')
    for (const row of entry.cases) assign(row, 'decisions')
  }
  for (const entry of record.reuses) assign(entry, 'verification')
  for (const check of record.checks) {
    assign(check, 'verification')
    for (const result of check.results) {
      assign(result, 'verification')
      for (const ruling of result.dispositions) assign(ruling, 'reviewEvidence')
    }
  }
  for (const link of record.links) {
    const range = record.options?.at
    if (range && link.at.start >= range.start && link.at.end <= range.end) {
      purposes[link.at.start] = 'decisions'
      owners[link.at.start] = range.line
    }
    purposes[link.at.start] ??= isHistory(link.at.section ?? '') ? 'history' : 'background'
  }
  const decisions = record.decisions.map(
    ({ day, choice, at, description, id, effective, scope, by, replaces, predecessor }) => ({
      day,
      choice,
      line: at.line,
      end: at.end,
      text: description,
      id,
      effective,
      scope,
      by,
      replaces,
      predecessor: predecessor?.line,
    }),
  )
  return {
    purposes,
    owners,
    localTargets,
    decisions,
    priority: label(record.priority),
    risk: label(record.risk),
    archiveReason: record.archive?.description,
    workFor: record.work?.decisionId,
    options: record.options?.at,
    recommendation: record.assessment?.recommendation,
    scope: record.assessment?.scope,
    headings: record.headings
      .filter((h) => h.depth <= 2)
      .map(({ text, at }) => ({ title: text, ...at })),
    connections: record.links
      .filter(
        (link) =>
          targets.get(link.at.start) ||
          /^https:\/\/github\.com\/[^/]+\/[^/]+\/(issues|pull|commit)\//i.test(link.url),
      )
      .map((link) => ({ ...link, target: targets.get(link.at.start) })),
  }
}

export type Outline = ReturnType<typeof projectOutline>

export function timeline(headings: Outline['headings']) {
  return headings.flatMap((heading, index) =>
    isHistory(heading.title) ? [{ ...heading, until: headings[index + 1]?.start }] : [],
  )
}

export function purposeOf(outline: Outline, item: EvidenceCitation): Purpose {
  if (item.recordRef) return 'relatedWork'
  return outline.purposes[item.start] ?? 'background'
}

type Action = Reading['nextActions'][number]

export function actionGroups(actions: Action[], archived: boolean) {
  return {
    now: archived ? [] : actions.filter((action) => action.when === 'now'),
    waiting: archived ? [] : actions.filter((action) => action.when === 'after-merge'),
  }
}

export function actionPreview(actions: Action[], target?: number) {
  const selected = actions.findIndex((item) => item.line === target)
  return selected >= 4 ? [...actions.slice(0, 3), actions[selected]] : actions.slice(0, 4)
}
