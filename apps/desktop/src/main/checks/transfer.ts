import { createHash } from 'node:crypto'
import { setImmediate } from 'node:timers/promises'
import type { Progress } from '../../shared/checks'
import { LogIndex } from './lines'
import type { LogBody, limits } from './body'

// Fetch byte streams accept an exact view, so a network packet which
// straddles an approval threshold cannot advance the read beyond it.
// Plain streams (e.g. transform streams) only offer chunked reads.
function openReader(stream: ReadableStream<Uint8Array>) {
  try {
    const reader = stream.getReader({ mode: 'byob' })
    return {
      closed: reader.closed,
      cancel: () => reader.cancel(),
      read: (size: number) => reader.read(new Uint8Array(size)),
    }
  } catch {
    const reader = stream.getReader()
    return { closed: reader.closed, cancel: () => reader.cancel(), read: () => reader.read() }
  }
}

type Download = {
  reader: ReturnType<typeof openReader>
  controller: AbortController
  rest?: Buffer
  pending?: ReturnType<Download['reader']['read']>
  ended: boolean
  approved: boolean
  replay?: { until: number; digest: string; hash: ReturnType<typeof createHash> }
}

type FetchStep = (signal: AbortSignal) => Promise<ReadableStream<Uint8Array>>

// The renderer asks for a bounded batch. There is no background log fetch,
// retry, retained URL or speculative read into a new attempt.
export class Transfer {
  private readonly body: LogBody
  private readonly budget: typeof limits
  private readonly memoryOnly: boolean
  private readonly lifetime = new AbortController()
  private hash = createHash('sha256')
  private phase: Progress['phase'] = 'interrupted'
  private bytes = 0
  private cumulative: number
  private active?: Download
  private opening?: AbortController
  private idle?: ReturnType<typeof setTimeout>
  private pending: Promise<unknown> = Promise.resolve()
  private queued = 0
  index: LogIndex

  constructor(body: LogBody, budget: typeof limits, memoryOnly: boolean, cumulative = 0) {
    this.body = body
    this.budget = budget
    this.memoryOnly = memoryOnly
    this.cumulative = cumulative
    this.index = this.newIndex()
  }

  private newIndex() {
    return new LogIndex(this.body, Math.min(32768, Math.ceil(this.budget.buffer / 4)))
  }

  // Cancellation interrupts a pending read immediately. Only one operation
  // can inspect or replace the ring, prefix, index and file at a time.
  async serial<T>(callback: () => Promise<T>) {
    if (this.queued >= 8) throw new Error('Busy')
    this.queued++
    const result = this.pending.then(async () => {
      this.lifetime.signal.throwIfAborted()
      const value = await callback()
      this.lifetime.signal.throwIfAborted()
      return value
    })
    this.pending = result.catch(() => {})
    try {
      return await result
    } finally {
      this.queued--
    }
  }

  progress(): Progress {
    return {
      kind: 'progress',
      phase: this.phase,
      bytes: this.bytes,
      cumulative: this.cumulative,
      storage: this.body.storage,
      verifying: !!this.active?.replay,
      ...this.index.summary(),
    }
  }

  private stop(phase: Progress['phase']) {
    clearTimeout(this.idle)
    this.opening?.abort()
    this.opening = undefined
    const active = this.active
    this.active = undefined
    active?.controller.abort()
    void active?.reader.cancel().catch(() => {})
    this.phase = phase
  }

  private arm() {
    clearTimeout(this.idle)
    this.idle = setTimeout(() => this.stop('interrupted'), 60000)
    this.idle.unref()
  }

  cancel() {
    if (this.active || this.opening) this.stop('cancelled')
    return this.progress()
  }

  async close() {
    this.lifetime.abort()
    this.stop('cancelled')
    await this.pending
    await this.body.close()
  }

