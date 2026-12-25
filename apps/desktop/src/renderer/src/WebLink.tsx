import { Popover } from '@base-ui/react/popover'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import type { WebLink as Destination } from '../../shared/bridge'
import './web-link.css'

export function WebLink({ link, children }: { link: Destination; children: ReactNode }) {
  const { t } = useTranslation()
  const [open, toggle] = useState(false)
  const [status, setStatus] = useState<'copied' | 'copyFailed' | 'openFailed' | 'opening'>()
  const address = useRef<HTMLParagraphElement>(null)
  useEffect(() => {
    if (status !== 'copied') return
    const timer = window.setTimeout(() => setStatus(undefined), 2000)
    return () => window.clearTimeout(timer)
  }, [status])
  async function copy() {
    try {
      await navigator.clipboard.writeText(link.href)
      setStatus('copied')
    } catch {
      if (address.current) window.getSelection()?.selectAllChildren(address.current)
      setStatus('copyFailed')
    }
  }
  async function visit() {
    setStatus('opening')
    const reply = await window.kiroku.openWebLink(link.request)
    if (reply.status === 'ok') toggle(false)
    else setStatus('openFailed')
  }
  return (
    <Popover.Root
      open={open}
      onOpenChange={(value) => {
        toggle(value)
        setStatus(undefined)
      }}
    >
      <Popover.Trigger className="web-link">
        {children}
        <span aria-hidden className="icon i-lucide-arrow-up-right" />
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Positioner
          sideOffset={8}
          align="start"
          collisionPadding={12}
          className="link-position"
        >
          <Popover.Popup className="link-popup">
            <div className="link-title">
              <span aria-hidden className="icon i-lucide-globe" />
              <Popover.Title>{new URL(link.href).hostname}</Popover.Title>
              <Popover.Close aria-label={t('close')}>
                <span aria-hidden className="icon i-lucide-x" />
              </Popover.Close>
            </div>
            <Popover.Description ref={address} dir="ltr">
              {link.href}
            </Popover.Description>
            {status === 'openFailed' && <p role="alert">{t('webOpenFailed')}</p>}
            {status === 'copyFailed' && <p role="alert">{t('webCopyFailed')}</p>}
            <div className="link-actions">
              <button onClick={copy} disabled={status === 'opening'} aria-live="polite">
                <span
                  aria-hidden
                  className={status === 'copied' ? 'icon i-lucide-check' : 'icon i-lucide-copy'}
                />
                {status === 'copied' ? t('linkCopied') : t('copyLink')}
              </button>
              <button onClick={visit} disabled={status === 'opening'}>
                {t('openInBrowser')}
                <span aria-hidden className="icon i-lucide-external-link" />
              </button>
            </div>
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  )
}
