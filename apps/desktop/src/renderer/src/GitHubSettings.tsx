import { Dialog } from '@base-ui/react/dialog'
import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { Account } from '../../shared/accounts'
import { GitHubSignIn, requestAccount } from './GitHubSignIn'

export function GitHubSettings() {
  const { t } = useTranslation()
  const [account, setAccount] = useState<Account>()
  const [ready, setReady] = useState(false)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [flow, setFlow] = useState<'connect' | 'remove'>()
  useEffect(() => {
    let active = true
    void requestAccount({ action: 'list' }).then((result) => {
      if (!active) return
      if (result.kind !== 'accounts') {
        setError(t('gh.failed'))
        return
      }
      setAccount(result.accounts[0])
      setReady(true)
      if (result.accounts[0]?.state === 'removing')
        setError(result.deactivationNotSaved ? t('gh.unsaved') : t('gh.cleanup'))
    })
    return () => {
      active = false
    }
  }, [t])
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
    setBusy(false)
    if (result.kind === 'accounts') {
      setAccount(undefined)
      setError('')
    } else setError(result.kind === 'deactivation-not-saved' ? t('gh.unsaved') : t('gh.cleanup'))
    close()
  }
  return (
    <section className="gh-settings">
      <h3>GitHub</h3>
      {ready &&
        (account ? (
          <div className="gh-account">
            <div>
              <strong>@{account.login}</strong>
              <small>
                {account.method === 'cli' ? t('gh.cli') : t('tokenForm.label')}
                {account.sessionOnly ? ' · ' + t('gh.session') : ''}
              </small>
            </div>
            <button className="gh-signout" onClick={() => setFlow('remove')}>
              {t('gh.signout')}
            </button>
          </div>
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
