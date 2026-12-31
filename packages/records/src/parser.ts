import type { Field, Group, RecordFacts, RecordInput } from '#src/facts'
import {
  isDay,
  problem,
  readAction,
  readCheck,
  readDecision,
  readDelivery,
  readGroup,
  readShared,
  readReuse,
  readSummary,
} from '#src/fields'
import { readMarkdown } from '#src/markdown'

const summaryFields = [
  'ID',
  'Assessment',
  'Archive',
  'Priority',
  'Risk',
  'Work',
  'Options',
  'Delivery',
  'Next action',
]
const events = ['Check', 'Decision', 'Reuse']
const fieldLabels = new Set([...summaryFields, ...events, 'Shared result', 'Case', 'Disposition'])
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/

export function parseRecord({ text, recordRef, directory, number }: RecordInput): RecordFacts {
  const { blocks, links, sections } = readMarkdown(text)
  const facts: RecordFacts = {
    recordRef,
    directory,
    number,
    headings: [],
    ids: [],
    deliveries: [],
    nextActions: [],
    decisions: [],
    checks: [],
    reuses: [],
    sharedResults: [],
    links,
    diagnostics: [],
  }
  const issues = facts.diagnostics
  const summary = new Map<string, Field[]>()
  let day: string | undefined
  let group: Group | undefined
  let inSummary = false

  for (const block of blocks) {
    const { field } = block
    if (block.type === 'heading') {
      const { depth, text: heading } = block
      facts.headings.push({ at: field.at, depth, text: heading })
      if (depth <= 2) {
        inSummary = depth === 2 && heading === 'Current summary'
        day = depth === 2 && (heading === 'Undated' || isDay(heading)) ? heading : undefined
        group = undefined
      } else if (depth === 3) {
        group = day && field.values.length ? readGroup(issues, field, day) : undefined
      }
      continue
    }
    const { label } = block
    if (!label) continue
    const recognized = inSummary
      ? summaryFields.includes(label)
      : label === 'Shared result' || (day && events.includes(label))
    if (!recognized) continue
    if (block.type === 'paragraph') {
      if (field.values.length || field.links.length)
        problem(issues, field, label, 'missing-list-marker')
      continue
    }
    if (inSummary && label !== 'Options') {
      for (const child of block.children) {
        if (child.label && fieldLabels.has(child.label))
          problem(issues, child.field, label, 'invalid-child')
      }
    }
    if (label === 'Decision' && day) facts.decisions.push(readDecision(issues, block, day))
    else if (label === 'Check') facts.checks.push(readCheck(issues, block, group))
    else if (label === 'Reuse') {
      const reuse = readReuse(issues, block, group)
      if (reuse) facts.reuses.push(reuse)
    } else if (label === 'Shared result') facts.sharedResults.push(readShared(issues, field))
    else if (label === 'Delivery') facts.deliveries.push(readDelivery(issues, field))
    else if (label === 'Next action') facts.nextActions.push(readAction(issues, field))
    else {
      const fields = summary.get(label) ?? []
      fields.push(field)
      summary.set(label, fields)
    }
  }

  // Different local builds require separate group headings, even on the same day.
  const builds = new Map<Group, Set<string>>()
  for (const { group, build } of [...facts.checks, ...facts.reuses]) {
    if (!group || !build) continue
    const ids = builds.get(group) ?? new Set()
    ids.add(build)
    builds.set(group, ids)
  }
  for (const [group, ids] of builds) {
    if (ids.size > 1) problem(issues, group, 'Group', 'invalid-attribute')
  }

  const top = { at: { line: 1, start: 0, end: 0 }, values: [], links: [] }
  const titles = facts.headings.filter((h) => h.depth === 1)
  const summaries = facts.headings.filter((h) => h.depth === 2 && h.text === 'Current summary')
  if (titles.length === 1 && titles[0].text.trim()) facts.title = titles[0].text
  else
    issues.push({
      at: titles[1]?.at ?? top.at,
      field: 'Title',
      code: titles.length > 1 ? 'duplicate-field' : 'missing-field',
    })
  if (summaries.length !== 1)
    issues.push({
      at: summaries[1]?.at ?? top.at,
      field: 'Current summary',
      code: summaries.length ? 'duplicate-field' : 'missing-field',
    })

  const anchor = { ...top, at: summaries[0]?.at ?? top.at }
  for (const label of ['ID', 'Assessment', ...(directory === 'archive' ? ['Archive'] : [])]) {
    if (
      !summary.has(label) &&
      !issues.some((d) => d.field === label && d.code === 'missing-list-marker')
    ) {
      problem(issues, anchor, label, 'missing-field')
    }
  }
  facts.ids = summary.get('ID') ?? []
  for (const [label, fields] of summary) {
    const [field] = fields
    if (fields.length !== 1) {
      for (const entry of fields) problem(issues, entry, label, 'duplicate-field')
    } else if (label === 'ID') {
      if (field.values.length === 1 && uuid.test(field.values[0])) facts.uuid = field.values[0]
      else problem(issues, field, label, 'invalid-value')
    } else if (label === 'Archive' && directory !== 'archive') {
      problem(issues, field, label, 'unexpected-archive')
    } else Object.assign(facts, readSummary(issues, label, field))
  }
  if (facts.reuses.length) {
    const { data, evidence } = sections()
    facts.evidenceSections = evidence
    const basis = data('Reuse evidence')
    if (basis) facts.reuseEvidence = basis
    if (directory === 'archive') {
      const archived = data('Archive evidence')
      const comparison = data('Revision comparison')
      if (archived) facts.archiveEvidence = archived
      if (comparison) facts.revisionComparison = comparison
    }
  }
  return facts
}
