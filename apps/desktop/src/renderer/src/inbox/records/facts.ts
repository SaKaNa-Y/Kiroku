import type { CollectionView, RecordLink } from '../../../../shared/bridge'
import type { ArchiveCorrection, SyncState } from '../../../../shared/sync'
import { reasons, type HomeItem, type Project } from '../../homeItems'

export function baseline(items: HomeItem[]) {
  const result = { total: 0, decisionPending: 0, reviewHold: 0, conflict: 0 }
  for (const { record } of items) {
    if (record.lifecycle !== 'active') continue
    const flags = reasons.filter((reason) => record[reason])
    if (flags.length) result.total++
    for (const reason of flags) result[reason]++
  }
  return result
}

type Kind = 'correction' | 'decision' | 'hold' | 'conflict' | 'ready' | 'closed'
interface Fact {
  kind: Kind
  correction?: ArchiveCorrection
  state?: 'active' | 'inactive' | 'open' | 'merged' | 'closed'
  line?: number
  evidence?: number[]
  requiresSync?: boolean
  observed?: boolean
  text?: string
  link?: RecordLink
  latest?: 'decided' | 'continued' | 'waiting' | 'reopened' | 'merged'
}

export interface Destination extends HomeItem {
  repo?: string
  facts: Map<string, Fact>
}

function repository(project: Project, view: CollectionView) {
  const address = project.repositoryUrl
  if (address) {
    const match =
      /^(?:https:\/\/github\.com(?::0*443)?\/|ssh:\/\/(?:git@)?github\.com\/|git@github\.com:)([\w-]+\/[\w.-]+)\/?$/i.exec(
        address,
      )
    return match?.[1].toLowerCase().replace(/\.git$/, '')
  }
  const invalid = view.report.diagnostics.some(
    (item) => item.projectId === project.projectId && item.field === 'repositoryUrl',
  )
  if (!invalid)
    return /^github\.com\/([\w-]+\/[\w.-]+)$/i.exec(project.projectId)?.[1].toLowerCase()
}

export function scopes(view: CollectionView) {
  const repos = new Map(view.projects.map((p) => [p.projectId, repository(p, view)]))
  return {
    repositories: [...new Set([...repos.values()].filter((r) => r !== undefined))],
    linked: [...new Set(view.recordLinks?.map((l) => l.repo.toLowerCase() + '#' + l.target))],
    repos,
  }
}

function attention({ record, facts }: Destination) {
  const work = record.work
  if (!work) return
  const texts = new Map(work.lines.attention.map((line, i) => [line, work.attention[i]]))
  for (const { id, line, pending, answer } of work.questions ?? []) {
    if (!id) continue
    facts.set('decision/' + id, {
      kind: 'decision',
      line,
      text: texts.get(line),
      state: pending ? 'active' : 'inactive',
      evidence: answer ? [answer] : undefined,
      latest: answer ? 'decided' : undefined,
    })
  }
  for (const { id, line, hold, conflictLines, holdLines, continued } of work.checks ?? []) {
    if (!id) continue
    // A case can outlive the build its result belonged to. The case label
    // alone cannot acknowledge that result or clear its reminder.
    const target = (evidence: number[]) => ({
      line: evidence.length ? line : undefined,
      text: texts.get(line),
      evidence,
    })
    facts.set('hold/' + id, {
      ...target(hold ? holdLines : continued),
      kind: 'hold',
      state: hold ? 'active' : 'inactive',
      latest: !hold && continued.length ? 'continued' : undefined,
    })
    facts.set('conflict/' + id, {
      ...target(conflictLines),
      kind: 'conflict',
      state: conflictLines.length ? 'active' : 'inactive',
    })
  }
  // A tool-level hold can apply without any case. In that situation
  // the overview remains available but cannot acknowledge a passage.
  if (record.reviewHold && !work.checks?.some((c) => c.hold))
    facts.set('hold/tool', { kind: 'hold', state: 'active' })
  else facts.set('hold/tool', { kind: 'hold', state: 'inactive' })
}

const location = (uuid: string, line: number) => uuid + '/' + line

export function collect(
  view: CollectionView,
  items: HomeItem[],
  sync?: Pick<SyncState, 'waits' | 'reminders' | 'corrections'>,
) {
  const { repos } = scopes(view)
  const byId = new Map<string, Destination>()
  const waits = new Map<string, RecordLink[]>()
  for (const link of view.recordLinks ?? []) {
    if (!link.uuid || !link.pull || link.archived) continue
    for (const { role, line } of link.roles) {
      if (role !== 'wait') continue
      const id = location(link.uuid, line)
      const group = waits.get(id) ?? []
      group.push(link)
      waits.set(id, group)
    }
  }
  const states = new Map(sync?.waits?.map((w) => [location(w.uuid, w.line) + '/' + w.url, w.state]))
  const due = new Set(
    sync?.reminders?.filter((r) => !r.closed).map((r) => location(r.uuid, r.line)),
  )
  for (const { record, project } of items) {
    const { uuid, work } = record
    if (!uuid || record.duplicateUuid || !work) continue
    const target: Destination = {
      record,
      project,
      repo: repos.get(project.projectId),
      facts: new Map(),
    }
    byId.set(uuid, target)
    if (record.lifecycle === 'archived') {
      for (const change of sync?.corrections ?? []) {
        if (change.uuid !== uuid || change.gap || !change.cases.length) continue
        target.facts.set('correction/' + change.id, {
          kind: 'correction',
          correction: change,
          state: 'active',
          requiresSync: true,
          observed: true,
          line: change.cases[0].line,
          evidence: [change.cases[0].resultLine],
        })
      }
    }
    attention(target)
    // Next actions have no v1 ID. Resolve only a unique instruction.
    // Reordering a list cannot give a different step an old notification.
    const lines = [...work.lines.actions, ...work.lines.waiting].sort((a, b) => a - b)
    const occurrences = new Map<string, number>()
    for (const id of Object.values(work.stepIds))
      occurrences.set(id, (occurrences.get(id) ?? 0) + 1)
    for (const line of lines) {
      const id = work.stepIds[line]
      if (!id || occurrences.get(id) !== 1) continue
      const pos = work.lines.actions.indexOf(line)
      const now = pos !== -1
      const text = now ? work.now[pos] : work.waiting[work.lines.waiting.indexOf(line)]
      const key = location(uuid, line)
      const links = waits.get(key)?.filter((l) => l.recordRef === record.recordRef) ?? []
      const direct = links.length === 1 ? links[0] : undefined
      const ready = now || due.has(key)
      const step = 'step/' + id
      for (const link of links) {
        const state = states.get(key + '/' + link.url)
        target.facts.set(step + '/' + link.url, {
          kind: 'closed',
          line,
          text,
          link,
          state,
          latest: state === 'open' ? 'reopened' : state === 'merged' ? 'merged' : undefined,
        })
      }
      const known = links.every((link) => states.has(key + '/' + link.url))
      target.facts.set(step, {
        kind: 'ready',
        requiresSync: !now && links.length > 0,
        observed: links.length > 0 && known,
        line,
        text,
        state: ready ? 'active' : known ? 'inactive' : undefined,
        latest: known && !ready ? 'waiting' : undefined,
        // The scheduler evaluates builds and holds. A link alone never
        // establishes readiness or attributes a multi-PR change to one PR.
        link: direct && states.get(key + '/' + direct.url) === 'merged' ? direct : undefined,
      })
    }
  }
  return byId
}
