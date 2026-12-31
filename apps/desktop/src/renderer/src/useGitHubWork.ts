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
  observedHead,
  withoutReview,
  mergeWork,
  updateListed,
  type Observation,
  type WorkList,
} from './github-work'

type WorkError = Extract<WorkResult, { kind: 'error' }>['reason']
type Reader = Extract<WorkResult, { kind: 'thread' }> & Observation & { headMoved?: boolean }
type Results = { list?: WorkList; recent: Observation[] }

function covers(scope: WorkScope, item: WorkItem) {
  return (
    item.repo.toLowerCase() === scope.repo.toLowerCase() &&
    (scope.number === undefined || scope.number === item.number)
  )
}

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
  const duringRead = useRef<WorkScope[] | undefined>(undefined)
  const invalidate = useCallback(() => {
    duringRead.current = undefined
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
      return !covers(denied, item)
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
      if (ticket >= sequence.current && duringRead.current) {
        // A background follow check can lose access while opening another
        // repository. Filter the pending result by its actual returned scope.
        duringRead.current.push(scope)
      } else if (ticket >= sequence.current) {
        sequence.current = ticket
        setPending(undefined)
      }
      hideDenied(ticket, scope)
    }),
  )

  const updateEvidence = useCallback((id: string, change: (entry: Observation) => Observation) => {
    const update = <T extends Observation>(entry: T): T =>
      entry.item.id === id ? { ...entry, ...change(entry) } : entry
    setResults(({ list, recent }) => ({
      list: list && { ...list, rows: list.rows.map(update), deferred: list.deferred.map(update) },
      recent: recent.map(update),
    }))
    setThread((old) => {
      if (!old || old.item.id !== id) return old
      const next = update(old)
      return { ...next, headMoved: old.headMoved || old.item.pull?.head !== next.item.pull?.head }
    })
  }, [])

  const submitted = useRef(new Set<string>())
  function invalidateReview(id: string) {
    updateEvidence(id, (entry) => ({ ...entry, item: withoutReview(entry.item) }))
  }
  function reviewSubmitted(id: string) {
    submitted.current.add(id)
    invalidateReview(id)
  }

  async function load(request: WorkRequest, move?: Move) {
    if (offline) return
    const ticket = invalidate()
    submitted.current.clear()
    const deniedDuring: WorkScope[] = []
    duringRead.current = deniedDuring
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
    duringRead.current = undefined
    setPending(undefined)
    const deniedItem = (item: WorkItem) => deniedDuring.some((scope) => covers(scope, item))
    if (data?.kind === 'thread' && deniedItem(data.item)) {
      setError('inaccessible')
      return
    }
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
      const overview = deniedDuring.length
        ? {
            ...data,
            partial: true,
            pages: data.pages.map((page) => ({
              ...page,
              items: page.items.filter((item) => !deniedItem(item)),
            })),
          }
        : data
      setResults((old) => {
        const list = mergeWork(overview, {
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
          overview.pages.flatMap((page) => page.items),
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
    // A work read already in flight when the review was sent may still carry
    // the old approval. Keep its navigation result, but discard that verdict.
    for (const id of submitted.current) invalidateReview(id)
  }

  const issued = useRef(0)
  const observeHead = useCallback(
    (id: string, ticket: number) => {
      const order = ++issued.current
      return (value: ChecksOverview | string) => {
        updateEvidence(id, (entry) =>
          entry.confirmed > ticket ? entry : observedHead(entry, order, value),
        )
      }
    },
    [updateEvidence],
  )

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
    reviewSubmitted,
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
