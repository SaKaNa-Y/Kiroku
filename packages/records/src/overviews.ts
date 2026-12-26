import { createHash } from 'node:crypto'
import { targetResolver } from '@kiroku/github-sync'
import type { readCollection } from '#src/collection'
import { validProjectPath } from '#src/declaration'
import { readSnapshot, targetUrl, type SnapshotEntry } from '#src/snapshot'
import { collectTargets } from '#src/targets'

type Collection = Awaited<ReturnType<typeof readCollection>>
type Project = Collection['inventory']['projects'][number]

const resolve = targetResolver()
const categories = ['findings', 'improvements', 'explorations', 'archive'] as const

function generated(path: string, body: string) {
  const digest = createHash('sha256').update(path).update('\0').update(body).digest('hex')
  return `<!-- Kiroku overview v1 sha256=${digest} -->\n\n${body}`
}

/** Check only paths returned by renderOverviews. The host must also recheck access,
 * file identity and the exact original bytes when it saves the batch. */
export function canReplaceOverview(path: string, text: string | null): boolean {
  if (!validProjectPath(path) || path.split('/').at(-1) !== 'README.md') return false
  if (text === null) return true
  const boundary = text.indexOf('\n\n')
  return boundary > 0 && text === generated(path, text.slice(boundary + 2))
}

function label(text: string) {
  return text.replace(/[\p{Cc}\u2028\u2029]/gu, ' ').replace(/[\\|`*_[\]<>~&!]/g, '\\$&')
}

function href(path: string) {
  return path
    .split('/')
    .map((part) => encodeURIComponent(part).replaceAll('(', '%28').replaceAll(')', '%29'))
    .join('/')
}

function deliveryRows(
  sourceId: string,
  project: Project,
  entries: ReadonlyMap<string, SnapshotEntry>,
) {
  const rows = new Map<string, string[]>()
  const counts = { open: 0, merged: 0, closed: 0 }
  const { targets } = collectTargets({ sourceId, projects: [project] }, resolve, true)
  for (const { ref, deliveries, waits } of targets) {
    const url = targetUrl(ref)
    const entry = entries.get(url)
    if (!entry) continue
    counts[entry.state]++
    const reasons = new Map<string, Set<string>>()
    function include(recordRef: string, reason: string) {
      const group = reasons.get(recordRef) ?? new Set<string>()
      group.add(reason)
      reasons.set(recordRef, group)
    }
    for (const { recordRef, role } of deliveries) include(recordRef, role)
    for (const { recordRef } of waits) include(recordRef, 'required merge')
    const kind = ref.kind === 'issue' ? 'Issue' : 'PR'
    const title = label(`${ref.repo.owner}/${ref.repo.name} ${kind} #${ref.number}`)
    const state = entry.isDraft ? 'open draft' : entry.state
    for (const [recordRef, reasonsForRecord] of reasons) {
      const parts = rows.get(recordRef) ?? []
      parts.push(
        `[${title}](${url}) (${[...reasonsForRecord].join(', ')}) · ${state} at ${entry.observedAt}`,
      )
      rows.set(recordRef, parts)
    }
  }
  return { rows, counts }
}

/** Use the proposed, authorized snapshot bytes for every project. A null value
 * means confirmed absence. Never infer absence from a failed read. */
export function renderOverviews(
  collection: Collection,
  files: ReadonlyMap<string, string | null>,
  introductions: ReadonlySet<string>,
): Map<string, string> {
  const { projects, inventory, report } = collection
  // Sync keeps records.json unchanged. Existing optional details use the reader's fallback.
  const blocking = report.diagnostics.some(
    ({ code }) => code !== 'INVALID_NAME' && code !== 'INVALID_REPOSITORY',
  )
  if (blocking || inventory.projects.length !== projects.length) {
    throw new Error('Resolve collection diagnostics before rebuilding overviews.')
  }
  const views = new Map<string, string>()
  const root = [
    '# Records',
    '',
    '## Projects',
    '',
    '| Project | Findings | Improvements | Explorations | Archived | Saved GitHub targets |',
    '| --- | ---: | ---: | ---: | ---: | --- |',
  ]
  const names = new Map<string, number>()
  for (const { label } of projects) names.set(label, (names.get(label) ?? 0) + 1)
  const indexed = new Set<string>()
  for (const [i, { projectId, path, label: name, recordCount }] of projects.entries()) {
    const project = inventory.projects[i]
    const output = path + '/README.md'
    if (
      !validProjectPath(path) ||
      views.has(output) ||
      project.projectId !== projectId ||
      project.records.length !== recordCount
    )
      throw new Error('Inconsistent project inventory.')
    const text = files.get(projectId)
    if (text === undefined) throw new Error('Missing snapshot input.')
    const snapshot = readSnapshot(text)
    if (snapshot.kind !== 'valid')
      throw new Error('Cannot rebuild from a damaged or unsupported snapshot.')
    const { rows, counts } = deliveryRows(collection.sourceId, project, snapshot.targets)
    const home = '../'.repeat(path.split('/').length) + 'README.md'
    const title = names.get(name) === 1 || name === path ? name : name + ' · ' + path
    const page = [`# ${label(title)}`, '', `[All projects](${home})`]
    if (introductions.has(projectId)) page.push('', '[Introduction](ABOUT.md)')
    if (rows.size)
      page.push(
        '',
        'Dates show when Kiroku observed each [saved GitHub status](github-status.json).',
      )
    const totals = []
    for (const category of categories) {
      const records = project.records.filter((record) => record.directory === category)
      totals.push(records.length)
      if (!records.length) continue
      page.push('', '## ' + category[0].toUpperCase() + category.slice(1), '')
      for (const record of records) {
        const file = collection.files.get(record.recordRef)
        const relative = file?.path.slice(path.length + 1) ?? ''
        const folder = relative.split('/')[1]
        if (
          !file ||
          !record.title ||
          !folder ||
          folder === '.' ||
          folder === '..' ||
          file.path !== `${path}/${category}/${folder}/record.md` ||
          indexed.has(file.path)
        )
          throw new Error('Inconsistent record inventory.')
        indexed.add(file.path)
        const caption = label(record.number + ' · ' + record.title)
        const assessment = record.archive?.outcome ?? record.assessment?.status
        if (!assessment) throw new Error('Missing record status.')
        page.push(`- [${caption}](${href(relative)}) · ${assessment}`)
        for (const row of rows.get(record.recordRef) ?? []) page.push('  - ' + row)
      }
    }
    if (!recordCount) page.push('', 'No records yet.')
    views.set(output, generated(output, page.join('\n') + '\n'))
    const summary = rows.size
      ? `${counts.open} open, ${counts.merged} merged, ${counts.closed} closed`
      : 'None'
    const link = `[${label(title)}](${href(output)})`
    root.push(`| ${link} | ${totals.join(' | ')} | ${summary} |`)
  }
  if (indexed.size !== collection.files.size) throw new Error('Incomplete record inventory.')
  views.set('README.md', generated('README.md', root.join('\n') + '\n'))
  return views
}
