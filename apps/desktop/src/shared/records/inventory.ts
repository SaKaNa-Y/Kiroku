import type { Decision, Field, RecordFacts } from '@kiroku/records'
import { problem, pullRequest } from '@kiroku/records'

interface Project {
  projectId: string
  records: RecordFacts[]
}

function indexBy<T>(entries: T[], keyOf: (entry: T) => string | undefined) {
  const index = new Map<string, T[]>()
  for (const entry of entries) {
    const key = keyOf(entry)
    if (key === undefined) continue
    const group = index.get(key) ?? []
    group.push(entry)
    index.set(key, group)
  }
  return index
}

const limitScopes = new Set(['product-commit', 'product-delivery', 'pr-changes'])

function eligibleDecisions(record: RecordFacts, decisions: Map<string, Decision[]>) {
  const issues = record.diagnostics
  const protectedPR = new Map<Decision, string>()
  const deliveries = new Set(record.deliveries.map((d) => d.target && pullRequest(d.target.url)))
  const eligible = new Set<Decision>()
  for (const decision of record.decisions) {
    const { scope, choice, id, replaces } = decision
    if (!choice || !id || decisions.get(id)?.length !== 1 || scope === null || replaces === null)
      continue
    if (
      scope &&
      limitScopes.has(scope) &&
      (decision.cases.length || (choice !== 'paused' && choice !== 'resumed'))
    ) {
      problem(issues, decision, 'Decision', 'invalid-limit', scope)
      continue
    }
    if (choice === 'resumed' && !replaces) {
      problem(issues, decision, 'Decision', 'missing-predecessor')
      continue
    }
    if (scope === 'pr-changes') {
      const targets = new Set(decision.links.flatMap((link) => pullRequest(link.url) ?? []))
      const [pr] = targets
      if (targets.size !== 1 || !deliveries.has(pr)) {
        problem(issues, decision, 'Decision', 'invalid-limit-target')
        continue
      }
      protectedPR.set(decision, pr)
    }
    eligible.add(decision)
  }
  return { eligible, protectedPR }
}

function resolveReplacements(record: RecordFacts, decisions: Map<string, Decision[]>) {
  const issues = record.diagnostics
  const { eligible, protectedPR } = eligibleDecisions(record, decisions)
  const previous = new Map<Decision, Decision>()
  for (const decision of eligible) {
    const { replaces, choice } = decision
    if (!replaces) continue
    const prior = decisions.get(replaces)?.[0]
    if (!prior || !eligible.has(prior) || prior.scope !== decision.scope) {
      problem(issues, decision, 'Decision', 'unknown-predecessor', replaces)
    } else if (
      (choice === 'resumed' && prior.choice !== 'paused') ||
      (choice === 'rejected' && prior.choice !== 'rejected') ||
      protectedPR.get(decision) !== protectedPR.get(prior)
    ) {
      problem(issues, decision, 'Decision', 'invalid-replacement', replaces)
    } else {
      previous.set(decision, prior)
    }
  }
  const successors = indexBy([...previous.keys()], (decision) => decision.replaces ?? undefined)
  for (const [id, entries] of successors) {
    if (entries.length < 2) continue
    for (const entry of entries) {
      problem(issues, entry, 'Decision', 'competing-replacements', id)
      previous.delete(entry)
    }
  }

  linkPredecessors(record, previous)

  // Keep direct references even on broken chains. Walk each rooted chain once.
  const current: Decision[] = []
  for (const start of eligible) {
    if (start.replaces) continue
    let latest = start
    while (latest.id) {
      const next = successors.get(latest.id)
      if (next?.length !== 1) break
      latest = next[0]
    }
    // A fork leaves no single effective decision for this chain.
    if (latest.id && successors.has(latest.id)) continue
    if (latest.choice !== 'rejected') current.push(latest)
  }
  for (const choices of indexBy(current, (decision) => decision.scope ?? '').values()) {
    if (choices.length === 1) {
      const [decision] = choices
      decision.effective = true
      if (decision.choice === 'pending') record.decisionPending = true
    }
    if (choices.length > 1) {
      for (const choice of choices)
        problem(issues, choice, 'Decision', 'competing-decisions', choice.scope ?? undefined)
    }
  }
}

// Each decision now has at most one predecessor and one successor.
function linkPredecessors(record: RecordFacts, previous: Map<Decision, Decision>) {
  const visited = new Set<Decision>()
  for (const start of previous.keys()) {
    const chain = new Set<Decision>()
    let current: Decision | undefined = start
    while (current && !visited.has(current) && !chain.has(current)) {
      chain.add(current)
      current = previous.get(current)
    }
    const cycle = current && chain.has(current)
    for (const decision of chain) {
      visited.add(decision)
      const prior = previous.get(decision)
      if (cycle)
        problem(
          record.diagnostics,
          decision,
          'Decision',
          'replacement-cycle',
          decision.replaces ?? undefined,
        )
      else if (prior) decision.predecessor = prior.at
    }
  }
}

