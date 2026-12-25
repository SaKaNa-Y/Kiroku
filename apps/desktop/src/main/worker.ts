import type { Request } from './parser-worker'
import { parentPort } from 'node:worker_threads'
import { displayLinks } from '../shared/records/markdown'
import { findHeading } from '../shared/records/heading'
import { parseBatch, removeCache, saveCache } from './sqlite-cache'

// Each request runs to completion and closes its SQLite handle before the
// next request can retire that cache directory.
parentPort!.on('message', (request: Request & { id: number }) => {
  const { id } = request
  if ('batch' in request) {
    parentPort!.postMessage({ id, ...parseBatch(request.batch, request.location, request.files) })
  } else if ('document' in request) {
    parentPort!.postMessage({ id, links: displayLinks(request.document, request.preview) })
  } else if ('save' in request) {
    parentPort!.postMessage({ id, result: saveCache(request.save) })
  } else if ('remove' in request) {
    try {
      removeCache(request.remove)
      parentPort!.postMessage({ id, result: 'removed' })
    } catch {
      parentPort!.postMessage({ id, result: 'skip' })
    }
  } else {
    parentPort!.postMessage({ id, heading: findHeading(request.text, request.fragment) })
  }
})
