import { targetResolver, targetUrl } from '@kiroku/github-sync'
import type { RecordFacts, Result } from '#src/facts'
import { commitIdentity } from '#src/fields'
import { validEntry, type SnapshotEntry } from '#src/snapshot'
import type { ReuseBasis } from '#src/archive-evidence'
import { collectTargets } from '#src/targets'

type Phase = 'patch' | 'integrated' | 'release'
interface Target {
  /** Desktop build ID, e.g. local:preview-b or commit:example/calendar@<full SHA>. */
  build: string
  phase: Phase
}

interface CaseRequirement {
  decisionId: string
  caseId: string
  target?: Target
  /** An outstanding request follows the case across builds. Only a new execution satisfies it. */
  retest?: { freshResultId?: string }
  pending?: boolean
}

/** All local evidence must refer to this exact revision of the record.
 * Resolve permissions, applicable policies and any external evidence before calling. */
export interface EligibilityEvidence {
  verified: ReadonlyMap<string, SnapshotEntry>
  target?: Target
  requirements?: readonly CaseRequirement[]
  /** Lines of non-PR fixes whose delivery the owner has confirmed. */
  confirmedDeliveries?: ReadonlySet<number>
  /** Instructions subject to a specific limit, resolved by the caller for this target. */
  heldActions?: ReadonlySet<number>
  completedActions?: ReadonlySet<number>
  /** For a multi-PR wait, identify a build containing every required PR.
   * Use false only when the instruction explicitly needs no common build. */
  builds?: ReadonlyMap<number, false | { build: string; contains: ReadonlySet<string> }>
  /** Line of the Reuse declaration and the verified comparison link. */
  comparisons?: ReadonlyMap<number, string>
  /** Verified mapping for the local build on this Reuse line. Never inferred from a nearby PR. */
  reuseBasis?: ReadonlyMap<number, ReuseBasis>
  /** Line of the Check and build identity resolved from supporting evidence. */
  identifiedChecks?: ReadonlyMap<number, string>
  held?: boolean
}

type Status =
  | 'passed'
  | 'reused'
  | 'failed'
  | 'blocked'
  | 'conflict'
  | 'unknown'
  | 'missing'
  | 'pending'
  | 'retest'
interface CaseResult {
  decisionId: string
  caseId: string
  status: Status
  target?: Target
  /** Original execution lines. Reuse does not add an attempt. */
  lines: number[]
  reuse?: { from: string; tested: string; line: number }
}
interface Action {
  line: number
  status: 'unknown' | 'waiting' | 'due' | 'held' | 'complete'
  required: string[]
  missing: string[]
}
type Blocker =
  | 'archived'
  | 'invalid'
  | 'decision'
  | 'cases'
  | 'work'
  | 'hold'
  | 'delivery'
  | 'action'
  | 'verification'
interface Attempt {
  build?: string
  phase?: string
  result: Result
  decisionId?: string
}

function knownBuild(build: string) {
  return /^(?:local:(?!unknown$|latest$)[a-z][a-z0-9-]*|commit:[a-z0-9-]+\/[a-z0-9_.-]+@[0-9a-f]{40}|section:#[a-z0-9._-]+)$/.test(
    build,
  )
}

function attemptsOf(record: RecordFacts, evidence: EligibilityEvidence) {
  const attempts: Attempt[] = []
  for (const check of record.checks) {
    const group = check.group
    const commit = group?.commit && commitIdentity(group.commit.url)
    const build = commit
      ? 'commit:' + commit
      : check.build
        ? 'local:' + check.build
        : evidence.identifiedChecks?.get(check.at.line)
    for (const result of check.results)
      attempts.push({ result, decisionId: group?.decisionId, phase: group?.phase, build })
  }
  return attempts
}

