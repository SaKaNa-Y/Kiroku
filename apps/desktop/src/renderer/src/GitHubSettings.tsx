import { useGitHub } from './GitHubProvider'
import { Dialog } from '@base-ui/react/dialog'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { Account } from '../../shared/accounts'
import { GitHubSignIn, requestAccount } from './GitHubSignIn'

export function GitHubSettings() {
  const { t } = useTranslation()
  const { account, setAccount, ready, reload, checking, verify, failed, unsaved, unverified } =
    useGitHub()
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [flow, setFlow] = useState<'connect' | 'remove'>()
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
      if (latest.kind === 'accounts') setAccount(latest.accounts[0], latest.deactivationNotSaved)
      setError(result.kind === 'deactivation-not-saved' ? t('gh.unsaved') : t('gh.cleanup'))
    }
    setBusy(false)
    close()
  }
  return (
    <section className="gh-settings">
      <h3>GitHub</h3>
      {!ready && !failed && <span role="status">{t('gh.working')}</span>}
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
                {checking ? (
                  <span role="status">{t('gh.working')}</span>
                ) : account.state === 'connected' ? (
                  unverified ? (
                    t('gh.attention')
                  ) : (
                    t('gh.connected')
                  )
                ) : account.state === 'removing' ? (
                  t('gh.removing')
                ) : account.state === 'locked' ? (
                  t('gh.locked')
                ) : (
                  t('gh.paused')
                )}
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
                  <button
                    className="gh-change"
                    disabled={busy || checking}
                    onClick={() => setFlow('connect')}
                  >
                    {account.state === 'connected' ? t('gh.change') : t('gh.reconnect')}
                  </button>
                  {account.state !== 'paused' && (
                    <button
                      className="gh-recheck"
                      disabled={busy || checking}
                      onClick={() => {
                        setError('')
                        void verify(account)
                      }}
                    >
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
      {failed && (
        <p role="alert">
          {t('gh.failed')} <button onClick={reload}>{t('gh.retry')}</button>
        </p>
      )}
      {unverified && !error && (
        <p role="alert">{unverified === 'save-failed' ? t('gh.failed') : t('gh.unavailable')}</p>
      )}
      {unsaved ? (
        <p role="alert">{account?.state === 'paused' ? t('gh.pauseFailed') : t('gh.unsaved')}</p>
      ) : (
        (error || account?.state === 'removing') && <p role="alert">{error || t('gh.cleanup')}</p>
      )}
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

export function GitHubShortcut() {
  const { account, ready, checking, unverified } = useGitHub()
  const { t } = useTranslation()
  if (!ready) return null
  return (
    <Dialog.Root>
      <Dialog.Trigger className="gh-profile">
        {account ? (
          <>
            <span className="gh-avatar" aria-hidden>
              {account.login[0]?.toUpperCase()}
            </span>
            <span>@{account.login}</span>
            {checking ? (
              <span role="status">{t('gh.working')}</span>
            ) : (
              (account.state !== 'connected' || unverified) && (
                <span className="icon i-lucide-triangle-alert" aria-label={t('gh.attention')} />
              )
            )}
          </>
        ) : (
          t('gh.connect')
        )}
      </Dialog.Trigger>
      <Dialog.Portal>
        <Dialog.Backdrop className="shade" />
        <Dialog.Popup className="popup preferences" aria-label="GitHub">
          <Dialog.Close className="close" aria-label={t('close')}>
            <span className="icon i-lucide-x" aria-hidden />
          </Dialog.Close>
          <GitHubSettings />
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  )
}
