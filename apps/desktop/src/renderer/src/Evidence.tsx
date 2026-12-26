import { useVisitPosition, VisitContext } from './VisitState'
import { usePassage } from './usePassage'
import { Divider, useLayout } from './ReaderLayout'
import { ComparisonRead } from './Comparison'
import { useContext } from 'react'
import { purposeOf } from '../../shared/records/outline'
import type {
  EvidenceCitation,
  EvidencePreview,
  RecordDetail,
  ReaderApi,
} from '../../shared/bridge'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Button } from '@base-ui/react/button'
import { useTranslation } from 'react-i18next'
import Body from './Body'
import ImagePreview from './ImagePreview'
import './evidence.css'

interface Props {
  viewId: string
  detail: RecordDetail
  selected?: EvidenceCitation
  choose: (citation: EvidenceCitation, whole?: boolean) => void
  whole: boolean
  reveal: (citation: EvidenceCitation) => void
}

type Reply = Awaited<ReturnType<ReaderApi['openEvidence']>>

function fileSize(bytes: number, language: string) {
  const unit = bytes < 1024 ? 0 : bytes < 1024 ** 2 ? 1 : 2
  return (
    (bytes / 1024 ** unit).toLocaleString(language, { maximumFractionDigits: 1 }) +
    ' ' +
    ['B', 'KiB', 'MiB'][unit]
  )
}

function Original({
  stale,
  viewId,
  recordRef,
  preview,
}: {
  viewId: string
  recordRef: string
  preview: EvidencePreview
  stale: boolean
}) {
  const { t, i18n } = useTranslation()
  const [pending, setPending] = useState(false)
  const [error, setError] = useState<string>()
  const extension = /\.([a-z0-9]{1,16})$/i.exec(preview.name)?.[1].toUpperCase()
  async function show() {
    setPending(true)
    setError(undefined)
    const result = await window.kiroku.revealEvidence({ viewId, recordRef, fileId: preview.fileId })
    if (result.status === 'error') setError(result.error.code)
    setPending(false)
  }
  return (
    <>
      <div className="evidence-original">
        <span title={preview.name}>{preview.name}</span>
        {preview.kind !== 'image' && (
          <small>
            {extension ?? t('unknownFileType')} · {fileSize(preview.size, i18n.language)}
          </small>
        )}
        <Button disabled={pending || stale} onClick={show}>
          <span className="icon i-lucide-folder-search" aria-hidden="true" />
          {t('showInFinder')}
        </Button>
      </div>
      {error && (
        <div role="alert" className="hold section-warning">
          {error === 'ACCESS_DENIED'
            ? t('accessDenied')
            : error === 'RECORD_MISSING'
              ? t('missingRecord')
              : error === 'EVIDENCE_MISSING'
                ? t('fileMissing')
                : error === 'STALE_VIEW'
                  ? t('changedRecord')
                  : t('finderError')}
        </div>
      )}
    </>
  )
}

export function Preview({ preview }: { preview: EvidencePreview }) {
  const { t, i18n } = useTranslation()
  const content = useRef<HTMLDivElement>(null)
  const positioned = useRef(false)
  const heading = preview.kind === 'markdown' ? preview.heading : undefined
  useLayoutEffect(() => {
    const root = content.current
    if (!root) return
    for (const node of root.querySelectorAll('[data-cited]')) node.removeAttribute('data-cited')
    if (!heading) return
    const start = root.querySelector<HTMLElement>(`[data-heading="${heading.start}"]`)
    if (!start) return
    const depth = Number(start.tagName.slice(1))
    for (let el: Element | null = start; el; el = el.nextElementSibling) {
      if (el !== start && /^H[1-6]$/.test(el.tagName) && Number(el.tagName.slice(1)) <= depth) break
      el.setAttribute('data-cited', '')
    }
    if (!positioned.current) start.scrollIntoView({ block: 'center' })
    positioned.current = true
  }, [heading])
  if (preview.kind === 'details') {
    const reasons = {
      'too-large': t('largeEvidence'),
      'invalid-encoding': t('invalidEvidence'),
      unsupported: t('unsupportedEvidence'),
      'invalid-image': t('invalidImage'),
      animated: t('animatedImage'),
      dimensions: t('imageDimensions'),
    } as const
    return (
      <p className="evidence-details" role="status">
        {reasons[preview.reason]}
      </p>
    )
  }
  if (preview.kind === 'image')
    return <ImagePreview image={preview} size={fileSize(preview.size, i18n.language)} />
  if (preview.kind === 'source' || preview.kind === 'excerpt')
    return (
      <div className="evidence-source">
        <p>{t('evidenceSource')}</p>
        {preview.kind === 'excerpt' ? (
          <>
            <pre>{preview.head}</pre>
            <p className="evidence-omission">{t('evidenceOmission')}</p>
            <pre>{preview.tail}</pre>
          </>
        ) : (
          <pre>{preview.text}</pre>
        )}
      </div>
    )
  return (
    <div ref={content}>
      <Body text={preview.text} webLinks={preview.webLinks} />
    </div>
  )
}

