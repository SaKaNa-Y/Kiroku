import { useEffect, useRef, useState } from 'react'
import { nextRead } from '../related/visits'
import type { WorkItem } from '@kiroku/github-sync/work'
import type { Account } from '../../../shared/accounts'
import type {
  ReviewAction,
  ReviewData,
  ReviewFailure,
  ReviewLocal,
  ReviewOutput,
  ReviewRequest,
  Revision,
} from '../../../shared/review'

export type Status = ReviewFailure | 'sent' | 'pendingSaved' | 'saveFailed' | 'previousEditFailed'
type Preview = { action: ReviewAction; ticket: string }
export type Receipt = { status: Status; completed?: number }

export function writeReceipt(action: ReviewAction, result: ReviewOutput): Receipt {
  if (result.kind === 'sent') return { status: action.kind === 'pending' ? 'pendingSaved' : 'sent' }
  if (result.kind === 'error') return { status: result.reason, completed: result.completed }
  return { status: 'uncertain' }
}

// Opening a new snapshot invalidates the previous editor. Keep the final save
// visible across mounts for this credential and PR, without caching draft text.
const pendingSaves = new Map<string, Promise<boolean>>()
const interrupted = new Set<string>()

function trackSave(key: string, save: Promise<boolean>) {
  pendingSaves.set(key, save)
  void save.then((ok) => {
    if (pendingSaves.get(key) !== save) return
    pendingSaves.delete(key)
    interrupted.delete(key)
    if (!ok) {
      if (interrupted.size >= 64) interrupted.delete(interrupted.values().next().value!)
      interrupted.add(key)
    }
  })
}

export function useReview(
  item: WorkItem,
  account: Account,
  observeHead: () => (sha: string) => void,
  onSubmitted: () => void,
  onOpen: (ticket: number) => void,
) {
  const [data, setData] = useState<ReviewData>()
  const [status, setStatus] = useState<Status>()
  const [previousPending, setPreviousPending] = useState<ReviewData['pending']>()
  const [receipt, setReceipt] = useState<Receipt>()
  const [unavailable, setExpired] = useState(false)
  const expired = unavailable || (!!data && data.head !== item.pull?.head)
  const previewSequence = useRef(0)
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
  const saveKey = JSON.stringify([account.version, item.id])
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
    if (expired) return
    save(patch)
  }

  // A newer head blocks editing and sending. An explicit retry can still
  // save the unchanged draft against the original snapshot.
  function retrySave() {
    if (status === 'saveFailed' && !saving) save({})
  }

  function save(patch: Partial<ReviewLocal>) {
    const view = current.current
    if (locked.current || preview || !view?.storage || view.uncertain) return
    const local = { ...view.local, ...patch }
    update({ ...view, local })
    setSaving(true)
    setReceipt(undefined)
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
        update({ ...current.current, generation: result.generation, unsaved: false })
      }
      if (current.current?.local === local) {
        setSaving(false)
        if (result.kind === 'error' && result.reason === 'stale') {
          // A fresh read separates our unsaved text from the other editor's copy.
          setExpired(true)
          setStatus('stale')
          return true
        }
        if (result.kind !== 'saved') setStatus('saveFailed')
      }
      return result.kind === 'saved'
    })
    trackSave(saveKey, saves.current)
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
    const outstanding = pendingSaves.get(saveKey)
    if (outstanding) await outstanding
    if (!active.current) return false
    const before = current.current
    setPreviousPending(undefined)
    const ticket = nextRead()
    const observed = observeHead()
    const result = await call({ kind: 'open', repo: item.repo, number: item.number, id: item.id })
    if (!active.current) return false
    if (result.kind === 'opened') {
      onOpen(ticket)
      observed(result.data.head)
      if (
        !afterWrite &&
        before &&
        JSON.stringify(before.pending) !== JSON.stringify(result.data.pending)
      )
        setPreviousPending(before.pending)
      setExpired(false)
      const failed = interrupted.delete(saveKey)
      if (result.data.unsaved) {
        saves.current = Promise.resolve(false)
        setStatus('saveFailed')
      } else if (failed) setStatus('previousEditFailed')
      update(result.data)
      return true
    }
    const reason = result.kind === 'error' ? result.reason : 'unavailable'
    // The main process consumed the preview's snapshot. Leave a failed refresh
    // read-only and hide the previous data entirely if access has changed.
    if (reason === 'unavailable' && current.current) setExpired(true)
    else {
      setExpired(false)
      update()
    }
    setStatus(reason)
    return false
  }
  function refresh() {
    return run(async () => {
      cancel()
      if (await load()) setReceipt(undefined)
    })
  }
  function readFailed(reason: ReviewFailure) {
    if (reason === 'denied') {
      cancel()
      setExpired(false)
      update()
    }
    setStatus(reason)
  }
  function compare(from: string) {
    return run(async (view) => {
      if (!view) return
      const result = await call({ kind: 'compare', snapshot: view.snapshot, from })
      if (result.kind === 'compared') update({ ...view, interval: result.interval })
      else if (result.kind === 'error') readFailed(result.reason)
    })
  }
  function cancel() {
    previewSequence.current++
    setPreview(undefined)
  }
  function prepare(action: ReviewAction) {
    if (expired || locked.current) return
    const sequence = ++previewSequence.current
    return run(async (view) => {
      if (!view || sequence !== previewSequence.current) return
      setReceipt(undefined)
      const result = await call({
        kind: 'preview',
        snapshot: view.snapshot,
        generation: view.generation,
        action,
      })
      if (!active.current || sequence !== previewSequence.current) return
      if (result.kind === 'preview') setPreview({ ticket: result.ticket, action })
      else if (result.kind === 'error') setStatus(result.reason)
    })
  }
  function confirm() {
    if (expired) return
    return run(async (view) => {
      if (!view || !preview) return
      setPreview(undefined)
      const result = await call({
        kind: 'confirm',
        snapshot: view.snapshot,
        ticket: preview.ticket,
        confirmed: true,
      })
      if (
        preview.action.kind === 'submit' &&
        (result.kind === 'sent' || (result.kind === 'error' && result.reason === 'uncertain'))
      )
        onSubmitted()
      // Reload receipts and pending comments even on a failed or interrupted append.
      if (!active.current) return
      setReceipt(writeReceipt(preview.action, result))
      if (result.kind === 'error' && result.revoked) {
        setExpired(false)
        update()
        return
      }
      await load(result.kind === 'sent')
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
      if (result.kind === 'saved') {
        setReceipt(undefined)
        update({ ...view, generation: result.generation, uncertain: undefined })
      } else if (result.kind === 'error') readFailed(result.reason)
    })
  }
  return {
    data,
    previousPending,
    status,
    receipt,
    expired,
    saving,
    busy,
    preview: expired ? undefined : preview,
    refresh,
    edit,
    retrySave,
    compare,
    prepare,
    confirm,
    checked,
    openBrowser,
    cancel,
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
export function revisionLabel({ base, head }: Revision) {
  return short(base) + ' → ' + short(head)
}
export function range(start: number | null, line: number | null) {
  return line ? (start && start !== line ? start + '–' + line : String(line)) : ''
}
