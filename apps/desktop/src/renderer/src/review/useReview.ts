import { useEffect, useRef, useState } from 'react'
import type { WorkItem } from '@kiroku/github-sync/work'
import type { Account } from '../../../shared/accounts'
import type {
  ReviewAction,
  ReviewData,
  ReviewFailure,
  ReviewLocal,
  ReviewOutput,
  ReviewRequest,
} from '../../../shared/review'

export type Status = ReviewFailure | 'sent' | 'pendingSaved' | 'saveFailed'
type Preview = { action: ReviewAction; ticket: string }

export function useReview(item: WorkItem, account: Account) {
  const [data, setData] = useState<ReviewData>()
  const [status, setStatus] = useState<Status>()
  const [previousPending, setPreviousPending] = useState<ReviewData['pending']>()
  const [saving, setSaving] = useState(false)
  const [busy, setBusy] = useState(false)
  const [preview, setPreview] = useState<Preview>()
  const active = useRef(true)
  useEffect(() => {
    active.current = true
    return () => {
      active.current = false
    }
  }, [])
  const current = useRef<ReviewData | undefined>(undefined)
  const locked = useRef(false)
  const saves = useRef(Promise.resolve(true))
  const update = (next?: ReviewData) => {
    current.current = next
    setData(next)
  }

  async function call(request: ReviewRequest): Promise<ReviewOutput> {
    try {
      const result = await window.kiroku.githubReview({ version: account.version, request })
      if (result.status === 'ok') return result.data
    } catch {
      // An interrupted bridge does not prove that a dispatched mutation failed.
    }
    return { kind: 'error', reason: request.kind === 'confirm' ? 'uncertain' : 'unavailable' }
  }

  // Coalesce keystrokes while an encrypted save is in flight. Navigation can
  // unmount the editor, so finish the last save without relying on a timer.
  function edit(patch: Partial<ReviewLocal>) {
    const view = current.current
    if (locked.current || preview || !view?.storage || view.uncertain) return
    const local = { ...view.local, ...patch }
    update({ ...view, local })
    setSaving(true)
    setStatus(undefined)
    saves.current = saves.current.then(async () => {
      const latest = current.current
      if (!latest || latest.local !== local) return true
      const result = await call({
        kind: 'save',
        snapshot: latest.snapshot,
        generation: latest.generation,
        local,
      })
      if (result.kind === 'saved' && current.current) {
        update({ ...current.current, generation: result.generation })
      }
      if (current.current?.local === local) {
        setSaving(false)
        if (result.kind !== 'saved') setStatus('saveFailed')
      }
      return result.kind === 'saved'
    })
  }

  async function run(operation: (view: ReviewData | undefined) => Promise<void>) {
    if (locked.current) return
    locked.current = true
    setBusy(true)
    setStatus(undefined)
    try {
      if (!(await saves.current)) {
        setStatus('saveFailed')
        return
      }
      if (active.current) await operation(current.current)
    } finally {
      setBusy(false)
      locked.current = false
    }
  }
  async function load(afterWrite = false) {
    const before = current.current
    setPreviousPending(undefined)
    const result = await call({ kind: 'open', repo: item.repo, number: item.number, id: item.id })
    if (result.kind === 'opened') {
      if (
        !afterWrite &&
        before &&
        JSON.stringify(before.pending) !== JSON.stringify(result.data.pending)
      )
        setPreviousPending(before.pending)
      update(result.data)
      return true
    }
    update()
    setStatus(result.kind === 'error' ? result.reason : 'unavailable')
    return false
  }
  function refresh() {
    return run(async () => {
      setPreview(undefined)
      await load()
    })
  }
  function compare(from: string) {
    return run(async (view) => {
      if (!view) return
      const result = await call({ kind: 'compare', snapshot: view.snapshot, from })
      if (result.kind === 'compared') update({ ...view, interval: result.interval })
      else if (result.kind === 'error') setStatus(result.reason)
    })
  }
  function prepare(action: ReviewAction) {
    return run(async (view) => {
      if (!view) return
      const result = await call({
        kind: 'preview',
        snapshot: view.snapshot,
        generation: view.generation,
        action,
      })
      if (result.kind === 'preview') setPreview({ ticket: result.ticket, action })
      else if (result.kind === 'error') setStatus(result.reason)
    })
  }
  function confirm() {
    return run(async (view) => {
      if (!view || !preview) return
      setPreview(undefined)
      const result = await call({
        kind: 'confirm',
        snapshot: view.snapshot,
        ticket: preview.ticket,
        confirmed: true,
      })
      // Reload receipts and pending comments even on a failed or interrupted append.
      if (!active.current) return
      const reloaded = await load(result.kind === 'sent')
      if (result.kind === 'sent') {
        if (reloaded) setStatus(preview.action.kind === 'pending' ? 'pendingSaved' : 'sent')
      } else if (result.kind === 'error') setStatus(result.reason)
    })
  }
  async function openBrowser() {
    try {
      const result = await window.kiroku.githubWork({
        version: account.version,
        request: { kind: 'browser', url: item.url },
      })
      if (result.status === 'ok') return
    } catch {
      // Opening the trusted PR page is a separate, user-initiated action.
    }
    setStatus('unavailable')
  }
  function checked() {
    return run(async (view) => {
      if (!view) return
      const result = await call({
        kind: 'checked',
        snapshot: view.snapshot,
        generation: view.generation,
        confirmed: true,
      })
      if (result.kind === 'saved')
        update({ ...view, generation: result.generation, uncertain: undefined })
      else if (result.kind === 'error') setStatus(result.reason)
    })
  }
  return {
    data,
    previousPending,
    status,
    saving,
    busy,
    preview,
    refresh,
    edit,
    compare,
    prepare,
    confirm,
    checked,
    openBrowser,
    cancel: () => setPreview(undefined),
  }
}

export type ReviewController = ReturnType<typeof useReview>
export type Editor = {
  data: ReviewData
  edit: ReviewController['edit']
  prepare: ReviewController['prepare']
}

export function revision(data: ReviewData) {
  return { head: data.head, base: data.base }
}
export function short(sha: string) {
  return sha.slice(0, 8)
}
export function range(start: number | null, line: number | null) {
  return line ? (start && start !== line ? start + '–' + line : String(line)) : ''
}
