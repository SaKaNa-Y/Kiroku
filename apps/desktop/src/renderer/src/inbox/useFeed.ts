import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { Account } from '../../../shared/accounts'
import type { InboxInput, InboxOutput, InboxOutcome, InboxSnapshot } from '../../../shared/inbox'

import { bookmarkRows } from './model'

export type Send = (request: InboxInput['request']) => Promise<InboxOutput>

export function useFeed(account?: Account, paused = false) {
  const [revision, reset] = useState(0)
  const [withdrawal, withdraw] = useState(0)
  const [asleep, sleep] = useState(false)
  const [bookmarks, setBookmarks] = useState<ReturnType<typeof bookmarkRows>>()
  const [feed, setFeed] = useState<InboxSnapshot>()
  const [pending, setPending] = useState<Extract<InboxInput['request'], { kind: 'permission' }>>()
  const [problem, setProblem] = useState<InboxOutcome>()
  const [loading, setLoading] = useState(false)
  const version =
    account?.state === 'connected' && account.notifications === 'eligible'
      ? account.version
      : undefined
  const generation = useRef(0)
  const fetching = useRef(false)
  const invalidate = useCallback(() => {
    generation.current++
    fetching.current = false
  }, [])

  const send = useCallback<Send>(
    async (request) => {
      const ticket = generation.current
      if (!version || asleep) return { outcome: 'denied' }
      const reply = await window.kiroku.githubInbox({ version, request }).catch(() => undefined)
      if (ticket !== generation.current) return { outcome: 'stale' }
      const writing =
        request.kind === 'unsubscribe'
          ? 'unsubscribe'
          : request.kind === 'action' &&
              (request.action === 'displayed' || request.action === 'read')
            ? 'read'
            : request.kind === 'action' && request.action === 'done'
              ? 'done'
              : undefined
      const output: InboxOutput =
        reply?.status === 'ok'
          ? reply.data
          : {
              outcome:
                reply?.status === 'error' &&
                (reply.error.code === 'ACCESS_DENIED' || reply.error.code === 'INVALID_REQUEST')
                  ? 'failed'
                  : writing
                    ? 'unknown'
                    : 'unavailable',
            }
      const snapshot = output.snapshot
      if (snapshot) {
        setBookmarks((old) => bookmarkRows(old?.links ?? new Map(), snapshot))
        setFeed(snapshot)
      } else if (output.outcome === 'stale' || output.outcome === 'denied') {
        setBookmarks(undefined)
        setFeed(undefined)
      } else if (writing && output.outcome === 'unknown' && 'id' in request) {
        setFeed(
          (old) =>
            old && {
              ...old,
              threads: old.threads.map((item) =>
                item.id === request.id ? { ...item, unknown: writing } : item,
              ),
            },
        )
      }
      return output
    },
    [version, asleep],
  )

  const load = useCallback(
    async (
      request: Extract<
        InboxInput['request'],
        { kind: 'status' | 'refresh' | 'permission' | 'more' | 'bookmarks' }
      >,
    ) => {
      if (fetching.current || !version) return
      fetching.current = true
      if (request.kind === 'permission') setPending(request)
      setLoading(true)
      const ticket = generation.current
      try {
        let result = await send(request)
        if (ticket !== generation.current) return
        if (
          result.outcome === 'ok' &&
          result.snapshot?.permissions.read &&
          request.kind === 'permission' &&
          request.setting === 'read'
        )
          result = await send({ kind: 'refresh' })
        if (ticket === generation.current)
          setProblem(result.outcome === 'ok' ? undefined : result.outcome)
        return result
      } finally {
        if (generation.current === ticket) {
          fetching.current = false
          setPending(undefined)
          setLoading(false)
        }
      }
    },
    [send, version],
  )

  useLayoutEffect(() => window.kiroku.onGitHubPower(sleep), [])
  useLayoutEffect(() => {
    if (!version) return
    const end = window.kiroku.onGitHubSessionEnded((ended) => {
      if (ended === version) reset((v) => v + 1)
    })
    const deny = window.kiroku.onGitHubAccessDenied((owner, scope) => {
      if (owner !== version) return
      if (scope.number === undefined) {
        reset((v) => v + 1)
        return
      }
      // Invalidate in-flight snapshots and remove this conversation before
      // reloading status. An independent Actions notification can stay open.
      invalidate()
      setLoading(false)
      setPending(undefined)
      setBookmarks(undefined)
      setFeed(
        (old) =>
          old && {
            ...old,
            partial: true,
            lastComplete: undefined,
            threads: old.threads.filter(
              (item) =>
                item.number !== scope.number ||
                item.repo.toLowerCase() !== scope.repo.toLowerCase(),
            ),
          },
      )
      withdraw((v) => v + 1)
    })
    return () => {
      end()
      deny()
    }
  }, [version, invalidate])

  const scope = JSON.stringify([version, asleep, revision])
  const [previous, setPrevious] = useState(scope)
  if (previous !== scope) {
    setPrevious(scope)
    setBookmarks(undefined)
    setFeed(undefined)
    setProblem(undefined)
    setLoading(false)
    setPending(undefined)
  }

  useLayoutEffect(() => {
    if (!version || asleep) return
    const ticket = generation.current
    queueMicrotask(() => {
      if (ticket === generation.current) void load({ kind: 'status' })
    })
    return invalidate
  }, [load, version, asleep, revision, withdrawal, invalidate])

  const pollAt = feed?.nextPoll
  useEffect(() => {
    if (pollAt === undefined || loading || paused || asleep) return
    let timeout: ReturnType<typeof setTimeout>
    function schedule() {
      clearTimeout(timeout)
      if (document.hidden || !document.hasFocus() || !navigator.onLine) return
      timeout = setTimeout(
        () => {
          if (!document.hidden && document.hasFocus() && navigator.onLine)
            void load({ kind: 'refresh', automatic: true })
        },
        Math.max(1000, pollAt! - Date.now()),
      )
    }
    schedule()
    window.addEventListener('focus', schedule)
    window.addEventListener('online', schedule)
    document.addEventListener('visibilitychange', schedule)
    return () => {
      clearTimeout(timeout)
      window.removeEventListener('focus', schedule)
      window.removeEventListener('online', schedule)
      document.removeEventListener('visibilitychange', schedule)
    }
  }, [pollAt, loading, paused, load, asleep])

  return {
    feed,
    retries: bookmarks?.retries ?? new Map<string, string>(),
    loading,
    pending,
    problem,
    send,
    load,
    revision,
    asleep,
  }
}