function evaluateCase(
  record: RecordFacts,
  evidence: EligibilityEvidence,
  attempts: Attempt[],
  rule: CaseRequirement,
): CaseResult {
  const { decisionId, caseId, retest } = rule
  const target = rule.target ?? evidence.target
  const lines: number[] = []
  const result = (status: Status): CaseResult => ({ decisionId, caseId, status, target, lines })
  if (!target || !knownBuild(target.build)) return result('unknown')
  const scoped = attempts.filter(
    (a) =>
      a.decisionId === decisionId &&
      a.phase === target.phase &&
      a.result.covers.includes(caseId) &&
      !a.result.tool,
  )
  const current = scoped.filter((a) => a.build === target.build).map((a) => a.result)
  lines.push(...current.map((r) => r.at.line))
  const passes = current.filter((r) => r.status === 'passed')
  const failures = current.filter((r) => r.status === 'failed')
  if (failures.some((f) => f.conditions && passes.some((p) => p.conditions === f.conditions)))
    return result('conflict')
  if (failures.length) return result(passes.length ? 'unknown' : 'failed')
  if (current.some((r) => r.status === 'blocked')) return result('blocked')
  // An unidentified failure may concern this target. It cannot establish a conflict.
  if (
    scoped.some(
      (a) =>
        (!a.build || !knownBuild(a.build)) &&
        (a.result.status === 'failed' || a.result.status === 'blocked'),
    )
  )
    return result('unknown')
  if (rule.pending) return result('pending')
  if (retest) {
    const id = retest.freshResultId
    if (
      !id ||
      attempts.filter((a) => a.result.id === id).length !== 1 ||
      !passes.some((r) => r.id === id)
    )
      return result('retest')
  }
  if (passes.length) return result('passed')
  if (current.length) return result('missing')
  const declarations = record.reuses.filter(
    (r) =>
      r.decisionId === decisionId &&
      r.caseId === caseId &&
      r.phase === target.phase &&
      'local:' + r.build === target.build,
  )
  if (!declarations.length) return result('missing')
  if (declarations.length !== 1) return result('unknown')
  const [reuse] = declarations
  const owners = attempts.filter((a) => a.result.id === reuse.from)
  const source = owners[0]
  if (
    owners.length !== 1 ||
    !source.build ||
    !knownBuild(source.build) ||
    source.build === target.build ||
    !scoped.includes(source) ||
    source.result.status !== 'passed'
  )
    return result('unknown')
  if (
    scoped.some(
      (a) =>
        a.build === source.build && (a.result.status === 'failed' || a.result.status === 'blocked'),
    )
  )
    return result('unknown')
  if (!reuse.inline) {
    const link = reuse.links[0]?.url
    if (
      !link ||
      /^(?:[a-z][a-z0-9+.-]*:|\/)/i.test(link) ||
      !/\.(?:md|markdown)$/i.test(link.split('#')[0]) ||
      evidence.comparisons?.get(reuse.at.line) !== link
    )
      return result('pending')
  }
  lines.push(source.result.at.line)
  return {
    ...result('reused'),
    reuse: { from: reuse.from, tested: source.build, line: reuse.at.line },
  }
}

