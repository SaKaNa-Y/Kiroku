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
  const [error, setError] = useState<WorkError>()
  const [pending, setPending] = useState<WorkRequest>()
  const sequence = useRef(0)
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
    if (ticket !== sequence.current) return
    setPending(undefined)
    const data = result.status === 'ok' ? result.data : undefined
    if (!data || data.kind === 'error') {
      const reason = data?.reason ?? 'unavailable'
      setError(reason)
      if (data?.reason === 'inaccessible') {
        const { denied } = data
        const keep = (item: WorkItem) => {
          if (denied)
            return (
              item.repo.toLowerCase() !== denied.repo ||
              (denied.number !== undefined && item.number !== denied.number)
            )
          return request.kind === 'resume' && item.id !== request.id
        }
        setRecent((items) => items.filter(keep))
        setList((old) => {
          if (!old || (!denied && request.kind !== 'resume')) return
          const rows = old.rows.filter(({ item }) => keep(item))
          return rows.length === old.rows.length ? old : { ...old, rows, partial: true }
        })
        if (thread && !keep(thread.item)) {
          setThread(undefined)
          remember()
        }
      }
      if (reason === 'account' || reason === 'unavailable') {
        setRecent([])
        setList(undefined)
        setThread(undefined)
      }
      if (reason === 'account') reload()
      return
    }
    if (data.kind === 'overview') {
      if (request.kind === 'overview') {
        setThread(undefined)
        setDestination(undefined)
        remember()
      }
      setList((previous) => mergeWork(data, request.kind === 'more' ? previous : undefined))
    } else if (data.kind === 'thread') {
      setDestination(undefined)
      setThread(data)
      setRecent((previous) =>
        [data.item, ...previous.filter((entry) => entry.id !== data.item.id)].slice(0, 8),
      )
      setList((previous) => previous && updateListed(previous, data.item))
      remember(data.item.id)
    }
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
