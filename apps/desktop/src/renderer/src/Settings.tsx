import { ChecksSettings } from './checks'
import { useGitHub } from './GitHubProvider'
import { RecapSettings } from './recap/Recap'
import type { ReactNode } from 'react'
import type { PreferenceState } from '../../shared/preferences'
import { AlertDialog } from '@base-ui/react/alert-dialog'
import { Dialog } from '@base-ui/react/dialog'
import { useState, useRef } from 'react'
import { useTranslation } from 'react-i18next'
import { SessionDiagnostics } from './SessionDiagnostics'
import { GitHubSettings, useSettingsDialog } from './GitHubSettings'
import './settings.css'

export function Settings({
  state,
  retry,
  reset,
  children,
}: {
  state: PreferenceState
  retry: () => Promise<void>
  reset: () => void
  children: ReactNode
}) {
  const { account } = useGitHub()
  const [settingsOpen, showSettings] = useSettingsDialog()
  const { t } = useTranslation()
  const [diagnostics, show] = useState(false)
  const [attempt, retried] = useState<number>()
  const entry = useRef<HTMLButtonElement>(null)
  const problem = state.problem
  const attempted = state.retry
  const target =
    attempted?.kind === 'set'
      ? 'language' in attempted
        ? attempted.language
        : attempted.appearance
      : undefined
  const blocked = problem === 'newer' || problem === 'denied'
  return (
    <Dialog.Root
      open={settingsOpen}
      onOpenChange={(open) => {
        showSettings(open)
        if (!open) show(false)
      }}
    >
      <Dialog.Trigger
        className={problem ? 'gear has-warning' : 'gear'}
        aria-label={problem ? t('preferences.warning') : t('settings')}
        title={t('settings')}
      >
        <span aria-hidden="true" className="icon i-lucide-settings" />
      </Dialog.Trigger>
      <Dialog.Portal>
        <Dialog.Backdrop className="shade" />
        <Dialog.Popup className="popup preferences">
          <Dialog.Close className="close" aria-label={t('close')}>
            <span aria-hidden="true" className="icon i-lucide-x" />
          </Dialog.Close>
          {diagnostics ? (
            <SessionDiagnostics
              warning={!!problem}
              back={() => {
                show(false)
                requestAnimationFrame(() => entry.current?.focus())
              }}
            />
          ) : (
            <>
              <Dialog.Title>{t('settings')}</Dialog.Title>
              {children}
              <RecapSettings />
              {account?.state === 'connected' && (
                <ChecksSettings key={account.version} account={account} />
              )}
              <GitHubSettings />
              {problem && (
                <div className={'notice ' + problem} role="alert">
                  <span
                    aria-hidden="true"
                    className={
                      problem === 'newer' ? 'icon i-lucide-info' : 'icon i-lucide-triangle-alert'
                    }
                  />
                  <div>
                    <strong>{t(`preferences.${problem}.title`)}</strong>
                    <p>
                      {problem === 'write' && target
                        ? t('preferences.attempted', {
                            value:
                              target === 'en'
                                ? t('english')
                                : target === 'zh-Hans'
                                  ? t('chinese')
                                  : t(target),
                          })
                        : t(`preferences.${problem}.description`)}
                    </p>
                    {attempt === state.revision && (
                      <p className="again">{t('preferences.again')}</p>
                    )}
                    <button
                      className="retry"
                      onClick={async () => {
                        await retry()
                        retried(state.revision + 1)
                      }}
                    >
                      <span className="icon i-lucide-refresh-cw" />
                      {problem === 'newer' ? t('preferences.check') : t('preferences.retry')}
                    </button>
                  </div>
                </div>
              )}
              {!blocked && (
                <div className="pref-actions">
                  <AlertDialog.Root>
                    <AlertDialog.Trigger className="reset">
                      <span className="icon i-lucide-rotate-ccw" />
                      {t('preferences.reset')}
                    </AlertDialog.Trigger>
                    <AlertDialog.Portal>
                      <AlertDialog.Backdrop className="shade over" />
                      <AlertDialog.Popup className="popup reset-confirm">
                        <AlertDialog.Title>{t('preferences.confirm')}</AlertDialog.Title>
                        <AlertDialog.Description>{t('preferences.scope')}</AlertDialog.Description>
                        <div className="actions">
                          <AlertDialog.Close>{t('cancel')}</AlertDialog.Close>
                          <AlertDialog.Close className="primary" onClick={reset}>
                            {t('preferences.reset')}
                          </AlertDialog.Close>
                        </div>
                      </AlertDialog.Popup>
                    </AlertDialog.Portal>
                  </AlertDialog.Root>
                </div>
              )}
              <button ref={entry} className="entry" onClick={() => show(true)}>
                <span className="icon i-lucide-activity" />
                {t('diagnostics.title')}
                <span className="icon i-lucide-chevron-right" />
              </button>
            </>
          )}
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  )
}
