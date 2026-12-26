import { lazy, Suspense, useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { EvidenceCitation, EvidencePreview } from '../../shared/bridge'
const Preview = lazy(() => import('./Evidence').then((module) => ({ default: module.Preview })))
export function PreviewLink({
  viewId,
  citation,
  close,
}: {
  viewId: string
  citation: EvidenceCitation
  close: () => void
}) {
  const { t } = useTranslation()
  const [preview, setPreview] = useState<EvidencePreview | null>()
  const dialog = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const node = dialog.current!
    node.showModal()
    let live = true
    if (citation.recordRef)
      void window.kiroku
        .openEvidence({
          viewId,
          recordRef: citation.recordRef,
          target: { kind: 'citation', citationId: citation.citationId },
        })
        .then((reply) => {
          if (live) setPreview(reply.status === 'ok' ? reply.data : null)
        })

    return () => {
      live = false
      node.close()
    }
  }, [viewId, citation])
  return (
    <dialog
      ref={dialog}
      className="board-dialog"
      aria-label={citation.name}
      onCancel={(e) => {
        e.stopPropagation()
        close()
      }}
      onKeyDown={(e) => e.stopPropagation()}
    >
      <header className="home-bar">
        <h2>{citation.name}</h2>
        <button className="home-control" onClick={close}>
          {t('close')}
        </button>
      </header>
      <div className="board-document">
        {!citation.recordRef || preview === null ? (
          <p role="alert">{t('previewUnavailable')}</p>
        ) : preview ? (
          <Suspense fallback={t('loadingRecords')}>
            <Preview preview={preview} />
          </Suspense>
        ) : (
          t('loadingRecords')
        )}
      </div>
    </dialog>
  )
}
