import { useGitHub } from './GitHubProvider'
import { Dialog } from '@base-ui/react/dialog'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { Account } from '../../shared/accounts'
import { GitHubSignIn, requestAccount } from './GitHubSignIn'

export function GitHubSettings() {
  const { t } = useTranslation()
  const { account, setAccount, ready, checking, reload, failed, unsaved, unverified } = useGitHub()
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [flow, setFlow] = useState<'connect' | 'remove'>()
  async function retry(current: Account) {
    setBusy(true)
    const check = await requestAccount({ action: 'recheck', version: current.version })
    const result = check.kind === 'accounts' ? check : await requestAccount({ action: 'list' })
    if (result.kind === 'accounts')
      setAccount(
        result.accounts[0],
        result.deactivationNotSaved,
        check.kind === 'unavailable' || check.kind === 'save-failed',
      )
    setError(
      check.kind === 'deactivation-not-saved'
        ? t('gh.pauseFailed')
        : check.kind === 'save-failed'
          ? t('gh.failed')
          : '',
    )
    setBusy(false)
  }
  function reason(current: Account) {
    if (current.state !== 'connected') return
    if (!navigator.onLine || current.status === 'offline') return t('gh.offline')
    switch (current.status) {
      case 'unreachable':
        return t('gh.unavailable')
      case 'unavailable':
        return t('gh.service')
      case 'permission':
        return t('gh.denied')
      case 'rate-limited':
        return current.retryAt
          ? t('gh.limit', { time: new Date(current.retryAt).toLocaleString() })
          : t('gh.unavailable')
      default:
        return unverified ? t('gh.unavailable') : undefined
    }
  }
  const message = account && reason(account)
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
                  ? checking || busy
                    ? t('gh.working')
                    : message
                      ? t('gh.attention')
                      : t('gh.connected')
                  : account.state === 'removing'
                    ? t('gh.removing')
                    : account.state === 'locked'
                      ? t('gh.locked')
                      : t('gh.paused')}
              </small>
            </div>
            {account.verifiedAt && (
              <small className="gh-verified">
                {t('gh.verified', { time: new Date(account.verifiedAt).toLocaleString() })}
              </small>
            )}
            {message && !error && <p role="alert">{message}</p>}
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
                    <button
                      className="gh-recheck"
                      disabled={busy || checking}
                      onClick={() => retry(account)}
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
      {unsaved ? (
        <p role="alert">{account?.state === 'paused' ? t('gh.pauseFailed') : t('gh.unsaved')}</p>
      ) : (
        error && <p role="alert">{error}</p>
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
  const { account, ready, unverified } = useGitHub()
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
            <span title={'@' + account.login}>
              @{account.login}
              {account.state === 'paused' && <small>{t('gh.reconnect')}</small>}
              {account.state === 'locked' && <small>{t('gh.locked')}</small>}
            </span>
            {(account.state !== 'connected' || unverified) && (
              <span
                className={
                  account.state === 'locked'
                    ? 'icon i-lucide-lock'
                    : account.state === 'connected'
                      ? 'gh-dot'
                      : 'icon i-lucide-triangle-alert'
                }
                aria-label={t('gh.attention')}
              />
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
