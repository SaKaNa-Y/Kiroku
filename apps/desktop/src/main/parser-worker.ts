import type { RecordFacts, RecordInput } from '../shared/records/facts'
import type { HeadingLocation } from '../shared/bridge'
import { Worker } from 'node:worker_threads'

type Reply = { id: number } & ({ facts: RecordFacts[] } | { heading?: HeadingLocation })

export class ParserWorker {
  private worker?: Worker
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

  async locate(text: string, fragment: string) {
    const reply = await this.request({ text, fragment })
    if ('facts' in reply) throw new Error('Unexpected record')
    return reply.heading
  }

  private request(input: { batch: RecordInput[] } | { text: string; fragment: string }) {
    const worker = (this.worker ??= this.start())
    const id = ++this.sequence
    return new Promise<Reply>((resolve, reject) => {
      worker.postMessage({ id, ...input })
      this.pending.set(id, { resolve, reject })
    })
  }

  async close() {
    await this.worker?.terminate()
  }
}
