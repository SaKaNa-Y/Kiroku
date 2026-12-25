import type { ImportProgress, RefreshResult } from '../../shared/bridge'
import type { ReactNode } from 'react'
import { Button } from '@base-ui/react/button'
import { Popover } from '@base-ui/react/popover'
import { useTranslation } from 'react-i18next'
import './refresh.css'

interface Props {
  failure?: Extract<RefreshResult, { status: 'error' }>['error']
  diagnostics: ReactNode
  unavailable: boolean
  watchFailed: boolean
  retryWatch: () => void
  pending: boolean
  disabled: boolean
  canceling: boolean
  progress?: ImportProgress
  success: boolean
  cancel: () => void
  refresh: () => void
  reopen: () => void
}

export default function Refresh({
  unavailable,
  failure,
  diagnostics,
  watchFailed,
  retryWatch,
  pending,
  disabled,
  canceling,
  progress,
  success,
  cancel,
  refresh,
  reopen,
}: Props) {
  const { t } = useTranslation()
  const title = unavailable ? t('collectionUnavailable') : t('refreshFailed')
  // ImportFailure appends the blocking diagnostic after any warnings.
  const diagnostic =
    failure?.code === 'IMPORT_FAILED' ? failure.report.diagnostics.at(-1) : undefined
  const cause = diagnostic
    ? diagnostic.code === 'SOURCE_CHANGED' && diagnostic.field === 'id'
      ? t('sourceReplaced')
      : t(`diagnostic.${diagnostic.code}`, {
          declaredVersion: diagnostic.declaredVersion,
          supportedVersion: diagnostic.supportedVersion,
        })
    : unavailable
      ? t('reopen')
      : failure?.code === 'IMPORT_BUSY'
        ? t('busy')
        : t('refreshInterrupted')
  const label = t('refreshCollection')
  return (
    <div className="refresh-controls">
      {failure && !pending && (
        <Popover.Root>
          <Popover.Trigger className="refresh-warning" title={title} aria-label={title}>
            <span aria-hidden="true" className="icon i-lucide-triangle-alert" />
            <span>{title}</span>
          </Popover.Trigger>
          <Popover.Portal>
            <Popover.Positioner align="end" sideOffset={6}>
              <Popover.Popup className="refresh-problem">
                <Popover.Title>{title}</Popover.Title>
                <Popover.Description>
                  {cause} {t('retained')}
                </Popover.Description>
                {diagnostics && (
                  <details>
                    <summary>{t('viewDiagnostics')}</summary>
                    {diagnostics}
                  </details>
                )}
                <Popover.Close onClick={unavailable ? reopen : refresh}>
                  {unavailable ? t('reopenCollection') : t('retryEvidence')}
                </Popover.Close>
              </Popover.Popup>
            </Popover.Positioner>
          </Popover.Portal>
        </Popover.Root>
      )}
      {pending && (
        <span className={canceling ? 'refresh-canceling' : 'refresh-stage'} role="status">
          {canceling
            ? t('canceling')
            : progress?.stage === 'parsing'
              ? t('parsing', { processed: progress.processed, total: progress.total })
              : progress?.stage === 'checking'
                ? t('checking')
                : progress
                  ? t('scanning')
                  : ''}
        </span>
      )}
      <div className="refresh-action">
        {watchFailed && (
          <Popover.Root>
            <Popover.Trigger
              className="watch-badge"
              title={t('watchStopped')}
              aria-label={t('watchStopped')}
            >
              <span aria-hidden="true">!</span>
            </Popover.Trigger>
            <Popover.Portal>
              <Popover.Positioner align="end" sideOffset={12}>
                <Popover.Popup className="refresh-problem">
                  <Popover.Title>{t('watchStopped')}</Popover.Title>
                  <Popover.Description>{t('watchExplanation')}</Popover.Description>
                  <Popover.Close onClick={retryWatch} disabled={disabled}>
                    {t('watchRetry')}
                  </Popover.Close>
                  <Popover.Close onClick={refresh} disabled={disabled}>
                    {t('refreshNow')}
                  </Popover.Close>
                </Popover.Popup>
              </Popover.Positioner>
            </Popover.Portal>
          </Popover.Root>
        )}
        <Button
          aria-label={label}
          title={label}
          disabled={disabled || unavailable}
          onClick={refresh}
          data-success={success}
        >
          <span
            aria-hidden="true"
            className={
              'icon ' +
              (success ? 'i-lucide-check' : 'i-lucide-refresh-cw') +
              (pending ? ' rotating' : '')
            }
          />
        </Button>
      </div>
      {pending && (
        <Button
          title={canceling ? t('canceling') : t('cancel')}
          aria-label={canceling ? t('canceling') : t('cancel')}
          disabled={canceling}
          onClick={cancel}
        >
          <span aria-hidden="true" className="icon i-lucide-x" />
        </Button>
      )}
    </div>
  )
}
