import { Dialog } from '@base-ui/react/dialog'
import {
  createContext,
  type RefObject,
  lazy,
  Suspense,
  useContext,
  useLayoutEffect,
  useRef,
  useState,
} from 'react'
import { useTranslation } from 'react-i18next'
import type { EvidencePreview, RecordDetail } from '../../../shared/bridge'

import { ComparisonRead, hasPassage } from '../Comparison'

const Preview = lazy(async () => ({ default: (await import('../Evidence')).Preview }))

export const ReplyAnchor = createContext<RefObject<HTMLButtonElement | null> | null>(null)

export interface SourceProps {
  viewId: string
  detail: RecordDetail
  label: string
}

export function Source({
  detail,
  label,
  viewId,
  line,
  citation,
  fallbackFocus,
}: SourceProps & {
  line?: number
  citation?: string
  fallbackFocus?: RefObject<HTMLButtonElement | null>
}) {
  const { t } = useTranslation()
  const observe = useContext(ComparisonRead)
  const anchor = useContext(ReplyAnchor)
  const trigger = useRef<HTMLButtonElement>(null)
  const returnToReply = useRef(false)
  const [open, setOpen] = useState(false)
  const [preview, setPreview] = useState<EvidencePreview | null>()
  const mark = useRef<HTMLElement>(null)
  const link = citation && detail.citations.find((c) => c.citationId === citation)
  useLayoutEffect(() => {
    if (!open) return
    if (!citation) {
      const id = requestAnimationFrame(() => mark.current?.scrollIntoView({ block: 'center' }))
      return () => cancelAnimationFrame(id)
    }
    let live = true
    void window.kiroku
      .openEvidence({
        viewId,
        recordRef: detail.recordRef,
        target: { kind: 'citation', citationId: citation },
      })
      .then((result) => {
        if (live) setPreview(result.status === 'ok' ? result.data : null)
      })
    return () => {
      live = false
    }
  }, [viewId, detail, citation, open])
  const target = open && line ? detail.text.split(/\r?\n/) : []
  return (
    <Dialog.Root
      open={open}
      onOpenChange={(next) => {
        // In the pending-only view the row can disappear once confirmed.
        // Keep the report mounted until the reader has finished with it.
        if (!next && link && preview !== undefined)
          observe(link.citationId, hasPassage(link, preview))
        if (next) returnToReply.current = false
        setOpen(next)
        setPreview(undefined)
      }}
    >
      <Dialog.Trigger ref={trigger} className="recap-source">
        {link ? link.label || link.name : line ? t('sourceLine', { line }) : t('recap.read')}
      </Dialog.Trigger>
      <Dialog.Portal>
        <Dialog.Backdrop className="shade over" />
        <Dialog.Popup
          className="recap-preview"
          finalFocus={() => {
            if (returnToReply.current && anchor?.current) {
              anchor.current.scrollIntoView({ block: 'center' })
              return anchor.current
            }
            if (!trigger.current && fallbackFocus?.current) {
              fallbackFocus.current.scrollIntoView({ block: 'nearest' })
              return fallbackFocus.current
            }
            return true
          }}
        >
          <header>
            <Dialog.Title>
              {label}
              {link && ' · ' + link.name}
            </Dialog.Title>
            {anchor && <Dialog.Close>{t('recap.back')}</Dialog.Close>}
            <Dialog.Close
              onClick={() => {
                returnToReply.current = true
              }}
            >
              {t('recap.return')}
            </Dialog.Close>
          </header>
          <div className="recap-body">
            {citation ? (
              preview === null ? (
                <p role="alert">{t('recap.unavailable')}</p>
              ) : (
                preview && (
                  <Suspense fallback={t('work.loading')}>
                    <Preview preview={preview} />
                  </Suspense>
                )
              )
            ) : line ? (
              <pre>
                {target.slice(0, line - 1).join('\n')}
                {line > 1 && '\n'}
                <mark ref={mark}>{target[line - 1]}</mark>
                {'\n'}
                {target.slice(line).join('\n')}
              </pre>
            ) : (
              <pre>{detail.text}</pre>
            )}
          </div>
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  )
}
