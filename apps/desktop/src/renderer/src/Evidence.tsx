import { ComparisonRead } from './Comparison'
import { useContext } from 'react'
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
import './evidence.css'

interface Props {
  viewId: string
  detail: RecordDetail
  selected?: EvidenceCitation
  choose: (citation: EvidenceCitation) => void
}

type Reply = Awaited<ReturnType<ReaderApi['openEvidence']>>

function Preview({ preview }: { preview: EvidencePreview }) {
  const { t } = useTranslation()
  const content = useRef<HTMLDivElement>(null)
  const heading = preview.kind === 'markdown' ? preview.heading : undefined
  useLayoutEffect(() => {
    const root = content.current
    if (!root || !heading) return
    const start = root.querySelector<HTMLElement>(`[data-heading="${heading.start}"]`)
    if (!start) return
    const depth = Number(start.tagName.slice(1))
    for (let el: Element | null = start; el; el = el.nextElementSibling) {
      if (el !== start && /^H[1-6]$/.test(el.tagName) && Number(el.tagName.slice(1)) <= depth) break
      el.setAttribute('data-cited', '')
    }
    start.scrollIntoView({ block: 'center' })
  }, [heading])
  if (preview.kind === 'details')
    return (
      <p role="status">
        {preview.reason === 'too-large' ? t('largeEvidence') : t('invalidEvidence')}
      </p>
    )
  if (preview.kind === 'source')
    return (
      <>
        <p role="status">{t('evidenceSource')}</p>
        <pre>{preview.text}</pre>
      </>
    )
  return (
    <div ref={content}>
      <Body text={preview.text} />
    </div>
  )
}

function Document({
  viewId,
  recordRef,
  citation,
  warn,
  onHeading,
}: {
  onHeading: (heading: string) => void
  warn: (id: string) => void
  viewId: string
  recordRef: string
  citation: EvidenceCitation
}) {
  const { t } = useTranslation()
  const observe = useContext(ComparisonRead)
  const [reply, setReply] = useState<Reply>()
  const [retry, setRetry] = useState(0)
  const [unresolved, setUnresolved] = useState(false)
  useEffect(() => {
    let current = true
    async function load() {
      const request = { viewId, recordRef }
      let result = await window.kiroku.openEvidence({
        ...request,
        target: { kind: 'citation', citationId: citation.citationId },
      })
      if (!current) return
      observe(
        citation.citationId,
        result.status === 'ok' &&
          result.data.kind !== 'details' &&
          !!result.data.text.trim() &&
          (!citation.fragment || (result.data.kind === 'markdown' && !!result.data.heading)),
      )
      const unavailableHeading =
        result.status === 'error' && result.error.code === 'PASSAGE_NOT_FOUND'
      if (unavailableHeading) {
        setUnresolved(true)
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
        onHeading(
          result.status === 'ok' && result.data.kind === 'markdown'
            ? (result.data.heading?.title ?? '')
            : '',
        )
        setReply(result)
      }
    }
    void load()
    return () => {
      current = false
    }
  }, [viewId, recordRef, citation, retry, warn, onHeading, observe])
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
      {unresolved && reply.data.kind === 'markdown' && (
        <div className="hold section-warning" role="status">
          {t('sectionMissing', { section: citation.fragment ?? citation.label })}
        </div>
      )}
      <div className="document" tabIndex={0}>
        <Preview preview={reply.data} />
      </div>
    </>
  )
}

export default function Evidence({ detail, viewId, selected, choose }: Props) {
  const { t } = useTranslation()
  const [heading, onHeading] = useState('')
  const [warning, warn] = useState('')
  const [drawer, setDrawer] = useState(false)
  const [previousRecord, setPreviousRecord] = useState(detail.recordRef)
  if (previousRecord !== detail.recordRef) {
    setPreviousRecord(detail.recordRef)
    onHeading('')
    warn('')
  }
  const files = new Map<string, EvidenceCitation[]>()
  for (const citation of detail.citations) {
    const group = files.get(citation.fileId)
    if (group) group.push(citation)
    else files.set(citation.fileId, [citation])
  }
  const toggle = useRef<HTMLButtonElement>(null)
  function close() {
    setDrawer(false)
    toggle.current?.focus()
  }
  if (!files.size) return <p role="status">{t('noEvidence')}</p>
  return (
    <div
      className="evidence-pane"
      data-open={drawer}
      onKeyDown={(e) => {
        if (drawer && e.key === 'Escape') {
          e.preventDefault()
          close()
        }
      }}
    >
      <div className="evidence-tools">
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
      <div className="evidence-layout">
        <div className="evidence-files">
          {Array.from(files, ([id, items]) => (
            <div key={id}>
              <b>
                <span aria-hidden="true" className="icon i-lucide-file-text" />
                {items[0].name}
                {warning === id && (
                  <span
                    className="icon hold i-lucide-triangle-alert"
                    role="img"
                    aria-label={t('previewUnavailable')}
                  />
                )}
              </b>
              {items.map((item) => (
                <Button
                  key={item.citationId}
                  aria-current={item === selected}
                  onClick={() => {
                    if (item !== selected) onHeading('')
                    choose(item)
                    if (drawer) close()
                  }}
                >
                  {warning === item.citationId && (
                    <span
                      className="icon hold i-lucide-triangle-alert"
                      role="img"
                      aria-label={t('previewUnavailable')}
                    />
                  )}
                  {item.label || item.fragment || item.name}
                </Button>
              ))}
            </div>
          ))}
        </div>
        <div className="evidence-preview">
          {selected ? (
            <Document
              onHeading={onHeading}
              warn={warn}
              key={selected.citationId}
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
