import { targetResolver, targetUrl } from '@kiroku/github-sync'
import * as z from 'zod/mini'
import type { EligibilityEvidence, evaluateRecord } from '#src/eligibility'
import type { RecordFacts } from '#src/facts'
import { commitIdentity } from '#src/fields'
import { validEntry } from '#src/snapshot'
import { collectTargets } from '#src/targets'
import { parseVersionedJson } from '#src/versioned-json'

const id = z.string().check(z.regex(/^[a-z][a-z0-9-]*$/))
const sha = z.string().check(z.regex(/^[a-f0-9]{40}$/))
const kind = z.enum(['tree', 'runtime', 'dependencies', 'inputs'])
const condition = z.strictObject({
  kind,
  source: z.enum(['global', 'project', 'record', 'case']),
  assessment: z.literal('met'),
  evidence: id,
})
const distinct = <T>(values: T[]) => new Set(values).size === values.length
const conditions = z
  .array(condition)
  .check(
    z.refine((rows) => rows.some((r) => r.kind === 'tree') && distinct(rows.map((r) => r.kind))),
  )
const delivery = z.strictObject({ delivery: z.string(), mergeCommit: sha })
const basis = z.strictObject({
  target: z.string(),
  merge: z.optional(delivery),
  conditions: z.optional(conditions),
})
export type ReuseBasis = z.infer<typeof basis>

const identity = { decisionId: id, caseId: id, from: id }
const use = z.strictObject({
  ...identity,
  ...basis.shape,
  phase: z.enum(['patch', 'integrated', 'release']),
  tested: z.string(),
})
const archive = z.strictObject({ record: z.string(), reused: z.array(use) })
type Used = z.infer<typeof use>

// On read, keep the identity of a proven use even if its criteria were lost.
// A writer must still validate the complete criteria before saving them.
const history = z.strictObject({
  record: z.string(),
  reused: z.array(z.strictObject({ ...use.shape, conditions: z.optional(z.unknown()) })),
})
function supported(record: RecordFacts, rules: NonNullable<ReuseBasis['conditions']>) {
  return rules.every((rule) => record.evidenceSections?.includes(rule.evidence))
}

// Optional facts from an assessor. These describe this pair of revisions only.
// They never establish permission, select a policy or supply archive eligibility.
const observed = z.strictObject({
  ...identity,
  tested: z.string(),
  corrected: sha,
  retest: z.optional(z.boolean()),
  current: z.optional(
    z.array(kind).check(z.refine((kinds) => kinds.includes('tree') && distinct(kinds))),
  ),
  runtime: z.optional(z.enum(['same', 'changed'])),
  dependencies: z.optional(z.enum(['same', 'changed'])),
  inputs: z.optional(z.enum(['same', 'changed'])),
})
const comparisons = z.strictObject({ record: z.string(), cases: z.array(observed) })
type Observed = z.infer<typeof observed>

const resolve = targetResolver()
function hasFix(record: RecordFacts, url: string) {
  const { targets } = collectTargets(
    { sourceId: '', projects: [{ projectId: '', records: [record] }] },
    resolve,
    true,
  )
  return targets.some(
    (t) =>
      t.ref.kind === 'pull_request' &&
      targetUrl(t.ref) === url &&
      t.deliveries.some((d) => d.role === 'fix'),
  )
}

export const archiveLink = '[Archive evidence](#archive-evidence)'

/** Serialize only the uses selected by the evaluator, never caller-supplied policy objects. */
export function archiveUses(
  record: RecordFacts,
  cases: ReturnType<typeof evaluateRecord>['cases'],
  evidence: EligibilityEvidence,
) {
  const reused: Used[] = []
  for (const { decisionId, caseId, reuse, target } of cases) {
    if (!reuse || !target) continue
    const supplied = evidence.reuseBasis?.get(reuse.line)
    const details = supplied
      ? basis.parse(supplied)
      : (linkedBasis(record, reuse.line, reuse.tested) ?? { target: target.build })
    if (details.target !== target.build) throw new Error('Stale reuse target.')
    if (details.conditions && !supported(record, details.conditions))
      throw new Error('Missing reuse evidence.')
    if (details.merge) {
      const { delivery, mergeCommit } = details.merge
      const status = evidence.verified.get(delivery)
      if (
        !hasFix(record, delivery) ||
        !validEntry(delivery, status) ||
        status.state !== 'merged' ||
        status.mergeCommit !== mergeCommit
      )
        throw new Error('Unverified reuse target.')
    }
    reused.push({
      decisionId,
      caseId,
      from: reuse.from,
      tested: reuse.tested,
      phase: target.phase,
      ...details,
    })
  }
  if (reused.length) return archive.parse({ record: record.uuid, reused })
}

