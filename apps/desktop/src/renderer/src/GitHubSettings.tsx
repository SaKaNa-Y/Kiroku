import { Dialog } from '@base-ui/react/dialog'
import { type RefObject, useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { Account } from '../../shared/accounts'
import { GitHubSignIn, requestAccount } from './GitHubSignIn'

export function GitHubSettings({
  verificationRef,
}: {
  verificationRef: RefObject<ReturnType<typeof requestAccount> | null>
}) {
  const { t } = useTranslation()
  const [account, setAccount] = useState<Account>()
  const [ready, setReady] = useState(false)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [flow, setFlow] = useState<'connect' | 'remove'>()
  useEffect(() => {
    let active = true
    async function restore() {
      const check = await verificationRef.current
      if (!active) return
      const result = await requestAccount({ action: 'list' })
      if (!active) return
      if (result.kind !== 'accounts') {
        setError(t('gh.failed'))
        return
      }
      const current = result.accounts[0]
      setAccount(current)
      setReady(true)
      if (current?.state === 'removing')
        setError(result.deactivationNotSaved ? t('gh.unsaved') : t('gh.cleanup'))
      else if (result.deactivationNotSaved) setError(t('gh.pauseFailed'))
      else if (check?.kind === 'unavailable') setError(t('gh.unavailable'))
      else if (check?.kind === 'save-failed') setError(t('gh.failed'))
    }
    void restore()
    return () => {
      active = false
    }
  }, [t, verificationRef])
  async function retry(current: Account) {
    setBusy(true)
    verificationRef.current = requestAccount({ action: 'recheck', version: current.version })
    const check = await verificationRef.current
    verificationRef.current = null
    const result = check.kind === 'accounts' ? check : await requestAccount({ action: 'list' })
    if (result.kind === 'accounts') setAccount(result.accounts[0])
    setError(
      check.kind === 'deactivation-not-saved'
        ? t('gh.pauseFailed')
        : check.kind === 'unavailable'
          ? t('gh.unavailable')
          : check.kind === 'save-failed'
            ? t('gh.failed')
            : '',
    )
    setBusy(false)
  }
  function close() {
    setFlow(undefined)
  }
  async function remove(current: Account) {
    setBusy(true)
    const result = await requestAccount({
      action: 'remove',
      version: current.version,
      confirmed: true,
    })
    if (result.kind === 'accounts') {
      setAccount(undefined)
      setError('')
    } else {
      const latest = await requestAccount({ action: 'list' })
      if (latest.kind === 'accounts') setAccount(latest.accounts[0])
      setError(result.kind === 'deactivation-not-saved' ? t('gh.unsaved') : t('gh.cleanup'))
    }
    setBusy(false)
    close()
  }
  return (
    <section className="gh-settings">
      <h3>GitHub</h3>
      {!ready && !error && <span role="status">{t('gh.working')}</span>}
      {ready &&
        (account ? (
          <>
            <div className="gh-account">
              <div>
                <strong>@{account.login}</strong>
                <small>
                  {account.method === 'cli' ? t('gh.cli') : t('tokenForm.label')}
                  {account.sessionOnly ? ' · ' + t('gh.session') : ''}
                </small>
              </div>
              <small>
                {account.state === 'connected'
                  ? t('gh.connected')
                  : account.state === 'removing'
                    ? t('gh.removing')
                    : account.state === 'locked'
                      ? t('gh.locked')
                      : t('gh.paused')}
              </small>
            </div>
            {account.state === 'paused' && (
              <p>{account.method === 'cli' ? t('gh.cliPaused') : t('gh.tokenPaused')}</p>
            )}
            <div className="gh-actions">
              {account.state === 'removing' ? (
                <button disabled={busy} onClick={() => remove(account)}>
                  {t('gh.retryCleanup')}
                </button>
              ) : (
                <>
                  <button className="gh-change" disabled={busy} onClick={() => setFlow('connect')}>
                    {account.state === 'connected' ? t('gh.change') : t('gh.reconnect')}
                  </button>
                  {account.state !== 'paused' && (
                    <button className="gh-recheck" disabled={busy} onClick={() => retry(account)}>
                      {account.state === 'connected' ? t('gh.recheck') : t('gh.retry')}
                    </button>
                  )}
                  <button className="gh-signout" disabled={busy} onClick={() => setFlow('remove')}>
                    {t('gh.signout')}
                  </button>
                </>
              )}
            </div>
          </>
        ) : (
          <button className="gh-connect" onClick={() => setFlow('connect')}>
            {t('gh.connect')}
          </button>
        ))}
      {error && <p role="alert">{error}</p>}
      {flow && (
        <Dialog.Root
          open
          onOpenChange={(open) => {
            if (!open && !busy) close()
          }}
        >
          <Dialog.Portal>
            <Dialog.Backdrop className="shade over" />
            <Dialog.Popup
              className="popup gh-popup"
              aria-label={flow === 'connect' ? t('gh.connect') : undefined}
            >
              {flow === 'connect' ? (
                <GitHubSignIn
                  current={account}
                  saving={setBusy}
                  close={close}
                  done={(next) => {
                    setAccount(next)
                    setError('')
                    close()
                  }}
                />
              ) : (
                account && (
                  <>
                    <Dialog.Title>{t('gh.remove', { login: account.login })}</Dialog.Title>
                    <p>{t('gh.keep')}</p>
                    <div className="gh-buttons">
                      <button disabled={busy} onClick={close}>
                        {t('cancel')}
                      </button>
                      <button className="gh-remove" disabled={busy} onClick={() => remove(account)}>
                        {t('gh.signout')}
                      </button>
                    </div>
                  </>
                )
              )}
            </Dialog.Popup>
          </Dialog.Portal>
        </Dialog.Root>
      )}
    </section>
  )
}
