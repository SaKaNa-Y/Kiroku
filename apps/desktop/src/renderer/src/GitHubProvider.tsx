import {
  createContext,
  useContext,
  useCallback,
  useEffect,
  useState,
  useRef,
  type ReactNode,
} from 'react'
import type { Account } from '../../shared/accounts'
import { requestAccount } from './GitHubSignIn'

type Status = {
  account?: Account
  ready: boolean
  failed?: boolean
  checking?: boolean
  unverified?: 'unavailable' | 'save-failed'
  unsaved?: boolean
}
const Context = createContext<
  | (Status & {
      offline: boolean
      setAccount: (account?: Account, unsaved?: boolean) => void
      verify: (account: Account) => Promise<void>
      reload: () => void
    })
  | null
>(null)

export function GitHubProvider({ children }: { children: ReactNode }) {
  const [status, setStatus] = useState<Status>({ ready: false })
  const [offline, setOffline] = useState(!navigator.onLine)
  useEffect(() => {
    const update = () => setOffline(!navigator.onLine)
    window.addEventListener('online', update)
    window.addEventListener('offline', update)
    return () => {
      window.removeEventListener('online', update)
      window.removeEventListener('offline', update)
    }
  }, [])
  const [attempt, reload] = useState(0)
  const revision = useRef(0)
  const verify = useCallback(async (account: Account) => {
    const serial = ++revision.current
    setStatus({ ready: true, account, checking: true })
    const checked = await requestAccount({ action: 'recheck', version: account.version })
    const latest = checked.kind === 'accounts' ? checked : await requestAccount({ action: 'list' })
    if (serial !== revision.current) return
    if (latest.kind !== 'accounts') {
      setStatus({ ready: false, failed: true })
      return
    }
    setStatus({
      account: latest.accounts[0],
      ready: true,
      unsaved: latest.deactivationNotSaved === true,
      ...(checked.kind === 'unavailable' || checked.kind === 'save-failed'
        ? { unverified: checked.kind }
        : {}),
    })
  }, [])
  useEffect(() => {
    let active = true
    async function restore() {
      const serial = revision.current
      const result = await requestAccount({ action: 'list' })
      if (!active || serial !== revision.current) return
      if (result.kind !== 'accounts') {
        setStatus({ ready: false, failed: true })
        return
      }
      const account = result.accounts[0]
      if (account?.state === 'connected' && !account.sessionOnly) {
        await verify(account)
        return
      }
      setStatus({ account, ready: true, unsaved: result.deactivationNotSaved === true })
    }
    void restore()
    return () => {
      active = false
    }
  }, [attempt, verify])
  function setAccount(account?: Account, unsaved = false) {
    revision.current++
    setStatus({ ready: true, account, unsaved })
  }
  return (
    <Context.Provider
      value={{ ...status, offline, setAccount, verify, reload: () => reload((n) => n + 1) }}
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