function parse<T>(text: string | undefined, schema: z.ZodMiniType<T>) {
  if (!text) return
  try {
    return schema.parse(parseVersionedJson(text))
  } catch {
    // Optional prose cannot invalidate a v1 record or prove a reuse decision.
    return
  }
}

function original(record: RecordFacts, entry: Used) {
  const { decisionId, caseId, from, phase, tested, target } = entry
  const owners = record.checks.flatMap((check) =>
    check.results.filter((result) => result.id === from).map((result) => ({ check, result })),
  )
  if (owners.length !== 1) return
  const { check, result } = owners[0]
  const group = check.group
  const build = group?.commit
    ? 'commit:' + commitIdentity(group.commit.url)
    : check.build
      ? 'local:' + check.build
      : undefined
  if (
    (build && build !== tested) ||
    target === tested ||
    group?.decisionId !== decisionId ||
    group.phase !== phase ||
    result.status !== 'passed' ||
    !result.covers.includes(caseId)
  )
    return
  const declarations = record.reuses.filter(
    (r) =>
      r.decisionId === decisionId &&
      r.caseId === caseId &&
      r.phase === phase &&
      'local:' + r.build === target,
  )
  if (declarations.length !== 1 || declarations[0].from !== from) return
  return {
    ...entry,
    pinned: !!group.commit,
    reason: declarations[0].description,
    check: check.description,
    line: declarations[0].at.line,
    resultLine: result.at.line,
  }
}

// Older planner callers may know the local build without a PR mapping.
// Only an explicit reference on the counted declaration can fill that gap.
function linkedBasis(record: RecordFacts, line: number, tested: string): ReuseBasis | undefined {
  const declaration = record.reuses.find((r) => r.at.line === line)
  if (!record.reuseEvidence || !declaration?.links.some((l) => l.url === '#reuse-evidence')) return
  const proof = parse(record.reuseEvidence, archive)
  const matches = proof?.reused.filter(
    (r) => r.decisionId === declaration.decisionId && r.caseId === declaration.caseId,
  )
  if (
    !proof ||
    proof.record !== record.uuid ||
    matches?.length !== 1 ||
    matches[0].tested !== tested ||
    original(record, matches[0])?.line !== line
  )
    throw new Error('Invalid reuse evidence.')
  const { target, merge, conditions } = matches[0]
  return { target, merge, conditions }
}

// These mappings select only the local builds named by explicit reuse decisions.
// A direct result on the integrated commit takes precedence, including failures.
export function integratedReuse(
  record: RecordFacts,
  direct: ReturnType<typeof evaluateRecord>,
  delivery: string,
  build: string,
  mergeCommit: string,
) {
  const proof = parse(record.reuseEvidence, archive)
  if (
    !proof ||
    proof.record !== record.uuid ||
    !proof.reused.length ||
    !distinct(proof.reused.map((r) => r.decisionId + '/' + r.caseId))
  )
    return
  const reuseBasis = new Map<number, ReuseBasis>()
  const requirements: NonNullable<EligibilityEvidence['requirements']>[number][] = []
  const commits = new Set<string>()
  const prefix = build.slice(0, -mergeCommit.length)
  for (const entry of proof.reused) {
    const { decisionId, caseId, tested, target, merge, conditions } = entry
    const scope = direct.cases.find((c) => c.decisionId === decisionId && c.caseId === caseId)
    if (scope?.status === 'passed') continue
    const match = original(record, entry)
    if (
      scope?.status !== 'missing' ||
      scope.lines.length ||
      !match?.pinned ||
      entry.phase !== 'integrated' ||
      !tested.startsWith(prefix) ||
      tested === build ||
      merge?.delivery !== delivery ||
      merge.mergeCommit !== mergeCommit ||
      conditions?.length !== 1 ||
      conditions[0].kind !== 'tree' ||
      !supported(record, conditions) ||
      !record.reuses.some(
        (r) =>
          r.at.line === match.line &&
          r.inline &&
          r.links.some((l) => l.url === '#reuse-evidence') &&
          r.links.some((l) => l.url === '#' + conditions[0].evidence),
      )
    )
      return
    reuseBasis.set(match.line, { target, merge, conditions })
    requirements.push({ decisionId, caseId, target: { phase: 'integrated', build: target } })
    commits.add(tested.slice(prefix.length))
  }
  if (commits.size) return { reuseBasis, requirements, commits }
}

