import { ComparisonRead, useComparisons } from './Comparison'
import { findHeading } from '../../shared/records/heading'
import type { ReactNode } from 'react'
import type {
  DuplicateRecord,
  EvidenceCitation,
  RecordDetail,
  RecordSummary,
} from '../../shared/bridge'
import { restoreItem, sameCitation } from './restore'
import Evidence from './Evidence'
import { useCallback, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Button } from '@base-ui/react/button'
import Body from './Body'
import Verification from './Verification'
import { FieldWarnings, WarningSection, WarningMenu } from './FieldWarnings'
import './verification.css'

interface Props {
  onDuplicate: (item: DuplicateRecord) => void
  viewId: string
  detail: RecordDetail
  record: RecordSummary
  status: ReactNode
}

export default function RecordView({ viewId, detail, record, status, onDuplicate }: Props) {
  const { t } = useTranslation()
  const { observe, reading } = useComparisons(detail)
  const [selected, setSelected] = useState<EvidenceCitation>()
  const [showEvidence, setShowEvidence] = useState(false)
  const [previous, setPrevious] = useState(detail)
  const [lost, setLost] = useState(false)
  if (previous !== detail) {
    setPrevious(detail)
    if (selected) {
      const match = restoreItem(previous.citations, detail.citations, selected, sameCitation)
      setSelected(match)
      setLost(!match)
    }
  }
  const recordTab = useRef<HTMLButtonElement>(null)
  const choose = useCallback((item: EvidenceCitation) => {
    setLost(false)
    setSelected(item)
    setShowEvidence(true)
  }, [])
  function links(ids?: string[]) {
    return ids?.map((id) => {
      const item = detail.citations.find((c) => c.citationId === id)
      return (
        item && (
          <Button className="open-citation" key={id} onClick={() => choose(item)}>
            <span className="icon i-lucide-file-text" aria-hidden="true" />
            {item.label || item.name}
          </Button>
        )
      )
    })
  }
  const verification = useRef<HTMLHeadingElement>(null)
  const original = useRef<HTMLDivElement>(null)
  const marked = useRef<HTMLElement | null>(null)
  const { assessment, implementation, nextActions } = detail.reading

  function jump(target: HTMLElement | null) {
    target?.focus({ preventScroll: true })
    target?.scrollIntoView({ block: 'start' })
  }
  function source(line?: number) {
    const target = original.current?.querySelector<HTMLElement>(`[data-line="${line}"]`)
    marked.current?.removeAttribute('data-marked')
    if (target) {
      target.dataset.marked = 'true'
      target.tabIndex = -1
    }
    marked.current = target ?? null
    jump(target ?? original.current)
  }

  const current = reading.builds.find((build) => build.id === reading.currentBuild)
  const header = (
    <header className="record-status">
      <h1>{record.title || t('untitled')}</h1>
      <div className="signals">
        {status}
        {current && (
          <span>
            {t('currentBuild')} · {current.label}
          </span>
        )}
        {record.archiveOutcome && <span>{t(`outcome.${record.archiveOutcome}`)}</span>}
        {record.decisionPending && <span>{t('decisionPending')}</span>}
        {record.reviewHold && (
          <span className="hold">
            <span className="icon i-lucide-circle-pause" aria-hidden="true" />
            {t('reviewHold')}
          </span>
        )}
      </div>
      {nextActions.length > 0 && (
        <div className="compact-next">
          {nextActions[0].when === 'after-merge' ? t('waitingFor') : t('nextAction')} ·{' '}
          {nextActions[0].text}
        </div>
      )}
    </header>
  )
  return (
    <>
      <div className="view-tabs">
        <Button ref={recordTab} aria-pressed={!showEvidence} onClick={() => setShowEvidence(false)}>
          <span aria-hidden="true" className="icon i-lucide-book-open" />
          {t('recordTab')}
        </Button>
        <Button aria-pressed={showEvidence} onClick={() => setShowEvidence(true)}>
          <span aria-hidden="true" className="icon i-lucide-file-text" />
          {t('evidenceTab')}
        </Button>
      </div>
      {showEvidence && (
        <div
          className="source-view"
          onKeyDown={(e) => {
            if (e.key === 'Escape' && !e.defaultPrevented) {
              setShowEvidence(false)
              recordTab.current?.focus()
            }
          }}
        >
          {header}
          {lost && <p role="status">{t('lostCitation')}</p>}
          <ComparisonRead.Provider value={observe}>
            <Evidence viewId={viewId} detail={detail} selected={selected} choose={choose} />
          </ComparisonRead.Provider>
        </div>
      )}
      <article hidden={showEvidence} tabIndex={0}>
        {header}
        <FieldWarnings detail={detail} onDuplicate={onDuplicate}>
          <div className="record-sections">
            <WarningSection section="summary" />
            {assessment?.text && <p>{assessment.text}</p>}
            {nextActions.map((action) => (
              <div key={action.line} className="next-action">
                <b>{action.when === 'after-merge' ? t('waitingFor') : t('nextAction')}</b>
                <p>{action.text}</p>
              </div>
            ))}
            <div className="shortcuts">
              <Button onClick={() => jump(verification.current)}>
                <span aria-hidden="true" className="icon i-lucide-list-checks" />
                {t('verification')}
              </Button>
              <Button onClick={() => source(assessment?.line)}>
                <span className="icon i-lucide-file-text" aria-hidden="true" />
                {t('originalRecord')}
              </Button>
              <WarningMenu />
            </div>
            <WarningSection section="decisions" />
            <WarningSection section="delivery" />
            {implementation.length > 0 && (
              <div className="implementation">
                <h2>{t('implementation')}</h2>
                {implementation.map((item) => (
                  <p key={item.line}>
                    {item.role && (
                      <small>
                        {item.role} · {item.ownership}
                      </small>
                    )}
                    {item.text}
                  </p>
                ))}
              </div>
            )}
            <h2 ref={verification} tabIndex={-1}>
              {t('verification')}
            </h2>
            <WarningSection section="verification" />
            <Verification
              onHeading={(fragment) => {
                const heading = findHeading(detail.text, fragment)
                if (!heading) return
                const target = original.current?.querySelector<HTMLElement>(
                  `[data-heading="${heading.start}"]`,
                )
                if (target) {
                  target.tabIndex = -1
                  jump(target)
                }
              }}
              links={links}
              reading={reading}
              onSource={source}
            />
          </div>
        </FieldWarnings>
        <div ref={original} tabIndex={-1}>
          <Body text={detail.text} citations={detail.citations} choose={choose} />
        </div>
      </article>
    </>
  )
}
