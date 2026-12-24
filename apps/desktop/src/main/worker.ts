import type { RecordInput } from '../shared/records/facts'
import { parentPort } from 'node:worker_threads'
import { parseRecord } from '../shared/records/parser'

parentPort!.on('message', ({ id, batch }: { id: number; batch: RecordInput[] }) => {
  parentPort!.postMessage({ id, facts: batch.map((input) => parseRecord(input)) })
})
