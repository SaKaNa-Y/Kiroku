import type { RelatedControl } from './related'
import { nextRead, arrive, dropRecord, initialVisits, type Move } from './related/visits'
import type { ChecksOverview } from '../../shared/checks'
import type { WorkScope } from '../../shared/bridge'
import type { WorkItem, WorkRequest, WorkResult } from '@kiroku/github-sync/work'
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { Account } from '../../shared/accounts'
import { useGitHub } from './GitHubProvider'
import {
  lastGitHubDestination,
  rememberGitHubDestination,
  latestItem,
  observedChecks,
  mergeWork,
  updateListed,
  type Observation,
  type WorkList,
} from './github-work'

type WorkError = Extract<WorkResult, { kind: 'error' }>['reason']
type Reader = Extract<WorkResult, { kind: 'thread' }> & Observation & { headMoved?: boolean }
type Results = { list?: WorkList; recent: Observation[] }

// A repository downgrade affects other PRs too. It never confirms access to their content.
function applyPermissions(results: Results, incoming: WorkItem[]): Results {
  const readOnly = new Set(
    incoming
      .filter((item) => item.pull?.permission === 'read')
      .map((item) => item.repo.toLowerCase()),
  )
  if (!readOnly.size) return results
  function restrict<T extends Observation>(entry: T): T {
    const { item } = entry
    if (item.pull?.permission !== 'write' || !readOnly.has(item.repo.toLowerCase())) return entry
    return { ...entry, item: { ...item, pull: { ...item.pull, permission: 'read' } } }
  }
  const { list, recent } = results
  return {
    list: list && { ...list, rows: list.rows.map(restrict), deferred: list.deferred.map(restrict) },
    recent: recent.map(restrict),
  }
}

