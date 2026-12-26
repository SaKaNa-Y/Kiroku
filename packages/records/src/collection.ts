import type { RecordFacts, RecordInput } from '#src/facts'
import type { ImportReport, Progress, ProjectDeclaration } from '#src/report'
import { isReferenceReason } from '#src/report'
import { resolveInventory } from '#src/inventory'
import { declaration, ImportFailure, SourceMismatch } from '#src/declaration'
import { parseRecord } from '#src/parser'

// The caller controls access to one root. Paths are relative to that root.
// Reject traversal and links, and report stable identities across both scans.
export interface CollectionSource {
  label: string
  directoryChain(path: string): Promise<string[]>
  listDirectory(
    path: string,
  ): Promise<{ name: string; identity: string; kind: 'directory' | 'file' | 'link' | 'other' }[]>
  readSourceFile(
    path: string,
    signal: AbortSignal,
  ): Promise<{ text: string; identity: string; digest: string; size: number }>
}

export type ParseBatch = (batch: RecordInput[]) => Promise<RecordFacts[]>
export interface ReadOptions {
  signal?: AbortSignal
  send?: (progress: Progress) => void
  expectedSourceId?: string
  begin?: (
    sourceId: string,
  ) => Promise<
    (
      inputs: RecordInput[],
      files: { projectId: string; path: string; digest: string }[],
    ) => Promise<RecordFacts[]>
  >
}

const categories = ['findings', 'improvements', 'explorations', 'archive'] as const
type Discovered = {
  path: string
  recordPath: string
  projectId: string
  directory: RecordInput['directory']
  number: string
}

type Observation = 'initial' | 'known'

function disappeared(error: { code?: string }) {
  return error.code === 'ENOENT' || error.code === 'ENOTDIR'
}

async function validateDirectories(
  root: CollectionSource,
  projects: ProjectDeclaration[],
  report: ImportReport,
  signal: AbortSignal,
  observation: Observation,
) {
  const roots = new Set<string>()
  const directories = new Set<string>()
  const parents = new Set<string>()
  for (const { path, projectId } of projects) {
    signal.throwIfAborted()
    const location = { file: 'records.json', field: 'path', projectId }
    const chain = await root.directoryChain(path).catch((error: { code?: string }) => {
      const changed = observation === 'known' && disappeared(error)
      throw new ImportFailure(report, {
        code: changed ? 'SOURCE_CHANGED' : 'INVALID_PATH',
        ...location,
      })
    })
    roots.add(chain[0])
    const id = chain.at(-1)!
    if (parents.has(id) || chain.some((part) => directories.has(part)))
      throw new ImportFailure(report, { code: 'OVERLAPPING_PROJECTS', ...location })
    directories.add(id)
    for (const ancestor of chain.slice(0, -1)) parents.add(ancestor)
  }
  return roots
}

