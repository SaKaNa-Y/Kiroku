import type { ReaderLayout } from '../shared/bridge'
import type { Rectangle } from 'electron'
import { readFile, lstat } from 'node:fs/promises'
import { join } from 'node:path'
import writeFileAtomic from 'write-file-atomic'
import * as z from 'zod/mini'

const width = (min: number, max: number) => z.number().check(z.minimum(min), z.maximum(max))
const panes = z.strictObject({
  sidebar: width(150, 280),
  results: width(200, 420),
  collapsed: z.boolean(),
})
const request = z.union([
  z.strictObject({ kind: z.literal('read') }),
  z.strictObject({ kind: z.literal('save'), panes }),
])
const bounds = z.strictObject({
  x: z.int32(),
  y: z.int32(),
  width: z.int32().check(z.minimum(1)),
  height: z.int32().check(z.minimum(1)),
})
const schema = z.strictObject({
  version: z.literal(1),
  panes,
  window: z.optional(z.strictObject({ bounds, fullScreen: z.boolean() })),
})
type Layout = z.infer<typeof schema>
export const minimum = { minWidth: 560, minHeight: 480 }

export function fitWindow(saved: Rectangle, area: Rectangle) {
  const width = Math.min(Math.max(saved.width, minimum.minWidth), area.width)
  const height = Math.min(Math.max(saved.height, minimum.minHeight), area.height)
  return {
    width,
    height,
    x: Math.max(area.x, Math.min(saved.x, area.x + area.width - width)),
    y: Math.max(area.y, Math.min(saved.y, area.y + area.height - height)),
  }
}

export class LayoutStore {
  private state: Layout = { version: 1, panes: { sidebar: 160, results: 250, collapsed: false } }
  private readonly path: string
  private tail = Promise.resolve()
  private writable = true

  constructor(profile: string) {
    this.path = join(profile, 'layout.json')
  }

  async load() {
    try {
      const stat = await lstat(this.path)
      if (!stat.isFile() || stat.size > 4096) throw new Error('Invalid layout')
      this.state = schema.parse(JSON.parse(await readFile(this.path, 'utf8')))
    } catch (error) {
      // Keep unreadable and future versions intact. Layout never gates startup.
      this.writable = (error as NodeJS.ErrnoException).code === 'ENOENT'
    }
  }
  get window() {
    return this.state.window
  }
  get panes() {
    return this.state.panes
  }

  async handle(...args: unknown[]) {
    const input = request.safeParse(args[0])
    if (args.length !== 1 || !input.success)
      return { status: 'error', error: { code: 'INVALID_REQUEST' } } as const
    if (input.data.kind === 'save') {
      if (!this.writable) return { status: 'error', error: { code: 'ACCESS_DENIED' } } as const
      try {
        await this.savePanes(input.data.panes)
      } catch {
        return { status: 'error', error: { code: 'INTERNAL' } } as const
      }
    }
    return { status: 'ok', data: this.panes } as const
  }

  savePanes(value: ReaderLayout) {
    return this.enqueue({ panes: panes.parse(value) })
  }
  saveWindow(rect: Rectangle, fullScreen: boolean) {
    return this.enqueue({ window: { bounds: rect, fullScreen } })
  }
  private enqueue(change: Partial<Layout>) {
    const task = this.tail.then(async () => {
      if (!this.writable) return
      const next = schema.parse({ ...this.state, ...change })
      const text = JSON.stringify(next)
      if (text === JSON.stringify(this.state)) return
      await writeFileAtomic(this.path, text, { mode: 0o600, fsync: true })
      this.state = next
    })
    this.tail = task.catch(() => {})
    return task
  }
  drain() {
    return this.tail
  }
}
