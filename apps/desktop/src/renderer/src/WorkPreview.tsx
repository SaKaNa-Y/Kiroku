import { PreviewLink } from './PreviewLink'
import type { EvidenceCitation, RecordDetail } from '../../shared/bridge'
import { lazy, Suspense, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { BoardProps } from './Home'
import { steps, visibleSteps, type HomeItem, type Group } from './homeItems'
const Body = lazy(() => import('./Body'))

function Content({ viewId, recordRef }: { viewId: string; recordRef: string }) {
  const { t } = useTranslation()
  const [text, setText] = useState<RecordDetail | null>()
  const [link, setLink] = useState<EvidenceCitation>()
  useEffect(() => {
    let current = true
    void window.kiroku.getRecord({ viewId, recordRef }).then((result) => {
      if (current) setText(result.status === 'ok' ? result.data : null)
    })
    return () => {
      current = false
    }
  }, [viewId, recordRef])
  return text === null ? (
    <p role="alert">{t('previewUnavailable')}</p>
  ) : text === undefined ? (
    <p role="status">{t('loadingRecords')}</p>
  ) : (
    <Suspense fallback={t('loadingRecords')}>
      <Body
        text={text.text}
        citations={text.citations}
        choose={(item) => setLink({ ...item, recordRef })}
      />
      {link && <PreviewLink viewId={viewId} citation={link} close={() => setLink(undefined)} />}
    </Suspense>
  )
}

export function WorkPreview({
  items,
  group,
  viewId,
  query,
  initial,
  open,
  close,
}: {
  items: HomeItem[]
  group: Group
  viewId: string
  query: string
  initial: number
  open: BoardProps['open']
  close: () => void
}) {
  const { t } = useTranslation()
  const node = useRef<HTMLDialogElement>(null)
  const [index, select] = useState(initial)
  const item = items[index] ?? items[initial]
  const step = visibleSteps(steps(item.record, group), query, false)[0]
  function enter() {
    close()
    open(item, step)
  }
  useLayoutEffect(() => {
    const dialog = node.current!
    dialog.showModal()
    return () => dialog.close()
  }, [])
  useLayoutEffect(() => {
    const dialog = node.current!
    dialog.querySelector<HTMLElement>('[aria-current="true"]')?.scrollIntoView({ block: 'nearest' })
    dialog.querySelector<HTMLElement>('.board-document')?.scrollTo(0, 0)
  }, [index])
  return (
    <dialog
      ref={node}
      className="board-dialog"
      aria-label={t('board.preview')}
      onCancel={close}
      onKeyDown={(event) => {
        if (event.altKey || event.ctrlKey || event.metaKey || event.nativeEvent.isComposing) return
        const { key } = event
        if (key === 'ArrowDown' || key === 'ArrowUp') {
          event.preventDefault()
          node.current
            ?.querySelector<HTMLButtonElement>('.home-control')
            ?.focus({ preventScroll: true })
          select((current) =>
            Math.max(0, Math.min(items.length - 1, current + (key === 'ArrowDown' ? 1 : -1))),
          )
        } else if (key === 'Enter' && event.target === node.current) {
          event.preventDefault()
          enter()
        }
      }}
    >
      <header className="home-bar">
        <h2>{t(`board.${group}`)}</h2>
        <button className="home-control" onClick={enter}>
          {t('board.open')}
        </button>
        <button className="home-link" onClick={close}>
          {t('close')}
        </button>
      </header>
      <div className="preview-columns">
        <div className="preview-index">
          {items.map(({ project, record }, i) => (
            <button
              className="home-link"
              key={record.recordRef}
              aria-current={i === index}
              onClick={() => select(i)}
              onKeyDown={(event) => {
                if (event.key === 'Enter' && i === index) {
                  event.preventDefault()
                  enter()
                }
              }}
            >
              {project.label} · {record.number} {record.title}
            </button>
          ))}
        </div>
        <div className="board-document" key={item.record.recordRef}>
          {step && <p className="preview-passage">{step}</p>}
          <Content key={item.record.recordRef} viewId={viewId} recordRef={item.record.recordRef} />
        </div>
      </div>
    </dialog>
  )
}