  async begin(fetch: FetchStep, fromStart = false) {
    const replay =
      !fromStart && this.body.size > 0
        ? {
            until: this.body.size,
            digest: this.hash.copy().digest('hex'),
            hash: createHash('sha256'),
          }
        : undefined
    this.stop('interrupted')
    const controller = (this.opening = new AbortController())
    try {
      const stream = await fetch(controller.signal)
      if (controller.signal.aborted) {
        void stream.cancel().catch(() => {})
        return this.progress()
      }
      if (fromStart) {
        await this.body.reset(this.memoryOnly)
        this.index = this.newIndex()
        this.hash = createHash('sha256')
      }
      if (controller.signal.aborted) {
        void stream.cancel().catch(() => {})
        return this.progress()
      }
      this.bytes = 0
      this.phase = 'reading'
      const active: Download = {
        reader: openReader(stream),
        controller,
        replay,
        approved: false,
        ended: false,
      }
      this.active = active
      // A closed reader confirms EOF at an exact cap without fetching a byte
      // past it. Errors and cancellation must never count as a clean end.
      void active.reader.closed.then(
        () => {
          active.ended = true
        },
        () => {},
      )
      this.arm()
      return this.progress()
    } finally {
      this.opening = undefined
    }
  }

  private finish(active: Download) {
    if (active.replay) this.stop('changed')
    else {
      this.index.finish()
      this.stop('complete')
    }
  }

  private async consume(active: Download, bytes: Buffer) {
    const replay = active.replay
    if (replay) {
      const count = Math.min(replay.until - this.bytes, bytes.length)
      replay.hash.update(bytes.subarray(0, count))
      this.bytes += count
      if (this.bytes < replay.until) return
      if (replay.hash.digest('hex') !== replay.digest) {
        this.stop('changed')
        return
      }
      active.replay = undefined
      bytes = bytes.subarray(count)
    }
    if (!bytes.length) return
    await this.index.append(bytes)
    this.hash.update(bytes)
    this.bytes += bytes.length
  }

  async advance(approve: boolean, signal: AbortSignal) {
    const active = this.active
    if (!active || (this.phase === 'approval' && !approve)) return this.progress()
    if (this.phase === 'approval') {
      active.approved = true
      this.phase = 'reading'
    }
    const maximum = active.approved ? this.budget.stop : this.budget.pause
    const end = Math.min(this.bytes + this.budget.batch, maximum)
    const started = performance.now()
    const initial = this.bytes
    let timer: ReturnType<typeof setTimeout>
    const flush = new Promise<undefined>((resolve) => {
      timer = setTimeout(() => resolve(undefined), 80)
    })
    const interrupt = () => {
      if (this.active === active) this.stop('interrupted')
    }
    signal.addEventListener('abort', interrupt, { once: true })
    try {
      while (this.active === active && this.bytes < end) {
        signal.throwIfAborted()
        if (!active.rest?.length) {
          // Publish early lines even when the next packet stalls. Retain the
          // one pending read across requests so no packet can be lost.
          active.pending ??= active.reader.read(Math.min(65536, end - this.bytes))
          const next =
            this.bytes === initial
              ? await active.pending
              : await Promise.race([active.pending, flush])
          if (!next || this.active !== active) break
          active.pending = undefined
          if (next.done) {
            this.finish(active)
            break
          }
          this.cumulative += next.value.byteLength
          // Default readers do not promise a particular chunk size.
          if (next.value.byteLength > 2 * 1024 * 1024) throw new Error('Oversized chunk')
          active.rest = Buffer.from(next.value.buffer, next.value.byteOffset, next.value.byteLength)
        }
        const part = active.rest.subarray(0, Math.min(65536, end - this.bytes))
        active.rest =
          part.length < active.rest.length ? active.rest.subarray(part.length) : undefined
        await this.consume(active, part)
        if (this.active !== active) break
        if (active.ended && !active.rest) {
          this.finish(active)
          break
        }
        if (this.bytes === this.budget.stop) this.stop('limit')
        else if (this.bytes === maximum) this.phase = 'approval'
        if (performance.now() - started > 80) break
        await setImmediate()
      }
    } catch {
      interrupt()
    } finally {
      clearTimeout(timer!)
      signal.removeEventListener('abort', interrupt)
      if (this.active === active) this.arm()
    }
    return this.progress()
  }
}
