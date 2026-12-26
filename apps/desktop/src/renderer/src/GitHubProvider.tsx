import { createContext, useContext, useEffect, useState, useRef, type ReactNode } from 'react'
import type { Account } from '../../shared/accounts'
import { requestAccount } from './GitHubSignIn'

type Status = {
  account?: Account
  checking?: boolean
  ready: boolean
  failed?: boolean
  unverified?: boolean
  unsaved?: boolean
}
const Context = createContext<
  | (Status & {
      setAccount: (account?: Account, unsaved?: boolean, unverified?: boolean) => void
      reload: () => void
    })
  | null
>(null)

export function GitHubProvider({ children }: { children: ReactNode }) {
  const [status, setStatus] = useState<Status>({ ready: false })
  const [attempt, reload] = useState(0)
  const revision = useRef(0)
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
      setStatus({
        account,
        checking: account?.state === 'connected' && !account.sessionOnly,
        ready: true,
        unsaved: result.deactivationNotSaved === true,
      })
      if (!account || account.state !== 'connected' || account.sessionOnly) return
      const checked = await requestAccount({ action: 'recheck', version: account.version })
      const latest =
        checked.kind === 'accounts' ? checked : await requestAccount({ action: 'list' })
      if (!active || serial !== revision.current || latest.kind !== 'accounts') return
      setStatus({
        account: latest.accounts[0],
        ready: true,
        unsaved: latest.deactivationNotSaved === true,
        unverified: checked.kind === 'unavailable' || checked.kind === 'save-failed',
      })
    }
    void restore()
    return () => {
      active = false
    }
  }, [attempt])
  function setAccount(account?: Account, unsaved = false, unverified = false) {
    revision.current++
    setStatus({ ready: true, account, unsaved, unverified })
  }
  return (
    <Context.Provider value={{ ...status, setAccount, reload: () => reload((n) => n + 1) }}>
      {children}
    </Context.Provider>
  )
}
export function useGitHub() {
  const state = useContext(Context)
  if (!state) throw new Error('Missing GitHub provider')
  return state
}
