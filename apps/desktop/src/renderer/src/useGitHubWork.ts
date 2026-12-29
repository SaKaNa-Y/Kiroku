import type { WorkItem, WorkRequest, WorkResult } from '@kiroku/github-sync/work'
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { Account } from '../../shared/accounts'
import { useGitHub } from './GitHubProvider'
import {
  lastGitHubDestination,
  rememberGitHubDestination,
  mergeWork,
  updateListed,
  type WorkList,
} from './github-work'

type WorkError = Extract<WorkResult, { kind: 'error' }>['reason']
type Reader = Extract<WorkResult, { kind: 'thread' }>

export function useGitHubWork({ version, sessionOnly }: Account) {
  const { reload, offline } = useGitHub()
  const [destination, setDestination] = useState(() =>
    sessionOnly ? undefined : lastGitHubDestination(version),
  )
  const [open, setOpen] = useState(!!destination)
  const [list, setList] = useState<WorkList>()
  const [thread, setThread] = useState<Reader>()
  const [recent, setRecent] = useState<WorkItem[]>([])
  const [waits, setWaits] = useState(() => new Map<string, string>())
  const [error, setError] = useState<WorkError>()
  const [pending, setPending] = useState<WorkRequest>()
  const sequence = useRef(0)
  const confirmed = useRef(new WeakMap<WorkItem, number>())
  const invalidate = useCallback(() => ++sequence.current, [])
  useLayoutEffect(() => {
    function lock() {
      invalidate()
      if (open) setDestination((previous) => previous ?? { version, id: thread?.item.id })
      setList(undefined)
      setThread(undefined)
      setPending(undefined)
      setError(undefined)
      setRecent([])
    }
    window.addEventListener('offline', lock)
    return () => window.removeEventListener('offline', lock)
  }, [open, version, thread, invalidate])

  useEffect(() => {
    const unsubscribe = window.kiroku.onGitHubSessionEnded((ended) => {
      if (ended !== version) return
      invalidate()
      setOpen(false)
      setWaits(new Map())
      setList(undefined)
      setThread(undefined)
      setRecent([])
      rememberGitHubDestination()
      reload()
    })
    return () => {
      invalidate()
      unsubscribe()
    }
  }, [version, reload, invalidate])

  function remember(id?: string) {
    if (!sessionOnly) rememberGitHubDestination({ version, id })
  }

  async function load(request: WorkRequest) {
    if (offline) return
    const ticket = invalidate()
    setPending(request)
    setError(undefined)
    const result = await window.kiroku.githubWork({ version, request })
    const data = result.status === 'ok' ? result.data : undefined
    // A later selection supersedes navigation, but a denial still applies to
    // older copies. Keep only items confirmed by a newer request in that scope.
    if (data?.kind === 'error' && data.reason === 'inaccessible') {
      const { denied } = data
      const verified = confirmed.current
      const keep = (item: WorkItem) => {
        if ((verified.get(item) ?? 0) > ticket) return true
        if (!denied) return request.kind === 'resume' && item.id !== request.id
        return (
          item.repo.toLowerCase() !== denied.repo ||
          (denied.number !== undefined && item.number !== denied.number)
        )
      }
      setRecent((items) => items.filter(keep))
      setList((old) => {
        if (!old) return
        const rows = old.rows.filter(({ item }) => keep(item))
        if (!denied && request.kind !== 'resume' && rows.length === 0) return
        return rows.length === old.rows.length ? old : { ...old, rows, partial: true }
      })
      setThread((current) => (current && keep(current.item) ? current : undefined))
      if (ticket === sequence.current && thread && !keep(thread.item)) remember()
    }
    if (ticket !== sequence.current) return
    setPending(undefined)
    if (!data || data.kind === 'error') {
      const reason = data?.reason ?? 'unavailable'
      setError(reason)
      if (reason === 'account' || reason === 'unavailable') {
        setRecent([])
        setList(undefined)
        setThread(undefined)
      }
      if (reason === 'account') reload()
      return
    }
    if (data.kind === 'overview') {
      for (const page of data.pages)
        for (const item of page.items) confirmed.current.set(item, ticket)
      if (request.kind === 'overview') {
        setThread(undefined)
        setDestination(undefined)
        remember()
      }
      setList((previous) =>
        request.kind === 'more' ? mergeWork(data, previous, thread?.item) : mergeWork(data),
      )
    } else if (data.kind === 'thread') {
      confirmed.current.set(data.item, ticket)
      setDestination(undefined)
      setThread(data)
      setRecent((previous) =>
        [data.item, ...previous.filter((entry) => entry.id !== data.item.id)].slice(0, 8),
      )
      setList((previous) => previous && updateListed(previous, data.item))
      remember(data.item.id)
    }
  }

  function toggleWait({ id, updatedAt }: WorkItem) {
    if (thread?.item.id !== id || thread.item.state !== 'OPEN') return
    setWaits((previous) => {
      const next = new Map(previous)
      if (!next.delete(id)) next.set(id, updatedAt)
      return next
    })
  }

  function closeReader() {
    invalidate()
    setPending(undefined)
    setThread(undefined)
    setError(undefined)
    remember()
    if (!list) void load({ kind: 'overview' })
  }

  function toggle(visible: boolean) {
    setOpen(visible)
    if (visible) {
      if (offline) setDestination({ version })
      else void load({ kind: 'overview' })
    } else {
      invalidate()
      setThread(undefined)
      setDestination(undefined)
      setPending(undefined)
      setList(undefined)
      setError(undefined)
      rememberGitHubDestination()
    }
  }

  async function browser(url: string) {
    const ticket = sequence.current
    const result = await window.kiroku.githubWork({ version, request: { kind: 'browser', url } })
    if (ticket === sequence.current && result.status !== 'ok') setError('unavailable')
  }

  return {
    open,
    waits,
    toggleWait,
    offline,
    toggle,
    destination,
    list,
    thread,
    recent,
    error,
    pending,
    load,
    closeReader,
    browser,
  }
}
