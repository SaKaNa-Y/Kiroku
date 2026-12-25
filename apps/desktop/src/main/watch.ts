import type { ActiveCollection } from './collection'
import type { FSWatcher } from 'chokidar'
import { destination } from './evidence'
import { relative, posix } from 'node:path'
import { watch } from 'chokidar'

function scope(active: ActiveCollection, projects: string[]) {
  const paths = new Set(projects)
  for (const project of active.inventory.projects) {
    for (const record of project.records) {
      const owner = active.files.get(record.recordRef)!.path
      for (const { url } of record.links) {
        const target = destination(owner, url)
        if (target && !projects.some((p) => target.path.startsWith(p + '/'))) paths.add(target.path)
      }
    }
  }
  return [...paths].sort()
}
function observe({ root }: ActiveCollection, projects: string[]) {
  const allowed = new Set(projects)
  const parents = new Set<string>()
  for (const path of allowed)
    for (let p = posix.dirname(path); p !== '.'; p = posix.dirname(p)) parents.add(p)
  return watch(root.path, {
    ignoreInitial: true,
    followSymlinks: false,
    ignored: (path, stats) => {
      const file = relative(root.path, path)
      if (!file || file === 'records.json') return false
      if (parents.has(file) || allowed.has(file)) return false
      const name = posix.basename(file)
      if (
        file.split('/').includes('.git') ||
        name === '.DS_Store' ||
        (stats?.isFile() && /^\.?#|~$|\.(swp|tmp)$/.test(name))
      )
        return true
      for (let p = file; p !== '.'; p = posix.dirname(p)) if (allowed.has(p)) return false
      return true
    },
  })
}

// A notice is a hint. Only a refresh can publish the next view.
export class CollectionWatch {
  private paths: string[] = []
  private handle?: FSWatcher
  private active?: ActiveCollection
  private timer?: ReturnType<typeof setTimeout>
  private pending = false
  private failed = false
  private scanning = false
  private revision = 0
  private closing = Promise.resolve()
  constructor(
    private readonly notify: (viewId: string, failed?: boolean | 'revoked') => void,
    private readonly start = observe,
  ) {}
  private status(failed: boolean) {
    this.failed = failed
    if (this.active) this.notify(this.active.view.viewId, failed)
  }
  private schedule() {
    clearTimeout(this.timer)
    if (!this.pending || this.scanning) return
    this.timer = setTimeout(() => {
      if (this.active && this.pending && !this.scanning) {
        this.notify(this.active.view.viewId)
        // Keep one pending change until the window actually starts a refresh.
        this.schedule()
      }
    }, 500)
  }
  changed() {
    if (!this.active) return
    this.revision++
    this.pending = true
    this.schedule()
  }
  begin(refresh: boolean) {
    this.scanning = true
    if (refresh) this.consume()
    return this.revision
  }
  consume() {
    clearTimeout(this.timer)
    this.pending = false
    return this.revision
  }
  changedSince(revision: number) {
    return this.revision !== revision
  }
  finish() {
    this.scanning = false
    this.schedule()
  }
  // A branch switch can install the new manifest before its directories.
  follow(projects: string[], active = this.active) {
    if (!active) return
    const paths = scope(active, projects)
    if (paths.length === this.paths.length && paths.every((path, i) => path === this.paths[i]))
      return
    this.paths = paths
    if (this.handle) {
      this.stop()
      this.retry()
    }
  }
  publish(active: ActiveCollection, opening: boolean) {
    const paths = active.view.projects.map((p) => p.path)
    if (!opening && this.active) {
      this.follow(paths, active)
      this.active = active
      this.status(this.failed)
      return
    }
    this.close()
    this.paths = scope(active, paths)
    this.active = active
    this.retry()
  }
  retry() {
    const active = this.active
    if (!active || this.handle) return
    try {
      const handle = (this.handle = this.start(active, this.paths))
      handle.on('all', (event, path) => {
        if (this.handle !== handle) return
        if (event === 'unlinkDir' && path === active.root.path) {
          this.stop()
          this.status(true)
        }
        this.changed()
      })
      handle.once('ready', () => {
        if (this.handle !== handle) return
        this.status(false)
        // Reconcile the gap between initial scan and watcher readiness.
        this.pending = true
        this.schedule()
      })
      handle.on('error', () => {
        if (this.handle !== handle) return
        this.stop()
        this.status(true)
        this.changed()
      })
    } catch {
      this.status(true)
    }
  }
  private stop() {
    const handle = this.handle
    this.handle = undefined
    if (handle)
      this.closing = Promise.all([this.closing, handle.close()]).then(
        () => {},
        () => {
          console.warn('Could not close the collection watcher.')
        },
      )
  }
  revoke() {
    if (this.active) this.notify(this.active.view.viewId, 'revoked')
    this.close()
  }
  close() {
    this.active = undefined
    this.stop()
    this.consume()
    this.failed = false
    this.scanning = false
    return this.closing
  }
}
