import type { RecordInput } from '../shared/records/facts'
import { parentPort } from 'node:worker_threads'
import { parseRecord } from '../shared/records/parser'
import { findHeading } from '../shared/records/heading'

type Request = { id: number } & ({ batch: RecordInput[] } | { text: string; fragment: string })

parentPort!.on('message', (request: Request) => {
  const { id } = request
  if ('batch' in request) {
    parentPort!.postMessage({ id, facts: request.batch.map((input) => parseRecord(input)) })
  } else {
    parentPort!.postMessage({ id, heading: findHeading(request.text, request.fragment) })
  }
})