function Document({
  viewId,
  recordRef,
  citation,
  whole,
  warn,
  onHeading,
}: {
  onHeading: (heading: string) => void
  warn: (id: string) => void
  viewId: string
  recordRef: string
  citation: EvidenceCitation
  whole: boolean
}) {
  const { t } = useTranslation()
  const visit = useContext(VisitContext)
  const observe = useContext(ComparisonRead)
  const [reply, setReply] = useState<Reply>()
  const [loadedView, setLoadedView] = useState('')
  const [retry, setRetry] = useState(0)
  const [unresolved, setUnresolved] = useState(false)
  useEffect(() => {
    let current = true
    async function load() {
      const request = { viewId, recordRef }
      let result = await window.kiroku.openEvidence({
        ...request,
        target: whole
          ? { kind: 'file', fileId: citation.fileId }
          : { kind: 'citation', citationId: citation.citationId },
      })
      if (!current) return
      if (!whole)
        observe(
          citation.citationId,
          result.status === 'ok' &&
            'text' in result.data &&
            !!result.data.text.trim() &&
            (!citation.fragment || (result.data.kind === 'markdown' && !!result.data.heading)),
        )
      const unavailableHeading =
        result.status === 'error' && result.error.code === 'PASSAGE_NOT_FOUND'
      if (unavailableHeading) {
        result = await window.kiroku.openEvidence({
          ...request,
          target: { kind: 'file', fileId: citation.fileId },
        })
      }
      if (current) {
        warn(
          result.status === 'error' &&
            (result.error.code === 'EVIDENCE_MISSING' || result.error.code === 'ACCESS_DENIED')
            ? citation.fileId
            : result.status === 'ok' && unavailableHeading
              ? citation.citationId
              : '',
        )
        const title =
          result.status === 'ok' && result.data.kind === 'markdown'
            ? (result.data.heading?.title ?? '')
            : ''
        onHeading(title)
        visit?.slots.set(
          'heading',
          title && !whole ? { citationId: citation.citationId, title } : undefined,
        )
        setUnresolved(unavailableHeading)
        setLoadedView(viewId)
        setReply(result)
      }
    }
    void load()
    return () => {
      current = false
    }
  }, [viewId, recordRef, citation, whole, retry, warn, onHeading, observe, visit])
  const documentRoot = useRef<HTMLDivElement>(null)
  useVisitPosition(
    documentRoot,
    'document' + citation.path + citation.fragment,
    reply?.status === 'ok',
  )
  usePassage(documentRoot, reply?.status === 'ok' ? reply.data.kind : undefined)
  if (!reply) return <p role="status">{t('loadingRecords')}</p>
  if (reply.status === 'error') {
    const denied = reply.error.code === 'ACCESS_DENIED'
    const missing = reply.error.code === 'EVIDENCE_MISSING'
    return (
      <div role="alert" className="unavailable">
        <span aria-hidden="true" className={denied ? 'i-lucide-lock' : 'i-lucide-file-x'} />
        <b>{denied ? t('accessDenied') : missing ? t('fileMissing') : t('previewUnavailable')}</b>
        <p>
          {denied
            ? t('deniedExplanation')
            : missing
              ? t('missingExplanation')
              : reply.error.code === 'RECORD_MISSING'
                ? t('missingRecord')
                : reply.error.code === 'STALE_VIEW'
                  ? t('changedRecord')
                  : t('previewRetry')}
        </p>
        <Button
          onClick={() => {
            setReply(undefined)
            setUnresolved(false)
            setRetry(retry + 1)
          }}
        >
          {t('retryEvidence')}
        </Button>
      </div>
    )
  }
  return (
    <>
      <Original
        key={loadedView}
        stale={loadedView !== viewId}
        viewId={loadedView}
        recordRef={recordRef}
        preview={reply.data}
      />
      {!whole && citation.fragment && reply.data.kind !== 'markdown' && (
        <div className="hold section-warning" role="status">
          {t('sectionUnverified', { section: citation.fragment })}
        </div>
      )}
      {unresolved && reply.data.kind === 'markdown' && (
        <div className="hold section-warning" role="status">
          {t('sectionMissing', { section: citation.fragment ?? citation.label })}
        </div>
      )}
      <div
        key={unresolved ? 'missing' : reply.data.kind}
        className="document"
        ref={documentRoot}
        tabIndex={0}
      >
        <Preview key={reply.data.kind === 'image' ? loadedView : 'text'} preview={reply.data} />
      </div>
    </>
  )
}

