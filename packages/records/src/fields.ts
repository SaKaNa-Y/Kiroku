import type { Decision, Diagnostic, Field, Group, Result, Reuse } from '#src/facts'
import type { Item } from '#src/markdown'

const localId = /^[a-z][a-z0-9-]*$/
const date = /^\d{4}-\d\d-\d\d$/
const commit =
  /^https:\/\/github\.com\/([^/?#]+\/[^/?#]+)\/(?:commit|pull\/\d+\/commits)\/([a-f0-9]{40})\/?(?:[?#]|$)/i

export function commitIdentity(url: string) {
  const match = commit.exec(url)
  if (match && /^[a-z0-9-]+\/[a-z0-9_.-]+$/i.test(match[1]))
    return (match[1] + '@' + match[2]).toLowerCase()
}

// A scoped limit (for example, on commits) need not stop an independent retest.
export function stopsActions(decision: Decision) {
  return (
    decision.effective &&
    !decision.scope &&
    (decision.choice === 'paused' || decision.choice === 'stopped')
  )
}

export function isDay(value: string) {
  if (!date.test(value)) return false
  const day = new Date(value)
  return !Number.isNaN(day.valueOf()) && day.toISOString().startsWith(value)
}

export function problem(
  list: Diagnostic[],
  item: Field,
  field: string,
  code: string,
  value?: string,
) {
  list.push({ at: item.at, field, code, value })
}

function attributes(
  list: Diagnostic[],
  field: Field,
  label: string,
  start: number,
  names: string[],
) {
  const attrs = new Map<string, string | undefined>()
  for (const value of field.values.slice(start)) {
    const index = value.indexOf('=')
    const name = index < 0 ? value : value.slice(0, index)
    const content = index < 0 ? '' : value.slice(index + 1)
    if (!names.includes(name)) {
      problem(list, field, label, 'invalid-attribute', value)
    } else if (!content || attrs.has(name)) {
      problem(list, field, label, 'invalid-attribute', value)
      attrs.set(name, undefined)
    } else {
      attrs.set(name, content)
    }
  }
  return Object.fromEntries(attrs)
}

type FieldValue = [list: Diagnostic[], field: Field, name: string, value: string | undefined]

function valid(...args: FieldValue): string | undefined
function valid<const T extends string>(...args: [...FieldValue, T[]]): T | undefined
function valid(
  list: Diagnostic[],
  field: Field,
  name: string,
  value: string | undefined,
  choices?: string[],
) {
  if (value && (choices ? choices.includes(value) : localId.test(value))) return value
  problem(list, field, name, 'invalid-value', value)
}

function optionalReference(
  list: Diagnostic[],
  field: Field,
  label: string,
  attrs: Record<string, string | undefined>,
  key: string,
) {
  if (!(key in attrs)) return
  if (!attrs[key]) return null
  return valid(list, field, label, attrs[key]) ?? null
}

export function readSummary(list: Diagnostic[], label: string, field: Field) {
  const [first, second] = field.values
  switch (label) {
    case 'Assessment': {
      const status = valid(list, field, label, first, [
        'confirmed',
        'suspected',
        'proposed',
        'disproved',
        'unknown',
      ])
      const attrs = attributes(list, field, label, 1, ['recommend', 'recommend-scope'])
      const recommendation =
        attrs.recommend && valid(list, field, label, attrs.recommend, ['no-change'])
      const scope = attrs['recommend-scope']
      if (scope && !recommendation) problem(list, field, label, 'scope-without-advice', scope)
      if ('recommend-scope' in attrs && (!recommendation || !valid(list, field, label, scope)))
        return { assessment: { ...field, status } }
      return { assessment: { ...field, status, recommendation, scope } }
    }
    case 'Archive': {
      const kind = valid(list, field, label, first, ['finding', 'improvement', 'exploration'])
      const outcome = valid(list, field, label, second, [
        'resolved',
        'unresolved',
        'partial',
        'unknown',
      ])
      const { on } = attributes(list, field, label, 2, ['on'])
      if (on && !isDay(on)) problem(list, field, label, 'invalid-date', on)
      return { archive: { ...field, kind, outcome, on: on && isDay(on) ? on : undefined } }
    }
    case 'Work': {
      const attrs = attributes(list, field, label, 0, ['for'])
      return { work: { ...field, decisionId: valid(list, field, label, attrs.for) } }
    }
    case 'Priority':
      valid(list, field, label, first, ['suggested', 'chosen'])
      if (!second || field.values.length !== 2) problem(list, field, label, 'invalid-value', second)
      return { priority: field }
    case 'Options':
      return { options: field }
    case 'Risk':
      if (!first || field.values.length !== 1) problem(list, field, label, 'invalid-value', first)
      return { risk: field }
  }
}

export function pullRequest(url: string) {
  return /^https?:\/\/github\.com\/([^/?#]+\/[^/?#]+\/pull\/\d+)(?:[/?#]|$)/i
    .exec(url)?.[1]
    .toLowerCase()
}

function isDeliveryTarget(url: string) {
  if (/^https?:\/\//i.test(url)) return URL.canParse(url)
  return !/^(?:[a-z][a-z\d+.-]*:|\/|#$)/i.test(url) && !url.includes('\\')
}

export function readDelivery(list: Diagnostic[], field: Field) {
  const role = valid(list, field, 'Delivery', field.values[0], [
    'fix',
    'alternative',
    'reproduction',
    'reference',
  ])
  const ownership = valid(list, field, 'Delivery', field.values[1], ['ours', 'external', 'unknown'])
  const target = field.links[0]
  const delivery = { ...field, role, ownership }
  if (!target?.url) {
    problem(list, field, 'Delivery', 'missing-target')
    return delivery
  }
  if (!isDeliveryTarget(target.url)) {
    problem(list, field, 'Delivery', 'invalid-target')
    return delivery
  }
  const first = pullRequest(target.url)
  if (
    first &&
    field.links.some((link) => {
      const other = pullRequest(link.url)
      return other && other !== first
    })
  ) {
    problem(list, field, 'Delivery', 'multiple-pull-requests')
    return delivery
  }
  return { ...delivery, target }
}

export function readAction(list: Diagnostic[], field: Field) {
  // Existing instructions can contain unrelated inline code in their prose.
  const declarations = field.values.slice(1).filter((value) => value.startsWith('build='))
  const attrs = attributes(list, { ...field, values: declarations }, 'Next action', 0, ['build'])
  return {
    ...field,
    build: localBuild(list, field, 'Next action', attrs),
    when: valid(list, field, 'Next action', field.values[0], ['now', 'after-merge']),
  }
}

function checkParagraphs(list: Diagnostic[], item: Item, label: string) {
  for (const paragraph of item.paragraphs) {
    const { field } = paragraph
    if (paragraph.label === label && (field.values.length || field.links.length))
      problem(list, field, label, 'missing-list-marker')
  }
}

export function readDecision(list: Diagnostic[], item: Item, day: string): Decision {
  const { field, children } = item
  const choice = valid(list, field, 'Decision', field.values[0], [
    'pending',
    'selected',
    'deferred',
    'paused',
    'resumed',
    'rejected',
    'stopped',
  ])
  const attrs = attributes(list, field, 'Decision', 1, ['id', 'by', 'scope', 'replaces'])
  const id = valid(list, field, 'Decision', attrs.id)
  const scope = optionalReference(list, field, 'Decision', attrs, 'scope')
  const replaces = optionalReference(list, field, 'Decision', attrs, 'replaces')
  checkParagraphs(list, item, 'Case')
  const cases = children.flatMap((child) => {
    if (child.label !== 'Case') {
      problem(list, child.field, 'Decision', 'invalid-child')
      return []
    }
    const caseId = valid(list, child.field, 'Case', child.field.values[0])
    if (choice === 'pending') problem(list, child.field, 'Case', 'pending-decision')
    return [{ ...child.field, id: caseId }]
  })
  return { ...field, day, choice, id, scope, by: attrs.by, replaces, cases }
}

export function readGroup(list: Diagnostic[], field: Field, day: string): Group {
  const phase = valid(list, field, 'Group', field.values[0], [
    'baseline',
    'patch',
    'integrated',
    'release',
  ])
  const attrs = attributes(list, field, 'Group', 1, ['for'])
  const decisionId = attrs.for && valid(list, field, 'Group', attrs.for)
  const commits = field.links.filter((link) => commit.test(link.url))
  if (commits.length > 1) problem(list, field, 'Group', 'multiple-commits')
  return { ...field, phase, day, decisionId, commit: commits.length === 1 ? commits[0] : undefined }
}

function readDisposition(list: Diagnostic[], field: Field) {
  const [stage, action] = field.values[0]?.split('=') ?? []
  const reason = field.values[1]
  const { by, on } = attributes(list, field, 'Disposition', 2, ['by', 'on'])
  const basis = field.links[0]
  if (
    !['review', 'merge', 'integration', 'release'].includes(stage) ||
    !['hold', 'continue'].includes(action) ||
    !reason ||
    !localId.test(reason) ||
    !by ||
    !on ||
    !isDay(on) ||
    !basis?.url ||
    field.values[0] !== stage + '=' + action
  ) {
    problem(list, field, 'Disposition', 'invalid-value')
    return field
  }
  return { ...field, stage, action, reason, by, on, basis }
}

function readResult(list: Diagnostic[], item: Item): Result {
  const { field, children, label } = item
  const status = valid(list, field, 'Result', label ? undefined : field.values[0], [
    'passed',
    'failed',
    'blocked',
    'skipped',
    'untested',
  ])
  const attrs = attributes(list, field, 'Result', 1, [
    'covers',
    'tool',
    'errors',
    'share',
    'conditions',
    'id',
  ])
  const covers = attrs.covers?.split(',') ?? []
  const tool = attrs.tool && valid(list, field, 'Result', attrs.tool)
  const share = attrs.share && valid(list, field, 'Result', attrs.share)
  const hasCases = 'covers' in attrs
  const hasTool = 'tool' in attrs
  const id = attrs.id && valid(list, field, 'Result', attrs.id)
  let conditions = attrs.conditions
  if (
    conditions &&
    (!hasCases || hasTool || !localId.test(conditions) || conditions === 'unknown')
  ) {
    problem(list, field, 'Result', 'invalid-attribute', conditions)
    conditions = undefined
  }
  const invalidCoverage =
    hasCases === hasTool ||
    (hasCases && !attrs.covers) ||
    (hasTool && !tool) ||
    ('share' in attrs && !tool) ||
    new Set(covers).size !== covers.length ||
    covers.some((id) => !localId.test(id))
  if (invalidCoverage) problem(list, field, 'Result', 'invalid-coverage')
  let errors = attrs.errors === undefined ? undefined : Number(attrs.errors)
  if (attrs.errors && (!/^\d+$/.test(attrs.errors) || !Number.isSafeInteger(errors))) {
    problem(list, field, 'Result', 'invalid-errors', attrs.errors)
    errors = undefined
  }
  checkParagraphs(list, item, 'Disposition')
  const dispositions: Result['dispositions'] = []
  for (const child of children) {
    if (child.label !== 'Disposition') {
      problem(list, child.field, 'Result', 'invalid-child')
      continue
    }
    const disposition = readDisposition(list, child.field)
    if (
      (status !== 'failed' && status !== 'blocked') ||
      ('stage' in disposition && dispositions.some((d) => d.stage === disposition.stage))
    ) {
      problem(list, child.field, 'Disposition', 'invalid-parent')
    }
    dispositions.push(disposition)
  }
  const coverage = invalidCoverage ? { covers: [] } : { covers, tool, share }
  return { ...field, status, id, conditions, ...coverage, errors, dispositions, resolvedCases: [] }
}

export function readCheck(list: Diagnostic[], item: Item, group?: Group) {
  const { field, children } = item
  const results = children.map((child) => readResult(list, child))
  if (!group) problem(list, field, 'Check', 'missing-group')
  if (!group?.commit && !field.links.some((link) => link.url))
    problem(list, field, 'Check', 'missing-target')
  if (!results.length) problem(list, field, 'Check', 'missing-result')
  const attrs = attributes(list, field, 'Check', 0, ['build'])
  let build = localBuild(list, field, 'Check', attrs)
  if (build && group?.commit) {
    problem(list, field, 'Check', 'invalid-attribute', build)
    build = null
  }
  return { ...field, group, results, build }
}

export function readShared(list: Diagnostic[], field: Field) {
  const name = valid(list, field, 'Shared result', field.values[0])
  const attrs = attributes(list, field, 'Shared result', 1, ['for'])
  const decisionId = optionalReference(list, field, 'Shared result', attrs, 'for')
  return { ...field, name, decisionId }
}

function localBuild(
  list: Diagnostic[],
  field: Field,
  label: string,
  attrs: Record<string, string | undefined>,
) {
  const build = optionalReference(list, field, label, attrs, 'build')
  if (build === 'unknown' || build === 'latest') {
    problem(list, field, label, 'invalid-attribute', build)
    return null
  }
  return build
}

export function readReuse(list: Diagnostic[], item: Item, group?: Group): Reuse | undefined {
  const { field, children } = item
  const [reference, ...basis] = children
  const before = list.length
  const build = localBuild(list, field, 'Reuse', attributes(list, field, 'Reuse', 0, ['build']))
  const attrs = reference && attributes(list, reference.field, 'Reuse', 0, ['covers', 'from'])
  const caseId = attrs && valid(list, reference.field, 'Reuse', attrs.covers)
  const from = attrs && valid(list, reference.field, 'Reuse', attrs.from)
  const links = basis.flatMap((child) => child.field.links)
  const description = basis
    .map((child) => child.field.description)
    .join(' ')
    .trim()
  const inline =
    basis.length === 2 &&
    basis[0].label === 'Change' &&
    basis[1].label === 'Reason' &&
    basis.every((child) => child.hasProse)
  const comparison = basis.length === 1 && !basis[0].label && links.length === 1
  if (
    !group?.decisionId ||
    !group.phase ||
    group.commit ||
    !build ||
    !caseId ||
    !from ||
    reference.label ||
    children.some((child) => child.children.length) ||
    list.length !== before ||
    (!inline && !comparison)
  ) {
    problem(list, field, 'Reuse', 'invalid-value')
    return
  }
  return {
    ...field,
    build,
    group,
    caseId,
    inline,
    from,
    decisionId: group.decisionId,
    phase: group.phase,
    links,
    description,
  }
}
