import type { SessionHistory } from '../../shared/diagnostics'
import { events, formatHistory } from '../../shared/diagnostics'
import { Dialog } from '@base-ui/react/dialog'
import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'

export function SessionDiagnostics({ back, warning }: { back: () => void; warning: boolean }) {
  const { t } = useTranslation()
  const [history, update] = useState<SessionHistory>()
  const [failure, failed] = useState(false)
  const [preview, freeze] = useState<string>()
  const [copied, mark] = useState<'done' | 'manual'>()
  const heading = useRef<HTMLHeadingElement>(null)
  const text = useRef<HTMLTextAreaElement>(null)
  const groups = history?.groups ?? []
  const report = history ? formatHistory(history) : ''
  function accept(next: SessionHistory) {
    update((current) => (current && current.revision > next.revision ? current : next))
  }
  async function load(action: 'read' | 'clear') {
    const result = await window.kiroku.sessionHistory({ action })
    failed(result.status !== 'ok')
    if (result.status === 'ok') accept(result.data)
  }
  useEffect(() => {
    const unsubscribe = window.kiroku.onHistory(accept)
    void window.kiroku.sessionHistory({ action: 'read' }).then((result) => {
      if (result.status === 'ok') accept(result.data)
      else failed(true)
    })
    return unsubscribe
  }, [])
  useEffect(() => {
    heading.current?.focus()
  }, [preview])
  function show(next?: string) {
    freeze(next)
    mark(undefined)
  }
  async function copy() {
    if (!preview) return
    try {
      await navigator.clipboard.writeText(preview)
      if (text.current?.value === preview) mark('done')
    } catch {
      if (text.current?.value === preview) {
        text.current.select()
        mark('manual')
      }
    }
  }
  return (
    <>
      <button className="back" onClick={() => (preview ? show() : back())}>
        <span className="icon i-lucide-chevron-left" />
        {preview ? t('diagnostics.title') : t('settings')}
      </button>
      <Dialog.Title ref={heading} tabIndex={-1}>
        {preview ? t('diagnostics.previewTitle') : t('diagnostics.title')}
      </Dialog.Title>
      {preview ? (
        <>
          <p className="desc">{t('diagnostics.previewHint')}</p>
          <textarea
            className="snapshot"
            aria-label={t('diagnostics.previewTitle')}
            ref={text}
            readOnly
            value={preview}
          />
          {report !== preview && (
            <div className="bar">
              <span>{t('diagnostics.changed')}</span>
              <button className="clear" onClick={() => show(report)}>
                {t('diagnostics.refresh')}
              </button>
            </div>
          )}
          {copied === 'manual' && (
            <p className="desc" role="status">
              {t('codeManual')}
            </p>
          )}
          <div className="actions">
            <button className="cta" onClick={copy}>
              <span className={copied === 'done' ? 'icon i-lucide-check' : 'icon i-lucide-copy'} />
              {copied === 'done' ? t('codeCopied') : t('codeCopy')}
            </button>
          </div>
        </>
      ) : (
        <>
          <p className="desc">{t('diagnostics.hint')}</p>
          <div className="bar">
            <strong>{t('diagnostics.session')}</strong>
            {groups.length > 0 && (
              <button className="clear" onClick={() => void load('clear')}>
                {t('diagnostics.clear')}
              </button>
            )}
          </div>
          {failure && (
            <div role="alert">
              {t('diagnostics.failed')}{' '}
              <button className="retry" onClick={() => void load('read')}>
                {t('preferences.retry')}
              </button>
            </div>
          )}
          <div className="log" aria-live="polite">
            {history && !groups.length && (
              <div className="empty">
                <span className="icon i-lucide-list-checks" />
                {t('diagnostics.empty')}
              </div>
            )}
            {groups.map(({ code, repeats }, index) => (
              <div key={index} className="event">
                <span className="icon i-lucide-triangle-alert" />
                <div>
                  {t(`diagnostics.events.${code}`)}
                  <small>{t(`diagnostics.stages.${events[code][0]}`)}</small>
                </div>
                <span className="count">×{repeats}</span>
              </div>
            ))}
          </div>
          {warning && <p className="active">{t('diagnostics.active')}</p>}
          <div className="actions">
            <button disabled={!groups.length} className="cta" onClick={() => show(report)}>
              {t('diagnostics.preview')}
              <span className="icon i-lucide-chevron-right" />
            </button>
          </div>
        </>
      )}
    </>
  )
}
