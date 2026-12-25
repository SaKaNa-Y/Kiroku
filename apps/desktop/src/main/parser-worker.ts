import type { Citation, RecordFacts, RecordInput } from '../shared/records/facts'
import type { HeadingLocation } from '../shared/bridge'
import type { CacheLocation, CacheWrite, FileKey } from './sqlite-cache'
import { Worker } from 'node:worker_threads'

export type Request =
  | { batch: RecordInput[]; location?: CacheLocation; files?: FileKey[] }
  | { save: CacheWrite }
  | { remove: CacheLocation }
  | { text: string; fragment: string }
  | { document: string; preview: boolean }
type Reply = { id: number } & (
  | { facts: RecordFacts[]; hits: boolean[] }
  | { heading?: HeadingLocation }
  | { links: Citation[] | null }
  | { result: 'saved' | 'rebuild' | 'skip' | 'removed' }
)

export class ParserWorker {
  private worker?: Worker
  private closed = false
  private sequence = 0
  private readonly pending = new Map<
    number,
    {
      resolve: (reply: Reply) => void
      reject: (reason: Error) => void
    }
  >()

  constructor(private readonly entry: string | URL) {}

  private start() {
    const worker = new Worker(this.entry)
    const fail = () => {
      if (worker !== this.worker) return
      this.worker = undefined
      for (const { reject } of this.pending.values()) reject(new Error('Parser stopped'))
      this.pending.clear()
    }
    worker.once('error', fail)
    worker.once('exit', fail)
    worker.on('message', (reply: Reply) => {
      if (worker !== this.worker) return
      this.pending.get(reply.id)?.resolve(reply)
      this.pending.delete(reply.id)
    })
    return worker
  }

  async parse(batch: RecordInput[]) {
    const reply = await this.request({ batch })
    if (!('facts' in reply)) throw new Error('Unexpected heading')
    return reply.facts
  }

  async parseFiles(batch: RecordInput[], files: FileKey[], location?: CacheLocation) {
    const reply = await this.request({ batch, files, location })
    if (!('facts' in reply)) throw new Error('Expected parsed records')
    return reply
  }

  async save(save: CacheWrite) {
    const reply = await this.request({ save })
    if (!('result' in reply)) throw new Error('Expected cache result')
    return reply.result
  }

  async remove(remove: CacheLocation) {
    const reply = await this.request({ remove })
    if (!('result' in reply) || reply.result !== 'removed') throw new Error('Cache cleanup pending')
  }

  async links(document: string, preview: boolean) {
    const reply = await this.request({ document, preview })
    if (!('links' in reply)) throw new Error('Expected links')
    return reply.links
  }

  async locate(text: string, fragment: string) {
    const reply = await this.request({ text, fragment })
    if ('facts' in reply || 'result' in reply || 'links' in reply)
      throw new Error('Unexpected record')
    return reply.heading
  }

  private request(input: Request) {
    if (this.closed) throw new Error('Parser stopped')
    const worker = (this.worker ??= this.start())
    const id = ++this.sequence
    return new Promise<Reply>((resolve, reject) => {
      worker.postMessage({ id, ...input })
      this.pending.set(id, { resolve, reject })
    })
  }

  async close() {
    this.closed = true
    await this.worker?.terminate()
  }
}
