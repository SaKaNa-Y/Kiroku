import type { RecordFacts, RecordInput } from '../shared/records/facts'
import { Worker } from 'node:worker_threads'

export class ParserWorker {
  private worker?: Worker
  private sequence = 0
  private readonly pending = new Map<
    number,
    {
      resolve: (facts: RecordFacts[]) => void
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
    worker.on('message', ({ id, facts }: { id: number; facts: RecordFacts[] }) => {
      if (worker !== this.worker) return
      this.pending.get(id)?.resolve(facts)
      this.pending.delete(id)
    })
    return worker
  }

  async parse(batch: RecordInput[]) {
    const worker = (this.worker ??= this.start())
    const id = ++this.sequence
    return new Promise<RecordFacts[]>((resolve, reject) => {
      worker.postMessage({ id, batch })
      this.pending.set(id, { resolve, reject })
    })
  }

  async close() {
    await this.worker?.terminate()
  }
}
