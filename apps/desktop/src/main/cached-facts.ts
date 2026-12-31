import type { RecordFacts, RecordInput } from '@kiroku/records'
import { z } from 'zod'

// Store only parser output. Inventory resolution adds decisions, references to
// other records and diagnostics that can change when another file changes.
const string = z.string()
const optional = string.optional()
const reference = string.nullish()
const strings = z.array(string)
const at = z.strictObject({
  line: z.int().positive(),
  start: z.int().nonnegative(),
  end: z.int().nonnegative(),
  section: optional,
})
const link = z.strictObject({ at, url: string, label: string })
const field = z.strictObject({ at, description: optional, values: strings, links: z.array(link) })
const group = field.extend({
  day: string,
  phase: optional,
  decisionId: optional,
  commit: link.optional(),
})
const disposition = field.extend({
  stage: optional,
  action: optional,
  reason: optional,
  by: optional,
  on: optional,
  basis: link.optional(),
})
const result = field.extend({
  status: optional,
  id: optional,
  conditions: optional,
  covers: strings,
  resolvedCases: z.array(at).length(0),
  tool: optional,
  share: optional,
  errors: z.int().nonnegative().optional(),
  dispositions: z.array(disposition),
})

const payload = z.strictObject({
  title: optional,
  headings: z.array(z.strictObject({ at, depth: z.int().min(1).max(6), text: string })),
  ids: z.array(field),
  uuid: optional,
  assessment: field
    .extend({
      status: z.enum(['confirmed', 'suspected', 'proposed', 'disproved', 'unknown']).optional(),
      recommendation: optional,
      scope: optional,
    })
    .optional(),
  archive: field
    .extend({
      kind: z.enum(['finding', 'improvement', 'exploration']).optional(),
      outcome: z.enum(['resolved', 'unresolved', 'partial', 'unknown']).optional(),
      on: optional,
    })
    .optional(),
  priority: field.optional(),
  risk: field.optional(),
  options: field.optional(),
  work: field.extend({ decisionId: optional }).optional(),
  deliveries: z.array(
    field.extend({ role: optional, ownership: optional, target: link.optional() }),
  ),
  nextActions: z.array(field.extend({ when: optional, build: reference })),
  evidenceSections: strings.optional(),
  reuseEvidence: optional,
  archiveEvidence: optional,
  revisionComparison: optional,
  reuses: z.array(
    field.extend({
      inline: z.boolean(),
      group,
      build: string,
      decisionId: string,
      caseId: string,
      from: string,
      phase: string,
    }),
  ),
  decisions: z.array(
    field.extend({
      day: optional,
      choice: optional,
      id: optional,
      scope: reference,
      by: optional,
      replaces: reference,
      cases: z.array(field.extend({ id: optional })),
    }),
  ),
  checks: z.array(
    field.extend({ build: reference, group: group.optional(), results: z.array(result) }),
  ),
  sharedResults: z.array(field.extend({ name: optional, decisionId: reference })),
  links: z.array(link),
  diagnostics: z.array(z.strictObject({ at, field: string, code: string, value: optional })),
})

export function decodeFacts(json: string, input: RecordInput): RecordFacts | undefined {
  const { text, recordRef, directory, number } = input
  const lines = [0]
  for (const match of text.matchAll(/\r\n?|\n/g)) lines.push(match.index + match[0].length)
  // Every nested occurrence has its own source location, including citations.
  try {
    const decoded: unknown = JSON.parse(json, (key, value) => {
      if (key === 'at' && value && typeof value === 'object') {
        const { line, start, end } = value
        if (
          line > lines.length ||
          start < lines[line - 1] ||
          start >= (lines[line] ?? text.length + 1) ||
          end < start ||
          end > text.length
        )
          throw new Error('Invalid cached source range')
      }
      return value
    })
    const facts = payload.safeParse(decoded)
    if (!facts.success) return
    const { uuid, ids } = facts.data
    // Duplicate-ID diagnostics dereference the original ID occurrence.
    if (
      uuid !== undefined &&
      (ids.length !== 1 || ids[0].values.length !== 1 || ids[0].values[0] !== uuid)
    )
      return
    return { ...facts.data, recordRef, directory, number }
  } catch {
    // A malformed row is a miss for this file only.
  }
}
