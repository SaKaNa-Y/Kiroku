import type { WebContents } from 'electron'
import type { Requests } from '../shared/bridge'
import type { SessionHistory, SessionCode } from '../shared/diagnostics'
import process from 'node:process'
import * as z from 'zod/mini'
import { events, historyChannel, historyChanged } from '../shared/diagnostics'

const historyRequest = z.strictObject({ action: z.enum(['read', 'clear']) })
const failures: Record<Exclude<keyof Requests, 'cancelImport'>, SessionCode> = {
  listConnections: 'CONNECTION_FAILED',
  resumeCollection: 'IMPORT_FAILED',
  disconnectCollection: 'CONNECTION_FAILED',
  openCollection: 'IMPORT_FAILED',
  calendarExample: 'IMPORT_FAILED',
  refreshCollection: 'REFRESH_FAILED',
  listRecords: 'RECORD_FAILED',
  getRecord: 'RECORD_FAILED',
  revealEvidence: 'EVIDENCE_FAILED',
  openEvidence: 'EVIDENCE_FAILED',
  openWebLink: 'LINK_FAILED',
}

export class Diagnostics {
  private history: SessionHistory
  private listeners = new Set<(history: SessionHistory) => void>()

  constructor(version: string) {
    this.history = {
      version,
      platform: process.platform,
      arch: process.arch,
      revision: 0,
      groups: [],
    }
  }

  private replace(groups: SessionHistory['groups']) {
    this.history = { ...this.history, revision: this.history.revision + 1, groups }
    for (const notify of this.listeners) notify(this.history)
  }

  record(code: SessionCode) {
    if (typeof code !== 'string' || !Object.hasOwn(events, code)) return
    const [last, ...older] = this.history.groups
    // A code determines a unique stage and recovery action.
    if (last?.code === code) this.replace([{ code, repeats: last.repeats + 1 }, ...older])
    else this.replace([{ code, repeats: 1 }, ...this.history.groups.slice(0, 99)])
  }

  observe(operation: keyof Requests, result: Awaited<ReturnType<Requests[keyof Requests]>>) {
    if (operation === 'cancelImport' || result.status === 'canceled') return
    if (result.status === 'error') {
      const code = result.error.code
      if (code === 'IMPORT_CANCELED') return
      if (code === 'EVIDENCE_MISSING' || code === 'PASSAGE_NOT_FOUND') this.record(code)
      else this.record(failures[operation])
    } else if (result.data && typeof result.data === 'object') {
      if ('report' in result.data && result.data.report.diagnostics.length)
        this.record('IMPORT_WARNING')
      if ('diagnostics' in result.data && result.data.diagnostics.length)
        this.record('RECORD_WARNING')
    }
  }

  snapshot(action: 'read' | 'clear') {
    if (action === 'clear') this.replace([])
    return this.history
  }

  register(contents: WebContents, entry: string) {
    contents.ipc.handle(historyChannel, (event, ...args) => {
      const frame = event.senderFrame
      if (
        !frame ||
        event.sender !== contents ||
        frame !== contents.mainFrame ||
        frame.url !== entry
      )
        return { status: 'error', error: { code: 'ACCESS_DENIED' } }
      const input = historyRequest.safeParse(args[0])
      if (args.length !== 1 || !input.success)
        return { status: 'error', error: { code: 'INVALID_REQUEST' } }
      try {
        return { status: 'ok', data: this.snapshot(input.data.action) }
      } catch {
        return { status: 'error', error: { code: 'INTERNAL' } }
      }
    })
    const notify = (history: SessionHistory) => {
      if (contents.isDestroyed()) return
      const frame = contents.mainFrame
      if (!frame.detached && frame.url === entry) frame.send(historyChanged, history)
    }
    this.listeners.add(notify)
    contents.once('destroyed', () => this.listeners.delete(notify))
  }
}