export function archivedUses(record: RecordFacts) {
  if (
    record.directory !== 'archive' ||
    record.archive?.outcome !== 'resolved' ||
    record.diagnostics.length ||
    record.archive.links.filter((l) => l.url === '#archive-evidence').length !== 1
  )
    return
  const saved = parse(record.archiveEvidence, history)
  if (
    !saved ||
    saved.record !== record.uuid ||
    !saved.reused.length ||
    !distinct(saved.reused.map((r) => r.decisionId + '/' + r.caseId))
  )
    return
  const rows = saved.reused.map((r) => {
    const rules = conditions.safeParse(r.conditions)
    return original(record, {
      ...r,
      conditions: rules.success && supported(record, rules.data) ? rules.data : undefined,
    })
  })
  if (rows.every((r) => !!r)) return rows
}

export function affectedUses(record: RecordFacts, url: string, previous: string) {
  if (!hasFix(record, url)) return []
  return (
    archivedUses(record)?.filter(
      (r) => r.merge?.delivery === url && r.merge.mergeCommit === previous,
    ) ?? []
  )
}

// A declaration with a target-specific citation can explain a gap in detail.
// It can never establish that this declaration justified the move.
export function archiveGap(record: RecordFacts, url: string, previous: string) {
  if (
    record.directory !== 'archive' ||
    record.archive?.outcome !== 'resolved' ||
    archivedUses(record) ||
    !hasFix(record, url)
  )
    return false
  const basis = parse(record.reuseEvidence, archive)
  return record.reuses.some(
    (reuse) =>
      (reuse.links.some((link) => link.url.toLowerCase() === url + '/commits/' + previous) ||
        (basis &&
          basis.record === record.uuid &&
          basis.reused.some(
            (r) =>
              r.merge?.delivery === url &&
              r.merge.mergeCommit === previous &&
              original(record, r)?.line === reuse.at.line,
          ))) &&
      !record.checks.some(
        (check) =>
          (check.build === reuse.build ||
            (check.group?.commit &&
              commitIdentity(check.group.commit.url) ===
                url.slice('https://github.com/'.length).split('/pull/')[0] + '@' + previous)) &&
          check.group?.phase === reuse.phase &&
          check.group.decisionId === reuse.decisionId &&
          check.results.some((r) => r.status === 'passed' && r.covers.includes(reuse.caseId)),
      ),
  )
}

type Kind = z.infer<typeof kind>
type Observation = 'same' | 'changed' | 'unknown'
function assess(rules: Kind[] | undefined, tree: Observation, facts?: Observed) {
  const checks = (rules ?? ['tree']).map((rule) => ({
    rule,
    result: rule === 'tree' ? tree : (facts?.[rule] ?? 'unknown'),
  }))
  const status = !rules
    ? 'unknown'
    : facts?.retest || checks.some((r) => r.result === 'changed')
      ? 'review'
      : checks.some((r) => r.result === 'unknown')
        ? 'unknown'
        : 'match'
  return { status, checks } as const
}

export function compareArchive(
  record: RecordFacts,
  uses: ReturnType<typeof affectedUses>,
  corrected: string,
  trees: ReadonlyMap<string, Observation>,
) {
  const context = parse(record.revisionComparison, comparisons)
  const priority = { review: 0, unknown: 1, match: 2 }
  return uses
    .map(({ decisionId, caseId, from, tested, line, resultLine, conditions, reason, check }) => {
      const matches =
        context?.record === record.uuid &&
        context?.cases.filter(
          (c) =>
            c.decisionId === decisionId &&
            c.caseId === caseId &&
            c.from === from &&
            c.tested === tested &&
            c.corrected === corrected,
        )
      const facts = matches && matches.length === 1 ? matches[0] : undefined
      const original = conditions?.map((c) => c.kind)
      const tree = trees.get(tested) ?? 'unknown'
      const current = facts?.current
      const changed =
        current &&
        (!original ||
          original.length !== current.length ||
          current.some((r) => !original.includes(r)))
      return {
        decisionId,
        caseId,
        from,
        tested,
        line,
        resultLine,
        reason,
        check,
        missingRules: !original,
        retest: !!facts?.retest,
        ...assess(original, tree, facts),
        current: changed ? assess(current, tree, facts) : undefined,
      }
    })
    .sort((a, b) => priority[a.status] - priority[b.status])
}