async function discover(
  root: CollectionSource,
  projects: ProjectDeclaration[],
  report: ImportReport,
  signal: AbortSignal,
  manifestIdentity: string,
  observation: Observation,
) {
  const roots = await validateDirectories(root, projects, report, signal, observation)
  const files: Discovered[] = []
  const list = async (file: string) => {
    signal.throwIfAborted()
    const entries = await root.listDirectory(file).catch((error: { code?: string }) => {
      throw new ImportFailure(report, {
        code: disappeared(error) ? 'SOURCE_CHANGED' : 'UNREADABLE',
        file,
      })
    })
    return entries.toSorted((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
  }
  const entries = await list('')
  // A hard link shares the file identity but still needs its own report entry.
  const manifest =
    entries.find((entry) => entry.name === 'records.json') ??
    entries.find((entry) => entry.name.toLowerCase() === 'records.json')
  if (manifest?.identity !== manifestIdentity)
    throw new ImportFailure(report, { code: 'SOURCE_CHANGED', file: 'records.json' })
  for (const entry of entries) {
    if (entry !== manifest && !roots.has(entry.identity))
      report.ignored.push({ path: entry.name, reason: 'not-primary' })
  }
  for (const { projectId, path } of projects) {
    for (const entry of await list(path)) {
      const base = `${path}/${entry.name}`
      const directory = categories.find((name) => name === entry.name)
      if (!directory) {
        report.ignored.push({ path: base, reason: 'not-primary' })
        continue
      }
      if (entry.kind !== 'directory')
        throw new ImportFailure(report, { code: 'UNSAFE_PATH', projectId, file: base })
      for (const item of await list(base)) {
        const folder = `${base}/${item.name}`
        if (item.kind === 'link')
          throw new ImportFailure(report, { code: 'UNSAFE_PATH', projectId, file: folder })
        if (item.kind !== 'directory') {
          report.ignored.push({ path: folder, reason: 'unknown-item' })
          continue
        }
        const primary = (await list(folder)).find((child) => child.name === 'record.md')
        const file = `${folder}/record.md`
        if (!primary) {
          report.diagnostics.push({ code: 'MISSING_RECORD', projectId, file })
          continue
        }
        if (primary.kind !== 'file')
          throw new ImportFailure(report, { code: 'UNSAFE_PATH', projectId, file })
        files.push({
          projectId,
          path: file,
          recordPath: `${directory}/${item.name}/record.md`,
          directory,
          number: /^\d+/.exec(item.name)?.[0] ?? item.name,
        })
      }
    }
  }
  return files
}

async function scan(
  root: CollectionSource,
  signal: AbortSignal,
  send: (progress: Progress) => void,
  expectedSourceId?: string,
  begin?: ReadOptions['begin'],
) {
  const report: ImportReport = { root: root.label, diagnostics: [], ignored: [] }
  const read = async (file: string, observation: Observation = 'known') => {
    try {
      return await root.readSourceFile(file, signal)
    } catch (error) {
      signal.throwIfAborted()
      const failure = error as { code?: string }
      if (observation === 'initial' && failure.code === 'ENOENT')
        throw new ImportFailure(report, { code: 'MISSING_DECLARATION', file })
      const changed = observation === 'known' && disappeared(failure)
      throw new ImportFailure(report, { code: changed ? 'SOURCE_CHANGED' : 'UNREADABLE', file })
    }
  }
  const manifest = await read('records.json', 'initial')
  const { sourceId, projects } = declaration(manifest.text, report, expectedSourceId)
  // Missing or skipped items can change even when the primary records do not.
  // Publish the observations from the final scan and keep first-pass failures.
  const initial = { ...report, diagnostics: [...report.diagnostics], ignored: [] }
  const discovered = await discover(root, projects, initial, signal, manifest.identity, 'initial')
  const parse =
    (await begin?.(sourceId)) ?? (async (inputs: RecordInput[]) => inputs.map(parseRecord))
  const total = discovered.length
  const files = new Map<string, { path: string; digest: string; size: number }>()
  const byProject = new Map(projects.map((project) => [project.projectId, [] as RecordFacts[]]))
  const counts = {
    projects: projects.length,
    findings: 0,
    improvements: 0,
    explorations: 0,
    archive: 0,
  }
  const batchSize = 16
  let lastUpdate = performance.now()
  if (total) send({ stage: 'parsing', processed: 0, total })
  for (let i = 0; i < total; i += batchSize) {
    signal.throwIfAborted()
    const batch = discovered.slice(i, i + batchSize)
    const inputs = await Promise.all(
      batch.map(async ({ path, directory, number }) => {
        const { text, digest, size } = await read(path)
        const recordRef = crypto.randomUUID()
        files.set(recordRef, { path, digest, size })
        return { recordRef, directory, number, text }
      }),
    )
    signal.throwIfAborted()
    const parsed = parse(
      inputs,
      batch.map(({ projectId, recordPath }, i) => ({
        projectId,
        path: recordPath,
        digest: files.get(inputs[i].recordRef)!.digest,
      })),
    )

    const facts = await parsed.catch(() => {
      throw new ImportFailure(report, { code: 'WORKER_FAILED', file: batch[0].path })
    })
    signal.throwIfAborted()
    for (const [index, input] of inputs.entries()) {
      const fact = facts[index]
      const { projectId, path, directory, number } = batch[index]
      if (
        facts.length !== inputs.length ||
        fact?.recordRef !== input.recordRef ||
        fact.directory !== directory ||
        fact.number !== number ||
        files.get(fact.recordRef)?.path !== path
      )
        throw new ImportFailure(report, { code: 'INCONSISTENT_INVENTORY', file: path, projectId })
      byProject.get(projectId)!.push(fact)
      counts[directory]++
    }
    const processed = i + batch.length
    const now = performance.now()
    if (processed === total || now - lastUpdate >= 100) {
      send({ stage: 'parsing', processed, total })
      lastUpdate = now
    }
  }
  send({ stage: 'checking' })
  signal.throwIfAborted()
  const inventory = resolveInventory(
    sourceId,
    Array.from(byProject, ([projectId, records]) => ({ projectId, records })),
  )
  for (const { projectId, records } of inventory.projects) {
    for (const fact of records) {
      const file = files.get(fact.recordRef)!.path
      for (const { at, field, code, value } of fact.diagnostics)
        report.diagnostics.push({
          code: 'RECORD_FIELD',
          file,
          projectId,
          line: at.line,
          field,
          reason: code,
          reference: isReferenceReason(code) ? value : undefined,
        })
    }
  }

  // Recheck the primary paths and bytes after parsing. Equal totals cannot detect a rename.
  async function recheckManifest() {
    const rechecked = await read('records.json')
    if (rechecked.digest !== manifest.digest || rechecked.identity !== manifest.identity) {
      // This may be the final pass. Revoke a different source immediately,
      // while a partial save of the same declaration remains retryable.
      if (expectedSourceId !== undefined) {
        try {
          declaration(
            rechecked.text,
            { root: report.root, diagnostics: [], ignored: [] },
            expectedSourceId,
          )
        } catch (error) {
          if (!(error instanceof ImportFailure) || error instanceof SourceMismatch) throw error
        }
      }
      throw new ImportFailure(report, { code: 'SOURCE_CHANGED', file: 'records.json' })
    }
  }
  await recheckManifest()
  const current = await discover(root, projects, report, signal, manifest.identity, 'known')
  if (current.length !== total || current.some(({ path }, i) => path !== discovered[i].path))
    throw new ImportFailure(report, { code: 'SOURCE_CHANGED', file: '.' })
  const indexed = Array.from(files.values())
  for (let i = 0; i < indexed.length; i += batchSize) {
    await Promise.all(
      indexed.slice(i, i + batchSize).map(async ({ path, digest }) => {
        if ((await read(path)).digest !== digest)
          throw new ImportFailure(report, { code: 'SOURCE_CHANGED', file: path })
      }),
    )
  }
  // Directory and primary-file checks can span a branch switch.
  if (expectedSourceId !== undefined) await recheckManifest()
  signal.throwIfAborted()
  report.counts = counts
  return {
    sourceId,
    projects: projects.map((project) => ({
      ...project,
      recordCount: byProject.get(project.projectId)!.length,
    })),
    report,
    manifestDigest: manifest.digest,
    inventory,
    files,
  }
}

export async function readCollection(root: CollectionSource, options: ReadOptions = {}) {
  const {
    signal = new AbortController().signal,
    send = () => {},
    expectedSourceId,
    begin,
  } = options
  try {
    return await scan(root, signal, send, expectedSourceId, begin)
  } catch (error) {
    signal.throwIfAborted()
    if (
      error instanceof SourceMismatch ||
      !(error instanceof ImportFailure) ||
      error.message !== 'SOURCE_CHANGED'
    )
      throw error
    send({ stage: 'scanning' })
    return scan(root, signal, send, expectedSourceId, begin)
  }
}
