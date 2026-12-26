type Dashboard = 'home' | 'overview' | 'progress' | 'all'
export type WorkPage = {
  folder?: import('./Overview').Folder
  dashboard?: Dashboard
  connection: string
  project?: string
  record?: string
}
const key = 'kiroku.work-page'
// A navigation hint only. Resume still validates the remembered directory and source.
export function lastPage(): WorkPage | undefined {
  try {
    const value = JSON.parse(localStorage.getItem(key) ?? 'null')
    if (typeof value?.connection !== 'string') return
    return {
      connection: value.connection,
      folder: ['records', 'findings', 'explorations', 'improvements', 'archive'].includes(
        value.folder,
      )
        ? value.folder
        : undefined,
      dashboard: ['home', 'overview', 'progress', 'all'].includes(value.dashboard)
        ? value.dashboard
        : undefined,
      project: typeof value.project === 'string' ? value.project : undefined,
      record: typeof value.record === 'string' ? value.record : undefined,
    }
  } catch {
    return
  }
}
export function rememberPage(
  connection?: string,
  project?: string,
  record?: string,
  dashboard?: Dashboard,
  folder?: WorkPage['folder'],
) {
  try {
    if (connection) {
      localStorage.setItem(key, JSON.stringify({ connection, project, record, dashboard, folder }))
      if (project && record) localStorage.setItem(lastRecordKey(connection, project), record)
    } else localStorage.removeItem(key)
  } catch {
    // Reading offline must still work when browser storage is unavailable.
  }
}

const tutorialKey = 'kiroku.calendar-tutorial'
export function tutorialStatus() {
  try {
    return localStorage.getItem(tutorialKey)
  } catch {
    return 'skip'
  }
}
export function markTutorial(status: string) {
  try {
    localStorage.setItem(tutorialKey, status)
  } catch {
    // Avoid automatic creation if onboarding history cannot be saved.
    return false
  }
  return true
}

function lastRecordKey(connection: string, project: string) {
  return 'kiroku.last-record.' + JSON.stringify([connection, project])
}

export function lastRecord(connection: string | undefined, project: string) {
  try {
    return connection
      ? (localStorage.getItem(lastRecordKey(connection, project)) ?? undefined)
      : undefined
  } catch {
    return undefined
  }
}
