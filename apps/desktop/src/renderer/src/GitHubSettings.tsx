import { Popover } from '@base-ui/react/popover'
import { InboxButton } from './inbox/button'
import { useGitHub } from './GitHubProvider'
import { Dialog } from '@base-ui/react/dialog'
import { createContext, useContext, type ReactNode, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { Account, AccountResult, CleanupOptions } from '../../shared/accounts'
import { GitHubSignIn, requestAccount } from './GitHubSignIn'

// Launch, header and sidebar can render separate Settings triggers.
const SettingsContext = createContext<[boolean, (open: boolean) => void] | null>(null)
export function SettingsScope({ children }: { children: ReactNode }) {
  const state = useState(false)
  return <SettingsContext.Provider value={state}>{children}</SettingsContext.Provider>
}
export function useSettingsDialog() {
  const value = useContext(SettingsContext)
  if (!value) throw new Error('Missing Settings scope')
  return value
}

function Avatar({ login }: { login: string }) {
  const { avatar } = useGitHub()
  const [failed, fail] = useState<string>()
  return (
    <span className="gh-avatar" aria-hidden>
      {avatar && failed !== avatar ? (
        <img src={avatar} alt="" onError={() => fail(avatar)} />
      ) : (
        login[0]?.toUpperCase()
      )}
    </span>
  )
}

export function GitHubSettings({ manage }: { manage?: () => void } = {}) {
  const { t } = useTranslation()
  const {
    account,
    setAccount,
    offline,
    ready,
    reload,
    checking,
    verify,
    failed,
    unsaved,
    unverified,
    exhausted,
    interactive,
  } = useGitHub()
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [flow, setFlow] = useState<'connect' | 'remove'>()
  const [removal, setRemoval] = useState<Extract<AccountResult, { kind: 'removal-info' }> | null>()
  const [removingVersion, setRemovingVersion] = useState<Account['version']>()
  const [cleanup, setCleanup] = useState<CleanupOptions>()
  async function confirmRemoval(current: Account) {
    setBusy(true)
    setRemovingVersion(current.version)
    setCleanup({ bookmarks: false, reminders: false, copies: false, follows: false })
    const result = await requestAccount({ action: 'removal-info', version: current.version })
    setRemoval(result.kind === 'removal-info' ? result : null)
    setBusy(false)
    setFlow('remove')
  }
  function reason(current: Account) {
    if (current.state === 'paused' && current.retryAt)
      return t('gh.limit', { time: new Date(current.retryAt).toLocaleString() })
    if (current.state !== 'connected') return
    if (offline || current.status === 'offline') return t('gh.offline')
    if (unverified === 'save-failed') return t('gh.failed')
    switch (current.status) {
      case 'failed':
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
      cleanup: current.state === 'removing' ? undefined : cleanup,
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
              <Avatar login={account.login} />
              <div>
                <strong>@{account.login}</strong>
                {account.name && account.name !== account.login && <small>{account.name}</small>}
                <small>
                  {account.method === 'cli' ? t('gh.cli') : t('tokenForm.label')}
                  {account.sessionOnly ? ' · ' + t('gh.session') : ''}
                </small>
              </div>
              <small>
                {checking ? (
                  <span role="status">{t('gh.working')}</span>
                ) : account.state === 'connected' ? (
                  message ? (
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
            {account.verifiedAt && (
              <small className="gh-verified">
                {t('gh.verified', { time: new Date(account.verifiedAt).toLocaleString() })}
              </small>
            )}
            {message && <p role={interactive || exhausted ? 'alert' : 'status'}>{message}</p>}
            {account.state === 'paused' && (
              <p>{account.method === 'cli' ? t('gh.cliPaused') : t('gh.tokenPaused')}</p>
            )}
            {manage && account.state === 'connected' && (
              <button
                className="gh-link"
                onClick={async () => {
                  const result = await requestAccount({
                    action: 'open-profile',
                    version: account.version,
                  })
                  setError(result.kind === 'opened' ? '' : t('gh.linkFailed'))
                }}
              >
                {t('gh.profile')} <span className="icon i-lucide-arrow-up-right" aria-hidden />
              </button>
            )}
            {!manage && account.state === 'connected' && account.notifications === 'eligible' && (
              <InboxButton rules />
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
                    onClick={manage ?? (() => setFlow('connect'))}
                  >
                    {account.state === 'connected'
                      ? manage
                        ? t('gh.manage')
                        : t('gh.change')
                      : t('gh.reconnect')}
                  </button>
                  {account.state !== 'paused' && (
                    <button
                      className="gh-recheck"
                      disabled={busy || checking || offline}
                      onClick={() => {
                        setError('')
                        verify()
                      }}
                    >
                      {account.state === 'connected' ? t('gh.recheck') : t('gh.retry')}
                    </button>
                  )}
                  <button
                    className="gh-signout"
                    disabled={busy}
                    onClick={() => void confirmRemoval(account)}
                  >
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
        (error || account?.state === 'removing') && <p role="alert">{error || t('gh.cleanup')}</p>
      )}
      {flow && (flow !== 'remove' || account?.version === removingVersion) && (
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
                    <p>{t('gh.keepDrafts')}</p>
                    {removal === null && <p>{t('gh.shortcutsLocked')}</p>}
                    {removal &&
                      cleanup &&
                      removal.bookmarks + removal.reminders + removal.copies + removal.follows >
                        0 && (
                        <fieldset className="gh-cleanup">
                          <legend>{t('gh.keepShortcuts')}</legend>
                          {(['bookmarks', 'reminders', 'copies', 'follows'] as const).map(
                            (key) =>
                              removal[key] > 0 && (
                                <label key={key}>
                                  <input
                                    type="checkbox"
                                    checked={cleanup[key] === true}
                                    disabled={busy}
                                    onChange={(event) =>
                                      setCleanup({ ...cleanup, [key]: event.target.checked })
                                    }
                                  />
                                  {t(`gh.remove_${key}`, { total: removal[key] })}
                                </label>
                              ),
                          )}
                        </fieldset>
                      )}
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
  const { account, ready, checking, offline, exhausted, interactive } = useGitHub()
  const [open, setOpen] = useState(false)
  const [, showSettings] = useSettingsDialog()
  const { t } = useTranslation()
  if (!ready) return null
  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger className="gh-profile">
        {account ? (
          <>
            <Avatar login={account.login} />
            <span title={'@' + account.login}>
              @{account.login}
              {account.state === 'paused' && <small>{t('gh.reconnect')}</small>}
              {account.state === 'locked' && <small>{t('gh.locked')}</small>}
            </span>

            {checking && interactive ? (
              <span role="status">{t('gh.working')}</span>
            ) : (
              (account.state !== 'connected' ||
                offline ||
                exhausted ||
                account.status === 'rate-limited') && (
                <span
                  className={
                    account.state === 'locked'
                      ? 'icon i-lucide-lock'
                      : account.state === 'connected' && !exhausted
                        ? 'gh-dot'
                        : 'icon i-lucide-triangle-alert'
                  }
                  aria-label={t('gh.attention')}
                />
              )
            )}
          </>
        ) : (
          t('gh.connect')
        )}
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Positioner
          side="top"
          align="start"
          sideOffset={8}
          collisionPadding={12}
          className="gh-position"
        >
          <Popover.Popup className="gh-details" aria-label="GitHub">
            <GitHubSettings
              manage={() => {
                setOpen(false)
                showSettings(true)
              }}
            />
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  )
}
