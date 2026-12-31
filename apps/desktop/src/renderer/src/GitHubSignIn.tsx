import type { Account, AccountRequest, AccountResult } from '../../shared/accounts'
import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { TokenForm } from './TokenForm'
import './github.css'

export async function requestAccount(
  request: AccountRequest,
): Promise<AccountResult | { kind: 'invalid-token' }> {
  const result = await window.kiroku.githubAccounts(request)
  if (
    request.action === 'verify-token' &&
    result.status === 'error' &&
    result.error.code === 'INVALID_REQUEST'
  )
    return { kind: 'invalid-token' }
  return result.status === 'ok' ? result.data : { kind: 'unavailable' }
}

export function GitHubSignIn({
  close,
  done,
  current,
  saving,
}: {
  close: () => void
  saving: (busy: boolean) => void
  current?: Account
  done: (account: Account) => void
}) {
  const { t } = useTranslation()
  const [detected, setHint] = useState<string>()
  const hint = current?.login ?? detected
  const [token, setToken] = useState(false)
  const [remember, setRemember] = useState(true)
  const [guide, setGuide] = useState(false)
  const [choices, setChoices] = useState<Extract<AccountResult, { kind: 'choices' }>['choices']>()
  const [preview, setPreview] = useState<Extract<AccountResult, { kind: 'preview' }>>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const active = useRef({ pending: false, serial: 0 })
  useEffect(() => {
    const operation = active.current
    let mounted = true
    void window.kiroku.getGitHubCliHint().then((result) => {
      if (mounted && result.status === 'ok' && result.data.kind === 'configured')
        setHint(result.data.login)
    })
    return () => {
      mounted = false
      operation.serial++
      if (operation.pending) void requestAccount({ action: 'cancel' })
    }
  }, [])
  async function run(request: AccountRequest) {
    const operation = active.current
    const key = ++operation.serial
    setError('')
    setBusy(true)
    operation.pending = request.action === 'verify-token' || request.action === 'verify-cli'
    if (request.action === 'confirm') saving(true)
    const result = await requestAccount(
      current && (request.action === 'verify-token' || request.action === 'verify-cli')
        ? { ...request, replacing: current.version }
        : request,
    )
    if (request.action === 'confirm') saving(false)
    if (key !== operation.serial) return
    setBusy(false)
    operation.pending = result.kind === 'preview'
    if (result.kind === 'accounts' && result.accounts[0]) {
      done(result.accounts[0])
      return
    }
    if (result.kind === 'rate-limited') {
      setError(t('gh.limit', { time: new Date(result.retryAt).toLocaleString() }))
      return
    }
    if (result.kind === 'preview') {
      if (result.previous?.version !== current?.version) {
        operation.pending = false
        void requestAccount({ action: 'cancel' })
        setError(t('gh.changed'))
        return
      }
      setGuide(false)
      setPreview(result)
      return
    }
    if (result.kind === 'choices' && result.choices.length) {
      setChoices(result.choices)
      return
    }
    if (request.action === 'confirm') setPreview(undefined)
    setError(
      result.kind === 'invalid-token'
        ? t('gh.invalid')
        : result.kind === 'storage-unavailable'
          ? t('gh.storageError')
          : result.kind === 'rejected'
            ? request.action === 'verify-cli'
              ? t('gh.cliFailed')
              : t('gh.rejected')
            : result.kind === 'wrong-account'
              ? t('gh.mismatch')
              : result.kind === 'save-failed'
                ? t('gh.failed')
                : request.action === 'list-cli'
                  ? t('gh.noCli')
                  : t('gh.unavailable'),
    )
  }
  function back() {
    const operation = active.current
    operation.serial++
    if (operation.pending) void requestAccount({ action: 'cancel' })
    operation.pending = false
    setBusy(false)
    setError('')
    if (preview) setPreview(undefined)
    else if (token) {
      setToken(false)
      setGuide(false)
    } else if (choices) setChoices(undefined)
    else close()
  }
  function cli(login: string) {
    void run({ action: 'verify-cli', login })
  }
  const next = preview?.next
  return (
    <div className={'gh-flow' + (guide ? ' with-guide' : '')}>
      <button className="gh-back" onClick={back} disabled={busy && !!preview}>
        <span aria-hidden className="i-lucide-arrow-left" />
        {t('gh.back')}
      </button>
      <h2>
        <span aria-hidden className="icon i-lucide-github" />
        {current ? t('gh.replace', { login: current.login }) : t('gh.connect')}
      </h2>
      {next ? (
        <div className="gh-review">
          <strong>@{next.login}</strong>
          <p>
            {next.method === 'cli'
              ? t('gh.cli')
              : next.method === 'classic'
                ? t('tokenForm.classic')
                : t('tokenForm.fine')}
          </p>
          <p>
            {next.method === 'cli'
              ? t('gh.terminal')
              : next.sessionOnly
                ? t('tokenForm.session')
                : t('tokenForm.encrypted')}
          </p>
          {preview?.previous && (
            <>
              <p>{preview.previous.method === 'cli' ? t('gh.replaceCli') : t('gh.replaceToken')}</p>
              <p>{t('gh.replaceGrants')}</p>
              <p>
                {next.notifications === 'unavailable'
                  ? t('gh.notificationsOff')
                  : t('gh.notificationsUnknown')}{' '}
                {preview.liveEvents === 'unavailable' ? t('gh.eventsOff') : t('gh.eventsUnknown')}{' '}
                {t('gh.reviewUnknown')}
              </p>
            </>
          )}
          <button
            className="gh-confirm primary"
            disabled={busy}
            onClick={() => run({ action: 'confirm', preview: next.version })}
          >
            {current ? t('gh.apply') : t('gh.connect')}
          </button>
        </div>
      ) : token ? (
        <TokenForm
          busy={busy}
          remember={remember}
          setRemember={setRemember}
          onHelp={setGuide}
          submit={(value, persist) =>
            void run({ action: 'verify-token', token: value, remember: persist })
          }
        />
      ) : (
        <div className="gh-options">
          {choices ? (
            choices.map(({ login, active }) => (
              <button disabled={busy} key={login} onClick={() => cli(login)}>
                @{login}
                {active && <small>{t('gh.active')}</small>}
              </button>
            ))
          ) : (
            <>
              {hint && (
                <button className="primary" disabled={busy} onClick={() => cli(hint)}>
                  <span className="icon i-lucide-terminal" aria-hidden />
                  <span>
                    {t('gh.cli')}
                    <small>{t('gh.continue', { login: hint })}</small>
                  </span>
                  <span className="icon i-lucide-arrow-right" aria-hidden />
                </button>
              )}
              {!current && (
                <button disabled={busy} onClick={() => run({ action: 'list-cli' })}>
                  <span className="icon i-lucide-users" aria-hidden />
                  <span>
                    {hint ? t('gh.another') : t('gh.cli')}
                    <small>{t('gh.check')}</small>
                  </span>
                  <span className="icon i-lucide-chevron-right" aria-hidden />
                </button>
              )}
              <button
                className="gh-pat"
                disabled={busy}
                onClick={() => {
                  setError('')
                  setToken(true)
                }}
              >
                <span className="icon i-lucide-key-round" aria-hidden />
                <span>
                  {t('tokenForm.label')}
                  <small>{t('gh.without')}</small>
                </span>
                <span className="icon i-lucide-chevron-right" aria-hidden />
              </button>
            </>
          )}
        </div>
      )}
      {error && <p role="alert">{error}</p>}
      {busy && <p role="status">{t('gh.working')}</p>}
    </div>
  )
}