export function useGitHubWork({ version, sessionOnly }: Account, embedded = false) {
  const { reload, offline } = useGitHub()
  const [destination, setDestination] = useState(() =>
    embedded || sessionOnly ? undefined : lastGitHubDestination(version),
  )
  const [open, setOpen] = useState(!!destination)
  const [{ list, recent }, setResults] = useState<Results>({ recent: [] })
  const links = useRef<RelatedControl>(null)
  const [visits, setVisits] = useState(initialVisits)
  const [thread, setThread] = useState<Reader>()
  const visible = useRef(thread)
  useLayoutEffect(() => {
    visible.current = thread
  }, [thread])
  const [waits, setWaits] = useState(() => new Map<string, string>())
  const [error, setError] = useState<WorkError>()
  const [pending, setPending] = useState<WorkRequest>()
  const sequence = useRef(0)
  const invalidate = useCallback(() => {
    sequence.current = nextRead()
    return sequence.current
  }, [])
  useLayoutEffect(() => {
    function lock() {
      invalidate()
      if (open) setDestination((previous) => previous ?? { version, id: thread?.item.id })
      setResults({ recent: [] })
      setThread(undefined)
      setVisits(initialVisits)
      setPending(undefined)
      setError(undefined)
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
      setResults({ recent: [] })
      setThread(undefined)
      setVisits(initialVisits)
      rememberGitHubDestination()
      reload()
    })
    return () => {
      invalidate()
      unsubscribe()
    }
  }, [version, reload, invalidate])

  function remember(id?: string) {
    if (!embedded && !sessionOnly) rememberGitHubDestination({ version, id })
  }

  function hideDenied(ticket: number, denied?: WorkScope, resume?: string) {
    const thread = visible.current
    if (thread && thread.confirmed <= ticket) links.current?.deny(ticket, denied)
    const keep = ({ item, confirmed }: Observation) => {
      if (confirmed > ticket) return true
      if (!denied) return !!resume && item.id !== resume
      return (
        item.repo.toLowerCase() !== denied.repo.toLowerCase() ||
        (denied.number !== undefined && item.number !== denied.number)
      )
    }
    // A later page confirms only the row. It cannot renew access to the previous body.
    setResults((old) => {
      const recent = old.recent.filter(keep)
      if (!old.list) return { recent }
      const rows = old.list.rows.filter(keep)
      const deferred = old.list.deferred.filter(keep)
      const partial = old.list.partial || rows.length !== old.list.rows.length
      return { recent, list: { ...old.list, rows, deferred, partial } }
    })
    setThread((current) => (current && keep(current) ? current : undefined))
    if (thread && !keep(thread)) setVisits(initialVisits)
    if (ticket === sequence.current && thread && !keep(thread)) {
      remember()
      setError('inaccessible')
    }
  }

  useLayoutEffect(() =>
    window.kiroku.onGitHubAccessDenied((owner, scope, started) => {
      if (owner !== version) return
      // A new selection or refresh supersedes an older related lookup. The
      // denial still removes older summaries and bodies within its scope.
      // Keep the original order for a second link lookup in the same
      // conversation, even if no new conversation request was necessary.
      const ticket = started ?? nextRead()
      if (ticket >= sequence.current) {
        sequence.current = ticket
        setPending(undefined)
      }
      hideDenied(ticket, scope)
    }),
  )

  async function load(request: WorkRequest, move?: Move) {
    if (offline) return
    const ticket = invalidate()
    setPending(request)
    setError(undefined)
    const result = await window.kiroku.githubWork({ version, request, started: ticket })
    const data = result.status === 'ok' ? result.data : undefined
    // A later selection supersedes navigation, but a denial still applies to
    // older copies. Keep only items confirmed by a newer request in that scope.
    if (data?.kind === 'error' && data.reason === 'inaccessible') {
      const { denied } = data
      hideDenied(ticket, denied, request.kind === 'resume' ? request.id : undefined)
    }
    if (ticket !== sequence.current) return
    setPending(undefined)
    if (!data || data.kind === 'error') {
      const reason = data?.reason ?? 'unavailable'
      setError(reason)
      if (reason === 'account' || reason === 'unavailable') {
        setResults({ recent: [] })
        setThread(undefined)
        setVisits(initialVisits)
      }
      if (reason === 'account') reload()
      return
    }
    if (data.kind === 'overview') {
      if (request.kind === 'overview') {
        setThread(undefined)
        setVisits(initialVisits)
        setDestination(undefined)
        remember()
      }
      const atStart = list
      const visits = recent.map(({ item }) => item)
      setResults((old) => {
        const list = mergeWork(data, {
          previous: old.list,
          atStart,
          recent: visits,
          ticket,
          append: request.kind === 'more',
        })
        // Keep the latest summary for recent visits even when the next refresh starts on page one.
        const recent = old.recent.map(
          (visit) => list.rows.find(({ item }) => item.id === visit.item.id) ?? visit,
        )
        return applyPermissions(
          { list, recent },
          data.pages.flatMap((page) => page.items),
        )
      })
    } else if (data.kind === 'thread') {
      const atStart = list?.rows.find(({ item }) => item.id === data.item.id)
      const known =
        atStart ??
        recent.find(({ item }) => item.id === data.item.id) ??
        list?.deferred.find(({ item }) => item.id === data.item.id)
      const visit = { item: latestItem(known?.item, data.item), confirmed: ticket }
      setDestination(undefined)
      // The old body may have been revoked while this request was in flight.
      // Restore only navigation positions after the latest request confirms the item.
      setVisits((previous) => arrive(previous.items.length ? previous : visits, data.item.id, move))
      setThread({ ...data, confirmed: ticket })
      setResults((old) =>
        applyPermissions(
          {
            recent: [visit, ...old.recent.filter(({ item }) => item.id !== data.item.id)].slice(
              0,
              8,
            ),
            list: old.list && updateListed(old.list, data.item, ticket, atStart),
          },
          [data.item],
        ),
      )
      remember(data.item.id)
    }
  }

  // Checks and reviews can finish in a different order. A slow response
  // must not roll a newer observed head back to the previous commit.
  const issued = useRef(0)
  const accepted = useRef(0)
  const observeHead = useCallback((id: string, ticket: number) => {
    const order = ++issued.current
    return (value: ChecksOverview | string) => {
      if (order < accepted.current) return
      accepted.current = order
      const head: ChecksOverview =
        typeof value === 'string'
          ? { kind: 'overview', sha: value, state: 'unknown', partial: true, checks: [] }
          : value
      const update = <T extends Observation>(entry: T): T =>
        entry.item.id === id &&
        entry.confirmed <= ticket &&
        (typeof value !== 'string' || entry.item.pull?.head !== value)
          ? { ...entry, item: observedChecks(entry.item, head) }
          : entry
      setResults(({ list, recent }) => ({
        list: list && { ...list, rows: list.rows.map(update), deferred: list.deferred.map(update) },
        recent: recent.map(update),
      }))
      setThread((old) => {
        if (!old || old.confirmed > ticket || old.item.id !== id) return old
        return { ...update(old), headMoved: old.headMoved || old.item.pull?.head !== head.sha }
      })
    }
  }, [])

  function toggleWait({ id, updatedAt, state }: WorkItem) {
    if (thread?.item.id !== id || state !== 'OPEN') return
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
    setVisits(initialVisits)
    setError(undefined)
    remember()
    if (!list) void load({ kind: 'overview' })
  }

  function toggle(visible: boolean, target?: string) {
    setOpen(visible)
    if (visible) {
      if (offline) setDestination({ version })
      else if (target) void load({ kind: 'read', target })
      else void load({ kind: 'overview' })
    } else {
      invalidate()
      setThread(undefined)
      setVisits(initialVisits)
      setDestination(undefined)
      setPending(undefined)
      setResults((old) => ({ recent: old.recent }))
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
    visits,
    links,
    recordUnavailable(selection: string) {
      setVisits((previous) => dropRecord(previous, selection))
    },
    visitLocal(id: string, move: Move) {
      setVisits((previous) => arrive(previous, id, move))
    },
    waits,
    toggleWait,
    observeHead,
    evidenceVersion: Math.max(
      thread?.confirmed ?? 0,
      list?.rows.find((row) => row.item.id === thread?.item.id)?.confirmed ?? 0,
      recent.find((row) => row.item.id === thread?.item.id)?.confirmed ?? 0,
    ),
    offline,
    toggle,
    destination,
    list,
    thread,
    recent: recent.map(({ item }) => item),
    error,
    pending,
    load,
    closeReader,
    browser,
  }
}