export default function Evidence({ detail, viewId, selected, choose, whole, reveal }: Props) {
  const { t } = useTranslation()
  const [heading, onHeading] = useState('')
  const [warning, warn] = useState('')
  const [byPurpose, setByPurpose] = useState(false)
  // A refresh replaces IPC IDs. Only a new navigation should reset the document.
  const [navigation, setNavigation] = useState(0)
  const [drawer, setDrawer] = useState(false)
  const { hidden, setHidden, files: fileWidth } = useLayout()
  const pane = useRef<HTMLDivElement>(null)
  const fileList = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    if (!pane.current) return
    const observer = new ResizeObserver(([entry]) => {
      if (entry.contentRect.width >= 740) setDrawer(false)
    })
    observer.observe(pane.current)
    return () => observer.disconnect()
  }, [detail])
  useLayoutEffect(() => {
    if (drawer) fileList.current?.querySelector('button')?.focus()
  }, [drawer])
  const [previousRecord, setPreviousRecord] = useState(detail.recordRef)
  if (previousRecord !== detail.recordRef) {
    setPreviousRecord(detail.recordRef)
    onHeading('')
    warn('')
  }
  const labels = {
    actions: t('actions'),
    reviewEvidence: t('reviewEvidence'),
    history: t('history'),
    verification: t('verification'),
    decisions: t('decisions'),
    background: t('background'),
    relatedWork: t('relatedWork'),
    implementation: t('implementation'),
  }
  const files = new Map<string, EvidenceCitation[]>()
  const lines = detail.text.split(/\r?\n/)
  for (const citation of detail.citations) {
    const key = byPurpose ? labels[purposeOf(detail.outline, citation)] : citation.fileId
    const group = files.get(key)
    if (group) group.push(citation)
    else files.set(key, [citation])
  }
  const toggle = useRef<HTMLButtonElement>(null)
  function close() {
    setDrawer(false)
    toggle.current?.focus()
  }
  function open(item: EvidenceCitation, file = false) {
    if (item !== selected || file !== whole) {
      setNavigation((value) => value + 1)
      onHeading('')
    }
    choose(item, file)
    if (drawer) close()
  }
  if (!files.size) return <p role="status">{t('noEvidence')}</p>
  return (
    <div
      className="evidence-pane"
      ref={pane}
      data-open={drawer}
      onKeyDown={(e) => {
        if (drawer && !e.defaultPrevented && e.key === 'Escape') {
          e.preventDefault()
          close()
        }
      }}
    >
      <div className="evidence-tools">
        <Button
          className="files-wide"
          aria-label={hidden ? t('showFiles') : t('hideFiles')}
          aria-expanded={!hidden}
          onClick={() => setHidden(!hidden)}
        >
          <span className="icon i-lucide-panel-left" aria-hidden="true" />
          {t('files')}
        </Button>
        <Button ref={toggle} aria-expanded={drawer} onClick={() => setDrawer(!drawer)}>
          <span className="icon i-lucide-panel-left" aria-hidden="true" />
          {t('files')}
        </Button>
        {selected && (
          <span>
            {selected.name}
            {heading && ' / ' + heading}
          </span>
        )}
      </div>
      <div className="evidence-layout" data-hidden={hidden}>
        <div className="evidence-files" ref={fileList} style={{ width: fileWidth }}>
          <div className="evidence-group-mode">
            <Button aria-pressed={!byPurpose} onClick={() => setByPurpose(false)}>
              {t('byFile')}
            </Button>
            <Button aria-pressed={byPurpose} onClick={() => setByPurpose(true)}>
              {t('byPurpose')}
            </Button>
          </div>
          {Array.from(files, ([id, items]) => (
            <div key={id}>
              <b>
                {byPurpose ? (
                  id
                ) : (
                  <Button
                    className="file-entry"
                    aria-current={whole && selected?.fileId === id}
                    onClick={() => open(items[0], true)}
                  >
                    <span aria-hidden="true" className="icon i-lucide-file-text" />
                    {items[0].path.split('/').slice(-2).join('/')}
                  </Button>
                )}
                {warning === id && (
                  <span
                    className="icon hold i-lucide-triangle-alert"
                    role="img"
                    aria-label={t('previewUnavailable')}
                  />
                )}
              </b>
              <details
                open={byPurpose || items.some((c) => c.fileId === selected?.fileId)}
                className="citation-list"
              >
                <summary>{t('citationCount', { count: items.length })}</summary>
                {items.map((item) => (
                  <div className="evidence-use" key={item.citationId}>
                    <Button aria-current={!whole && item === selected} onClick={() => open(item)}>
                      {(warning === item.citationId || (byPurpose && warning === item.fileId)) && (
                        <span
                          className="icon hold i-lucide-triangle-alert"
                          role="img"
                          aria-label={t('previewUnavailable')}
                        />
                      )}
                      {item.label || item.fragment || item.name}
                    </Button>
                    <small>
                      {byPurpose ? item.name : t(purposeOf(detail.outline, item))} ·{' '}
                      {t('sourceLine', { line: item.line })}
                    </small>
                    <details>
                      <summary>{t('contextExcerpt')}</summary>
                      <p>{lines[item.line - 1]}</p>
                    </details>
                    <Button className="reveal-use" onClick={() => reveal(item)}>
                      {t('showInRecord')}
                    </Button>
                  </div>
                ))}
              </details>
            </div>
          ))}
        </div>
        <Divider pane="files" value={fileWidth} />
        <div className="evidence-preview" inert={drawer}>
          {selected ? (
            <Document
              onHeading={onHeading}
              warn={warn}
              whole={whole}
              key={navigation}
              viewId={viewId}
              recordRef={detail.recordRef}
              citation={selected}
            />
          ) : (
            <p role="status">{t('selectEvidence')}</p>
          )}
        </div>
      </div>
    </div>
  )
}
