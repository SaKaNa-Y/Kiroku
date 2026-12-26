import type { ImportDiagnostic, ImportReport, ProjectDeclaration } from '#src/report'
import { visit } from 'jsonc-parser'
const excluded = new Set(['', '.', '..', '.git', '.venv', '__pycache__'])

export function validProjectPath(path: string) {
  return (
    !/[\\#\0]/.test(path) &&
    path.split('/').every((part) => !excluded.has(part.toLowerCase()) && !/^[A-Za-z]:/.test(part))
  )
}

export class ImportFailure extends Error {
  readonly report: ImportReport
  constructor(report: ImportReport, diagnostic: ImportDiagnostic) {
    super(diagnostic.code)
    this.report = report
    report.diagnostics.push(diagnostic)
  }
}

// A refresh must never retry a different source as if it were a partial save.
export class SourceMismatch extends ImportFailure {}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isId(value: unknown): value is string {
  return typeof value === 'string' && value !== '' && value.trim() === value
}

function repository(value: unknown): value is string {
  if (typeof value !== 'string' || /[\s\p{Cc}?#\\]/u.test(value)) return false
  const clone = /^git@([^/:@]+):(.+)$/.exec(value)
  const candidate = clone ? `ssh://git@${clone[1]}/${clone[2]}` : value
  if (!/^(https|ssh):\/\//i.test(candidate) || !URL.canParse(candidate)) return false
  const url = new URL(candidate)
  const authority = candidate.split('/')[2]
  if (authority.includes('@') && (url.protocol !== 'ssh:' || !/^git@[^@]+$/.test(authority)))
    return false
  if (
    (!url.hostname.includes('.') && !url.hostname.startsWith('[')) ||
    url.password ||
    /\/\.?\.?\//.test(candidate.slice(candidate.indexOf(authority) + authority.length))
  )
    return false
  const parts = url.pathname.slice(1).replace(/\/$/, '').split('/')
  if (url.hostname.toLowerCase().replace(/\.$/, '') === 'github.com' && parts.length !== 2)
    return false
  return parts.length >= 2 && parts.every((part) => part.length > 0 && !/%(?:2f|5c)/i.test(part))
}

function parseJson(text: string, report: ImportReport): unknown {
  const file = 'records.json'
  try {
    // JSON.parse enforces strict syntax. Its result alone loses repeated keys.
    const data: unknown = JSON.parse(text)
    const objects: Set<string>[] = []
    visit(text, {
      onObjectBegin() {
        objects.push(new Set())
      },
      onObjectProperty(name, _offset, _length, line) {
        const keys = objects.at(-1)!
        if (keys.has(name))
          throw new ImportFailure(report, { code: 'DUPLICATE_KEY', file, line: line + 1 })
        keys.add(name)
      },
      onLiteralValue(value, offset, length, line, _column, location) {
        // JSON.parse rounds some fractional values to the integer 1.
        if (typeof value !== 'number') return
        const path = location()
        if (
          path.length === 1 &&
          path[0] === 'schemaVersion' &&
          !/^-?\d+$/.test(text.slice(offset, offset + length))
        ) {
          throw new ImportFailure(report, {
            code: 'INVALID_DECLARATION',
            file,
            field: 'schemaVersion',
            line: line + 1,
          })
        }
      },
      onObjectEnd() {
        objects.pop()
      },
    })
    return data
  } catch (error) {
    if (error instanceof ImportFailure) throw error
    throw new ImportFailure(report, { code: 'INVALID_DECLARATION', file })
  }
}

export function declaration(text: string, report: ImportReport, expectedSourceId?: string) {
  const file = 'records.json'
  const data = parseJson(text, report)
  if (!isObject(data)) throw new ImportFailure(report, { code: 'INVALID_DECLARATION', file })
  if (expectedSourceId !== undefined && isId(data.id) && data.id !== expectedSourceId)
    throw new SourceMismatch(report, { code: 'SOURCE_CHANGED', file, field: 'id' })
  if (data.type !== 'records')
    throw new ImportFailure(report, { code: 'WRONG_TYPE', file, field: 'type' })
  report.type = 'records'
  if (typeof data.schemaVersion !== 'number' || !Number.isSafeInteger(data.schemaVersion))
    throw new ImportFailure(report, { code: 'INVALID_DECLARATION', file, field: 'schemaVersion' })
  report.version = data.schemaVersion
  if (report.version !== 1)
    throw new ImportFailure(report, {
      code: 'UNSUPPORTED_VERSION',
      file,
      field: 'schemaVersion',
      declaredVersion: report.version,
      supportedVersion: 1,
    })
  if (!isId(data.id)) throw new ImportFailure(report, { code: 'INVALID_ID', file, field: 'id' })
  if (!Array.isArray(data.projects))
    throw new ImportFailure(report, { code: 'INVALID_DECLARATION', file, field: 'projects' })

  const projects: ProjectDeclaration[] = []
  const ids = new Set<string>()
  for (const [index, project] of data.projects.entries()) {
    if (!isObject(project) || !isId(project.id))
      throw new ImportFailure(report, { code: 'INVALID_ID', file, field: `projects[${index}].id` })
    const { id: projectId, path, name, repositoryUrl } = project
    if (ids.has(projectId))
      throw new ImportFailure(report, { code: 'DUPLICATE_PROJECT', file, projectId, field: 'id' })
    ids.add(projectId)
    if (typeof path !== 'string' || !validProjectPath(path))
      throw new ImportFailure(report, { code: 'INVALID_PATH', file, projectId, field: 'path' })
    const item: ProjectDeclaration = { projectId, path, label: path }
    if (typeof name === 'string' && name.trim() && !/[\r\n\u2028\u2029]/.test(name))
      item.label = name
    else if (Object.hasOwn(project, 'name'))
      report.diagnostics.push({ code: 'INVALID_NAME', file, projectId, field: 'name' })
    if (repository(repositoryUrl)) item.repositoryUrl = repositoryUrl
    else if (Object.hasOwn(project, 'repositoryUrl'))
      report.diagnostics.push({
        code: 'INVALID_REPOSITORY',
        file,
        projectId,
        field: 'repositoryUrl',
      })
    projects.push(item)
  }
  return { sourceId: data.id, projects }
}