function resolveLocal(record: RecordFacts) {
  const issues = record.diagnostics
  const decisions = indexBy(record.decisions, (decision) => decision.id)
  const cases = new Map<string, Map<string, Field[]>>()
  for (const [id, choices] of decisions) {
    if (choices.length > 1) {
      for (const choice of choices) problem(issues, choice, 'Decision', 'duplicate-decision', id)
      continue
    }
    const [decision] = choices
    const byId = indexBy(decision.cases, (entry) => entry.id)
    for (const [caseId, entries] of byId) {
      if (entries.length > 1) {
        for (const entry of entries) problem(issues, entry, 'Case', 'duplicate-case', caseId)
      }
    }
    if (decision.choice && decision.choice !== 'pending' && !limitScopes.has(decision.scope ?? ''))
      cases.set(id, byId)
  }
  resolveReplacements(record, decisions)
  if (record.work && record.work.decisionId) {
    const choices = decisions.get(record.work.decisionId) ?? []
    if (
      choices.length !== 1 ||
      choices[0].choice !== 'selected' ||
      limitScopes.has(choices[0].scope ?? '')
    )
      problem(issues, record.work, 'Work', 'unknown-decision', record.work.decisionId)
  }
  for (const ref of record.sharedResults) {
    if (ref.decisionId && decisions.get(ref.decisionId)?.length !== 1) {
      problem(issues, ref, 'Shared result', 'unknown-decision', ref.decisionId)
      ref.decisionId = null
    }
  }
  for (const check of record.checks) {
    const id = check.group?.decisionId
    if (id && decisions.get(id)?.length !== 1)
      problem(issues, check, 'Check', 'unknown-decision', id)
    for (const result of check.results) {
      if (!result.status || !check.group?.phase || result.tool || !result.covers.length) continue
      if (!id) {
        problem(issues, result, 'Result', 'missing-decision')
        continue
      }
      if (decisions.get(id)?.length !== 1) continue
      for (const caseId of result.covers) {
        const matches = cases.get(id)?.get(caseId)
        if (matches?.length === 1) result.resolvedCases.push(matches[0].at)
        else problem(issues, result, 'Result', 'unknown-case', caseId)
      }
    }
  }
}

function resolveShared(records: RecordFacts[]) {
  const owners = indexBy(
    records.flatMap((record) =>
      record.checks.flatMap((check) =>
        check.results
          .filter((row) => row.share && row.tool && row.status && !row.covers.length)
          .map((row) => ({ record, row })),
      ),
    ),
    (entry) => entry.row.share,
  )
  for (const [name, entries] of owners) {
    if (entries.length > 1) {
      for (const { record, row } of entries)
        problem(record.diagnostics, row, 'Result', 'duplicate-owner', name)
    }
  }
  for (const record of records) {
    const references = indexBy(record.sharedResults, (ref) =>
      ref.decisionId === null ? undefined : ref.name && ref.name + '=' + (ref.decisionId ?? ''),
    )
    for (const entries of references.values()) {
      for (const ref of entries) {
        if (!ref.name) continue
        const candidates = owners.get(ref.name) ?? []
        if (entries.length > 1)
          problem(record.diagnostics, ref, 'Shared result', 'duplicate-reference', ref.name)
        else if (!candidates.length)
          problem(record.diagnostics, ref, 'Shared result', 'missing-owner', ref.name)
        else if (candidates.length > 1)
          problem(record.diagnostics, ref, 'Shared result', 'duplicate-owner', ref.name)
        else if (candidates[0].record === record)
          problem(record.diagnostics, ref, 'Shared result', 'self-reference', ref.name)
        else ref.owner = { recordRef: candidates[0].record.recordRef, at: candidates[0].row.at }
      }
    }
  }
}

// Resolve a fresh set of per-file facts. The same parses can serve a later inventory.
export function resolveInventory(sourceId: string, projects: Project[]) {
  const resolved = structuredClone(projects)
  const records = resolved.flatMap((project) => project.records)
  for (const [uuid, entries] of indexBy(records, (record) => record.uuid)) {
    if (entries.length === 1) continue
    for (const record of entries) {
      problem(record.diagnostics, record.ids[0], 'ID', 'duplicate-id', uuid)
      delete record.uuid
    }
  }
  for (const project of resolved) {
    for (const record of project.records) resolveLocal(record)
    resolveShared(project.records)
  }
  return { sourceId, projects: resolved }
}
