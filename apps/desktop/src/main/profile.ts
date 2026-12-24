import { isAbsolute, join } from 'node:path'

export function profilePath(appData: string, packaged: boolean, dev: boolean, override?: string) {
  if (packaged) return join(appData, 'Kiroku')
  if (override) {
    if (!isAbsolute(override)) throw new Error('KIROKU_DATA_DIR must be an absolute path')
    return override
  }
  return join(appData, dev ? 'Kiroku Dev' : 'Kiroku Preview')
}
