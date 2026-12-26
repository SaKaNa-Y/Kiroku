import type { ExampleAction, ExamplePrompt } from '../../shared/bridge'
import { Dialog } from '@base-ui/react/dialog'
import { useTranslation } from 'react-i18next'
import './example.css'

interface Props {
  prompt: ExamplePrompt
  busy: boolean
  close: () => void
  run: (action: ExampleAction) => void
}

export function ExampleDialog({ prompt, busy, close, run }: Props) {
  const { t } = useTranslation()
  return (
    <Dialog.Root
      open
      onOpenChange={(open) => {
        if (!open && !busy) close()
      }}
    >
      <Dialog.Portal>
        <Dialog.Backdrop className="shade" />
        <Dialog.Popup className="popup example-dialog" aria-busy={busy}>
          <Dialog.Close className="close" disabled={busy} aria-label={t('close')}>
            <span className="icon i-lucide-x" aria-hidden="true" />
          </Dialog.Close>
          {prompt.kind === 'existing' ? (
            <>
              <Dialog.Title>{t('exampleFound')}</Dialog.Title>
              <Dialog.Description>{t('exampleContinue')}</Dialog.Description>
              <div className="example-summary">
                <span aria-hidden="true" className="icon i-lucide-calendar-days" />
                <div>
                  <strong>Calendar Example</strong>
                  <small>{prompt.path}</small>
                  <div className="stats">
                    {[
                      t('recordCount', { count: prompt.count }),
                      prompt.edited && t('exampleEdited', { count: prompt.edited }),
                      prompt.added && t('exampleAdded', { count: prompt.added }),
                    ]
                      .filter(Boolean)
                      .join(' · ')}
                  </div>
                  <button disabled={busy} className="finder" onClick={() => run('reveal')}>
                    {t('showInFinder')}
                    <span className="icon i-lucide-arrow-up-right" aria-hidden="true" />
                  </button>
                </div>
              </div>
              <p className="keep">{t('exampleKeep')}</p>
              <div className="end">
                <button disabled={busy} onClick={() => run('fresh')}>
                  {t('exampleFresh')}
                </button>
                <button disabled={busy} className="primary" onClick={() => run('reconnect')}>
                  {t('exampleReconnect')}
                </button>
              </div>
            </>
          ) : (
            <>
              <Dialog.Title>{t('exampleChoose')}</Dialog.Title>
              <Dialog.Description aria-live="polite">
                {prompt.kind === 'denied'
                  ? t('exampleDenied')
                  : prompt.kind === 'taken'
                    ? t('exampleTaken')
                    : t('exampleOccupied')}
              </Dialog.Description>
              <div className="blocked">
                <span
                  aria-hidden="true"
                  className={
                    prompt.kind === 'denied' ? 'icon i-lucide-lock-keyhole' : 'icon i-lucide-folder'
                  }
                />
                {prompt.path}
              </div>
              <div className="caption">{t('exampleLocation')}</div>
              <div className="dest">
                <span>{prompt.destination ?? t('exampleParent')}</span>
                <button disabled={busy} className="change" onClick={() => run('change')}>
                  {t('exampleChange')}
                </button>
              </div>
              <div className="end">
                {prompt.fresh ? (
                  <button disabled={busy} onClick={() => run('back')}>
                    {t('exampleBack')}
                  </button>
                ) : (
                  <Dialog.Close disabled={busy}>{t('cancel')}</Dialog.Close>
                )}
                <button
                  className="primary"
                  disabled={busy || !prompt.destination}
                  onClick={() => run('create')}
                >
                  {t('exampleCreate')}
                </button>
              </div>
            </>
          )}
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  )
}
