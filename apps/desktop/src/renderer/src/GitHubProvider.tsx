import { VerificationSchedule } from './github-verification'
import { createContext, useContext, useEffect, useState, useRef, type ReactNode } from 'react'
import type { Account } from '../../shared/accounts'
import { requestAccount } from './GitHubSignIn'

type Status = {
  account?: Account
  interactive?: boolean
  checking?: boolean
  ready: boolean
  failed?: boolean
  unverified?: 'unavailable' | 'save-failed'
  unsaved?: boolean
}
const Context = createContext<
  | (Status & {
      setAccount: (account?: Account, unsaved?: boolean) => void
      offline: boolean
      exhausted: boolean
      verify: () => void
      reload: () => void
    })
  | null
>(null)

export function GitHubProvider({ children }: { children: ReactNode }) {
  const [status, setStatus] = useState<Status>({ ready: false })
  const [attempt, reload] = useState(0)
  const revision = useRef(0)
  const [offline, setOffline] = useState(!navigator.onLine)
  const [exhausted, setExhausted] = useState(false)
  const schedule = useRef<VerificationSchedule | undefined>(undefined)
  useEffect(() => {
    let active = true
    let asleep = false
    async function verify(account: Account, manual: boolean) {
      const serial = revision.current
      setStatus((previous) => ({ ...previous, checking: true, interactive: manual }))
      try {
        const checked = await requestAccount({
          action: 'recheck',
          version: account.version,
          manual,
        })
        const latest =
          checked.kind === 'accounts' ? checked : await requestAccount({ action: 'list' })
        if (!active || serial !== revision.current) return
        if (latest.kind === 'accounts') {
          const next = latest.accounts[0]
          setStatus({
            account: next,
            interactive: manual,
            ready: true,
            unsaved: latest.deactivationNotSaved === true,
            ...(checked.kind === 'unavailable' || checked.kind === 'save-failed'
              ? { unverified: checked.kind }
              : {}),
          })
          return next
        }
      } catch {
        // Keep the confirmed identity if the desktop bridge is unavailable.
      }
      if (!active || serial !== revision.current) return
      setStatus((previous) => ({ ...previous, checking: false, unverified: 'unavailable' }))
      return { ...account, status: 'unreachable' as const }
    }
    const timer = new VerificationSchedule({
      visible: !document.hidden,
      online: navigator.onLine,
      verify,
      exhausted: setExhausted,
    })
    schedule.current = timer
    function visibility() {
      timer.visible(!document.hidden && !asleep)
    }
    function network() {
      setOffline(!navigator.onLine)
      timer.online(navigator.onLine)
    }
    const unsubscribe = window.kiroku.onGitHubPower((sleeping) => {
      asleep = sleeping
      visibility()
      if (!asleep) timer.wake()
    })
    document.addEventListener('visibilitychange', visibility)
    window.addEventListener('online', network)
    window.addEventListener('offline', network)
    async function restore() {
      const serial = revision.current
      const result = await requestAccount({ action: 'list', restore: true })
      if (!active || serial !== revision.current) return
      if (result.kind !== 'accounts') {
        setStatus({ ready: false, failed: true })
        return
      }
      const account = result.accounts[0]
      setStatus({
        account,
        ready: true,
        unsaved: result.deactivationNotSaved === true,
      })
      timer.set(account, true, result.plan)
    }
    void restore()
    return () => {
      active = false
      timer.dispose()
      unsubscribe()
      document.removeEventListener('visibilitychange', visibility)
      window.removeEventListener('online', network)
      window.removeEventListener('offline', network)
    }
  }, [attempt])
  function setAccount(account?: Account, unsaved = false) {
    revision.current++
    schedule.current?.set(account)
    setStatus({ ready: true, account, unsaved })
  }
  return (
    <Context.Provider
      value={{
        ...status,
        offline,
        exhausted,
        verify: () => void schedule.current?.manual(),
        setAccount,
        reload: () => reload((n) => n + 1),
      }}
    >
      {children}
    </Context.Provider>
  )
}
export function useGitHub() {
  const state = useContext(Context)
  if (!state) throw new Error('Missing GitHub provider')
  return state
}