const resolve = targetResolver()
function deliveryPlan(record: RecordFacts, evidence: EligibilityEvidence, held: boolean) {
  const { targets, unresolved } = collectTargets(
    { sourceId: '', projects: [{ projectId: '', records: [record] }] },
    resolve,
    true,
  )
  const verified = (url: string) => {
    const entry = evidence.verified.get(url)
    return validEntry(url, entry) ? entry.state : undefined
  }
  const outstanding = record.deliveries
    .filter((item) => item.role === 'fix')
    .some((item) => {
      const pr = targets.find(
        (t) =>
          t.ref.kind === 'pull_request' && t.deliveries.some((d) => d.at.start === item.at.start),
      )
      if (pr) return verified(targetUrl(pr.ref)) !== 'merged'
      if (unresolved.some((u) => u.at.start === item.at.start)) return true
      return !evidence.confirmedDeliveries?.has(item.at.line)
    })
  const actions = record.nextActions.map((action): Action => {
    const { line, start } = action.at
    const required = targets
      .filter((t) => t.waits.some((wait) => wait.at.start === start))
      .map((t) => targetUrl(t.ref))
    const missing = required.filter((url) => verified(url) !== 'merged')
    const row = (status: Action['status']): Action => ({ line, status, required, missing })
    if (
      action.build === null ||
      (action.build && evidence.target && 'local:' + action.build !== evidence.target.build)
    )
      return row('unknown')
    if (action.when === 'after-merge') {
      if (
        !required.length ||
        unresolved.some((u) => u.at.start === start) ||
        missing.some((url) => !verified(url))
      )
        return row('unknown')
      if (missing.length) return row('waiting')
      const proof = evidence.builds?.get(line)
      if ((!proof && action.build) || (proof === undefined && required.length > 1))
        return row('unknown')
      if (
        proof &&
        (!knownBuild(proof.build) ||
          !required.every((url) => proof.contains.has(url)) ||
          (action.build && proof.build !== 'local:' + action.build) ||
          (evidence.target && proof.build !== evidence.target.build))
      )
        return row('unknown')
    } else if (action.when !== 'now') return row('unknown')
    if (evidence.completedActions?.has(line)) return row('complete')
    return row(held || evidence.heldActions?.has(line) ? 'held' : 'due')
  })
  return { outstanding, actions }
}

/** Read-only assessment of one resolved inventory record. It grants no permission to move it. */
export function evaluateRecord(record: RecordFacts, evidence: EligibilityEvidence) {
  const blockers = new Set<Blocker>()
  if (record.directory === 'archive' || record.archive) blockers.add('archived')
  if (record.diagnostics.length || !record.uuid || !record.assessment?.status)
    blockers.add('invalid')
  if (record.work) blockers.add('work')
  const effective = record.decisions.filter((d) => d.effective)
  const selected = effective.filter((d) => d.choice === 'selected')
  if (!selected.length || effective.some((d) => d.choice !== 'selected' && d.choice !== 'resumed'))
    blockers.add('decision')
  const attempts = attemptsOf(record, evidence)
  const cases: CaseResult[] = []
  const requirements = evidence.requirements ?? []
  for (const decision of selected) {
    const decisionId = decision.id
    if (!decisionId || !decision.cases.length) {
      blockers.add('cases')
      continue
    }
    for (const entry of decision.cases) {
      const caseId = entry.id
      if (!caseId) {
        blockers.add('cases')
        continue
      }
      const matches = requirements.filter((r) => r.decisionId === decisionId && r.caseId === caseId)
      if (matches.length > 1) blockers.add('cases')
      cases.push(evaluateCase(record, evidence, attempts, matches[0] ?? { decisionId, caseId }))
    }
  }
  if (
    !cases.length ||
    requirements.some(
      (r) => !cases.some((c) => c.decisionId === r.decisionId && c.caseId === r.caseId),
    )
  )
    blockers.add('cases')
  if (cases.some((c) => c.status !== 'passed' && c.status !== 'reused'))
    blockers.add('verification')
  const held =
    evidence.held ||
    effective.some((d) => d.choice === 'paused') ||
    attempts.some((a) => {
      if (!a.result.dispositions.some((d) => d.action === 'hold')) return false
      if (a.decisionId && !effective.some((d) => d.id === a.decisionId)) return false
      if (!a.build || !cases.length) return true
      return cases.some(
        (c) =>
          (!a.decisionId || c.decisionId === a.decisionId) &&
          (!c.target || c.target.build === a.build),
      )
    })
  if (held) blockers.add('hold')
  // A stage disposition or a scoped decision can block archival without stopping an
  // independent retest. Only an unscoped pause or stop applies to every instruction.
  const stopped = effective.some(
    (d) => !d.scope && (d.choice === 'paused' || d.choice === 'stopped'),
  )
  const { actions, outstanding } = deliveryPlan(record, evidence, stopped || !!evidence.held)
  if (outstanding) blockers.add('delivery')
  if (actions.some((a) => a.status !== 'complete')) blockers.add('action')
  return { eligible: !blockers.size, blockers: [...blockers], cases, actions }
}
