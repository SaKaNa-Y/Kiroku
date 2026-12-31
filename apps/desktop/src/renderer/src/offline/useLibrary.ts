import { useCallback, useLayoutEffect, useRef, useState } from 'react'
import type { Account } from '../../../shared/accounts'
import {
  affected,
  hidePreviews,
  type OfflineScope,
  isOfflineLocal,
  type OfflineList,
  type OfflineRequest,
  type OfflineOutput,
} from '../../../shared/offline'

type Notice = { version: string; source: symbol; hide?: boolean }
const subscribers = new Set<(notice: Notice) => void>()

interface State {
  list?: OfflineList
  opened?: OfflineOutput['opened']
  problem?: OfflineOutput['outcome']
}

function merge(state: State, reply: OfflineOutput): State {
  if (!reply.list) return { problem: reply.outcome }
  const opened = reply.opened ?? state.opened
  const copy = reply.list.cards.find((row) => row.key === opened?.key)?.copy
  return {
    list: reply.list,
    opened: copy && !copy.locked && copy.revision === opened?.revision ? opened : undefined,
  }
}

export function sessionKey(account: Account) {
  return JSON.stringify([
    account.host,
    account.id,
    account.version,
    account.login,
    account.method,
    account.sessionOnly,
    account.state,
    account.status,
  ])
}

function conceal(state: State, scopes?: OfflineScope[]): State {
  if (!state.list || !scopes) return { problem: 'denied' }
  const list = state.list
  const cards = list.cards.map((row) => {
    const header =
      row.copy && !row.copy.locked
        ? row.copy.header
        : row.follow && !row.follow.locked
          ? row.follow.header
          : undefined
    if (!header || !scopes.some((scope) => affected(header, scope))) return row
    return {
      key: row.key,
      copy: row.copy && {
        locked: true as const,
        revision: row.copy.revision,
        bytes: row.copy.bytes,
      },
      follow: row.follow && { locked: true as const },
    }
  })
  return {
    ...merge(state, {
      outcome: 'ok',
      list: {
        ...list,
        cards,
        attention: cards.filter(
          (row) => row.follow && !row.follow.locked && row.follow.changes.length > 0,
        ).length,
      },
    }),
    problem: 'denied',
  }
}

function disconnected() {
  return typeof navigator !== 'undefined' && navigator.onLine === false
}

export function useLibrary({ version, status }: Account) {
  const [state, setState] = useState<State>({})
  const [busy, setBusy] = useState(false)
  const [disconnectedNetwork, setOffline] = useState(disconnected)
  const offline = disconnectedNetwork || status === 'offline'
  const source = useRef(Symbol())
  const generation = useRef(0)
  const pending = useRef(false)
  const latest = useRef(0)
  const delayed = useRef(false)

  const send = useCallback(
    async function sendRequest(request: OfflineRequest): Promise<OfflineOutput | undefined> {
      const background = request.kind === 'list'
      if (!background && pending.current) return
      const ticket = generation.current
      const attempt = ++latest.current
      if (!background) {
        pending.current = true
        setBusy(true)
      }
      const publish = (hide = false) => {
        for (const notify of subscribers) notify({ source: source.current, version, hide })
      }
      try {
        const result = await window.kiroku
          .githubOffline({ version, request })
          .catch(() => undefined)
        if (generation.current !== ticket) {
          // The item controls may unmount while a follow is still being
          // saved. Refresh surviving readers without transferring content.
          if (!background && result?.status === 'ok' && result.data.outcome === 'ok') publish()
          return
        }
        if (background && latest.current !== attempt) return
        const reply: OfflineOutput =
          result?.status === 'ok'
            ? result.data
            : {
                outcome: result?.error.code === 'ACCESS_DENIED' ? 'denied' : 'stale',
              }
        if (reply.outcome === 'ok') {
          setState((value) => merge(value, reply))
          if (!background) publish()
        } else if (['denied', 'locked', 'stale', 'storage'].includes(reply.outcome) || background) {
          // Never keep a readable page after the host stopped verifying its
          // binding. Reopening always goes through main's local access gate.
          setState({ problem: reply.outcome })
          if (!background) publish(true)
        } else if (reply.outcome === 'unavailable') {
          setState((value) => ({
            ...value,
            list: value.list && hidePreviews(value.list),
            problem: reply.outcome,
          }))
          publish()
        } else {
          setState((value) => ({ ...value, problem: reply.outcome }))
        }
        return reply
      } finally {
        if (generation.current === ticket && !background) {
          pending.current = false
          setBusy(false)
          if (delayed.current) {
            delayed.current = false
            void sendRequest({ kind: 'list' })
          }
        }
      }
    },
    [version],
  )

  useLayoutEffect(() => {
    let mounted = true
    function reload() {
      queueMicrotask(() => {
        if (!mounted) return
        if (pending.current) delayed.current = true
        else void send({ kind: 'list' })
      })
    }
    function invalidate() {
      generation.current++
      pending.current = false
      delayed.current = false
    }
    function hide(scopes?: OfflineScope[]) {
      invalidate()
      setBusy(false)
      setState((value) => conceal(value, scopes))
    }
    function changed(notice: Notice) {
      if (notice.version !== version || notice.source === source.current) return
      if (notice.hide) hide()
      reload()
    }
    function denied(current: string, scopes: OfflineScope[]) {
      if (current !== version) return
      hide(scopes)
      reload()
    }
    const offLibrary = window.kiroku.onLibraryDenied(denied)
    const offSession = window.kiroku.onGitHubSessionEnded((current) => {
      if (current === version) hide()
    })
    function connectivity() {
      setOffline(disconnected())
      reload()
    }
    window.addEventListener('offline', connectivity)
    window.addEventListener('online', connectivity)
    subscribers.add(changed)
    reload()
    return () => {
      mounted = false
      invalidate()
      subscribers.delete(changed)
      offLibrary()
      offSession()
      window.removeEventListener('offline', connectivity)
      window.removeEventListener('online', connectivity)
    }
  }, [send, version])

  const list = offline && state.list ? hidePreviews(state.list) : state.list
  return {
    ...state,
    list,
    offline,
    busy,
    run: (request: OfflineRequest) =>
      offline && !isOfflineLocal(request) ? undefined : send(request),
    back: () => setState((current) => ({ ...current, opened: undefined })),
  }
}
