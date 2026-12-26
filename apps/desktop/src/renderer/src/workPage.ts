export type WorkPage = { connection: string; project?: string; record?: string }
const key = 'kiroku.work-page'
// A navigation hint only. Resume still validates the remembered directory and source.
export function lastPage(): WorkPage | undefined {
  try {
    const value = JSON.parse(localStorage.getItem(key) ?? 'null')
    if (typeof value?.connection !== 'string') return
    return {
      connection: value.connection,
      project: typeof value.project === 'string' ? value.project : undefined,
      record: typeof value.record === 'string' ? value.record : undefined,
    }
  } catch {
    return
  }
}
export function rememberPage(connection?: string, project?: string, record?: string) {
  try {
    if (connection) localStorage.setItem(key, JSON.stringify({ connection, project, record }))
    else localStorage.removeItem(key)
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
