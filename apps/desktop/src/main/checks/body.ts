import { mkdtemp, open, unlink, rmdir, type FileHandle } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Progress } from '../../shared/checks'

const MiB = 1024 * 1024
export const limits = {
  buffer: 8 * MiB,
  memory: 32 * MiB,
  temporary: 256 * MiB,
  pause: 32 * MiB,
  stop: 128 * MiB,
  batch: MiB,
}

// Reserve before allocation or an async write. Every open reader shares the
// same pool, even across windows. Readers of the same body share a reservation.
export class LogPool {
  memory = 0
  temporary = 0
  readonly limits: typeof limits
  constructor(options: Partial<typeof limits> = {}) {
    this.limits = { ...limits, ...options }
  }
  allocate(memoryOnly: boolean) {
    if (this.memory + this.limits.buffer > this.limits.memory) return
    this.memory += this.limits.buffer
    return new LogBody(this, memoryOnly)
  }
}

async function anonymousFile() {
  const directory = await mkdtemp(join(tmpdir(), 'kiroku-log-'))
  const path = join(directory, 'step')
  let file: FileHandle | undefined
  try {
    file = await open(path, 'wx+', 0o600)
    // Never put log text in a named file. macOS removes the data when the
    // final descriptor closes, including after process termination.
    await unlink(path)
    return file
  } catch (error) {
    await file?.close().catch(() => {})
    throw error
  } finally {
    await rmdir(directory).catch(() => {})
  }
}

async function writeAll(file: FileHandle, bytes: Buffer, position: number) {
  for (let offset = 0; offset < bytes.length;) {
    const { bytesWritten } = await file.write(
      bytes,
      offset,
      bytes.length - offset,
      position + offset,
    )
    if (!bytesWritten) throw new Error('Short write')
    offset += bytesWritten
  }
}

// Serialize access in the log reader. Keep a rolling copy even after spill so
// disk exhaustion can switch this step to memory without touching other files.
export class LogBody {
  private readonly pool: LogPool
  private buffer: Buffer
  private file?: FileHandle
  private reserved = 0
  private released = false
  size = 0
  storage: Progress['storage']

  constructor(pool: LogPool, memoryOnly: boolean) {
    this.pool = pool
    this.buffer = Buffer.alloc(pool.limits.buffer)
    this.storage = memoryOnly ? 'memory' : 'buffer'
  }

  get start() {
    return this.file ? 0 : Math.max(0, this.size - this.buffer.length)
  }

  private async discardFile() {
    const file = this.file
    this.file = undefined
    await file?.close().catch(() => {})
    this.pool.temporary -= this.reserved
    this.reserved = 0
  }

  private async spill(chunk: Buffer) {
    const bytes = this.file ? chunk.length : this.size + chunk.length
    if (this.pool.temporary + bytes > this.pool.limits.temporary)
      throw new Error('Temporary storage full')
    this.pool.temporary += bytes
    this.reserved += bytes
    if (!this.file) {
      this.file = await anonymousFile()
      await writeAll(this.file, this.buffer.subarray(0, this.size), 0)
      this.storage = 'temporary'
    }
    await writeAll(this.file, chunk, this.size)
  }

  async append(chunk: Buffer) {
    const capacity = this.buffer.length
    if (this.size + chunk.length > capacity && (this.storage === 'buffer' || this.file)) {
      try {
        await this.spill(chunk)
      } catch {
        await this.discardFile()
        this.storage = 'fallback'
      }
    }
    const offset = Math.max(0, chunk.length - capacity)
    const start = (this.size + offset) % capacity
    const middle = Math.min(chunk.length, offset + capacity - start)
    chunk.copy(this.buffer, start, offset, middle)
    chunk.copy(this.buffer, 0, middle)
    this.size += chunk.length
  }

  async read(position: number, length: number) {
    if (position < this.start || position + length > this.size || this.released)
      throw new Error('Unavailable range')
    const target = Buffer.alloc(length)
    if (this.file && position < this.size - this.buffer.length) {
      for (let offset = 0; offset < length;) {
        const { bytesRead } = await this.file.read(
          target,
          offset,
          length - offset,
          position + offset,
        )
        if (!bytesRead) throw new Error('Short read')
        offset += bytesRead
      }
    } else {
      const start = position % this.buffer.length
      const first = Math.min(length, this.buffer.length - start)
      this.buffer.copy(target, 0, start, start + first)
      this.buffer.copy(target, first, 0, length - first)
    }
    return target
  }

  async reset(memoryOnly: boolean) {
    await this.discardFile()
    this.buffer.fill(0)
    this.size = 0
    this.storage = memoryOnly ? 'memory' : 'buffer'
  }

  async close() {
    if (this.released) return
    this.released = true
    await this.discardFile()
    this.buffer.fill(0)
    this.pool.memory -= this.buffer.length
    this.buffer = Buffer.alloc(0)
  }
}
