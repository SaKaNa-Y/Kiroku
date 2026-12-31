import { InboxNavigation } from './inbox/button'
import { ArchiveReview } from './inbox/records/ArchiveReview'
import { useVisitState, useVisitPosition } from './VisitState'
import type { BlockLocation } from './search'
import { usePassage } from './usePassage'
import { useContext } from 'react'
import { ReadingContext } from './ReaderLayout'
import { FocusOutline, useFocusChapters } from './FocusOutline'
import { progressFor } from '../../shared/records/progress'
import { ComparisonRead, useComparisons } from './Comparison'
import { FieldWarnings, WarningSection, WarningMenu, WarningBadge } from './FieldWarnings'
import { RecordSections } from './RecordSections'
import { findHeading } from '../../shared/records/heading'
import './record-sections.css'
import type { ReactNode } from 'react'
import type {
  DuplicateRecord,
  EvidenceCitation,
  RecordDetail,
  RecordSummary,
} from '../../shared/bridge'
import { restoreItem, sameCitation } from './restore'
import Evidence from './Evidence'
import { useCallback, useLayoutEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Button } from '@base-ui/react/button'
import Body from './Body'
import Verification from './Verification'
import './verification.css'

interface Props {
  initialCitation?: number
  initialPassage?: BlockLocation
  onDuplicate: (item: DuplicateRecord) => void
  viewId: string
  detail: RecordDetail
  record: RecordSummary
  status: ReactNode
  follow: (id: string, fragment?: string) => void
  fragment?: string
}

export default function RecordView({
  initialCitation,
  initialPassage,
  viewId,
  detail,
  record,
  status,
  follow,
  fragment,
  onDuplicate,
}: Props) {
  const { t, i18n } = useTranslation()
  const { observe, reading } = useComparisons(detail)
  const [missing, setMissing] = useState<string>()
  const progress = reading.currentBuild
    ? progressFor(reading.cases, reading.currentBuild)
    : undefined
  const [whole, setWhole] = useVisitState('whole', false)
  const [target, setTarget] = useState<EvidenceCitation>()
  const [pendingReveal, setPendingReveal] = useState<EvidenceCitation>()
  const article = useRef<HTMLElement>(null)
  const [selected, setSelected] = useVisitState<EvidenceCitation | undefined>('citation', undefined)
  const [navigation, setNavigation] = useVisitState('navigation', 0)
  const { focus, toggleFocus, showEvidence, setShowEvidence, sidebarOpen } =
    useContext(ReadingContext)!
  useVisitPosition(article, 'article', !showEvidence)
  useFocusChapters(article, focus && !showEvidence, detail.recordRef)
  usePassage(article)
  const [previous, setPrevious] = useVisitState('citations', detail.citations)
  const [lost, setLost] = useState(false)
  if (previous !== detail.citations) {
    setPrevious(detail.citations)
    if (selected) {
      const match =
        detail.citations.find((item) => item.citationId === selected.citationId) ??
        restoreItem(previous, detail.citations, selected, sameCitation)
      setSelected(match)
      setLost(!match)
    }
  }
  const recordTab = useRef<HTMLButtonElement>(null)
  const choose = useCallback(
    (item: EvidenceCitation, file = false) => {
      const comparison = detail.reading.cases.some((row) =>
        row.reuses.some((r) => r.citationIds.includes(item.citationId)),
      )
      if (item.recordRef && !file && !comparison) {
        setShowEvidence(false)
        follow(item.recordRef, item.fragment)
        return
      }
      setPendingReveal(undefined)
      // A new click targets the cited passage even when the same file is already open.
      setNavigation((n) => n + 1)
      setWhole(file)
      setLost(false)
      setSelected(item)
      setShowEvidence(true)
    },
    [follow, detail, setShowEvidence, setSelected, setWhole, setNavigation],
  )
  const opened = useRef(false)
  useLayoutEffect(() => {
    if (initialCitation === undefined || opened.current) return
    opened.current = true
    const item = detail.citations.find((c) => c.start === initialCitation)
    const button =
      item &&
      original.current?.querySelector<HTMLButtonElement>(
        `[data-citation="${CSS.escape(item.citationId)}"]`,
      )
    if (button) button.click()
    else {
      const line = detail.text.slice(0, initialCitation).split('\n').length
      original.current
        ?.querySelector<HTMLElement>(`[data-line="${line}"]`)
        ?.scrollIntoView({ block: 'center' })
    }
  }, [initialCitation, detail])
  function links(ids?: string[]) {
    return ids?.map((id) => {
      const item = detail.citations.find((c) => c.citationId === id)
      return (
        item && (
          <Button
            data-citation={id}
            className="open-citation"
            key={id}
            onClick={() => choose(item)}
          >
            <span className="icon i-lucide-file-text" aria-hidden="true" />
            {item.label || item.name}
          </Button>
        )
      )
    })
  }
  const verification = useRef<HTMLDetailsElement>(null)
  function checks() {
    if (verification.current) verification.current.open = true
    jump(verification.current)
  }
  const original = useRef<HTMLDivElement>(null)
  const marked = useRef<HTMLElement | null>(null)
  const { assessment, nextActions } = detail.reading
  const { priority, risk } = detail.outline
  const archived = record.lifecycle === 'archived'
  const inbox = useContext(InboxNavigation)?.local
  const corrections = inbox?.viewId === viewId ? inbox.corrections : undefined
  const now = nextActions.find((item) => item.when === 'now')
  const waiting = nextActions.find((item) => item.when === 'after-merge')
  const summary = archived
    ? [detail.outline.archiveReason]
    : [
        ...detail.outline.decisions
          .filter((item) => item.effective && item.choice === 'pending')
          .map((item) => item.text),
        now && t('nextAction') + ' · ' + now.text,
        waiting && t('waitingFor') + ' · ' + waiting.text,
      ]

  const activeHeading = useRef<string | undefined>(undefined)
  function clearHeading() {
    activeHeading.current = undefined
    setMissing(undefined)
  }
  function reveal(item: EvidenceCitation) {
    clearHeading()
    setPendingReveal(item)
    setTarget(item)
    setShowEvidence(false)
  }
  useLayoutEffect(() => {
    const item = pendingReveal
    if (!item || showEvidence) return
    const selector = `[data-citation="${item.citationId}"]`
    const link =
      article.current?.querySelector<HTMLElement>('.checks .verification ' + selector) ??
      article.current?.querySelector<HTMLElement>(selector)
    if (!link) return
    const section = link.closest('details')
    for (let parent = section; parent; parent = parent.parentElement?.closest('details') ?? null)
      parent.open = true
    marked.current?.removeAttribute('data-marked')
    marked.current = link
    link.dataset.marked = 'true'
    link.focus({ preventScroll: true })
    link.scrollIntoView({ block: 'center' })
  }, [showEvidence, pendingReveal])
  const headingTarget = useCallback(
    (fragment: string, navigate = true) => {
      activeHeading.current = fragment
      const heading = findHeading(detail.text, fragment)
      const element =
        heading && original.current?.querySelector<HTMLElement>(`[data-heading="${heading.start}"]`)
      setMissing(element ? undefined : fragment)
      marked.current?.removeAttribute('data-marked')
      if (!element) return
      marked.current = element
      element.dataset.marked = 'true'
      element.tabIndex = -1
      if (!navigate) return
      element.focus({ preventScroll: true })
      element.scrollIntoView({ block: 'center' })
    },
    [detail.text],
  )
  const visited = useRef<string | undefined>(undefined)
  useLayoutEffect(() => {
    if (fragment && fragment !== visited.current) headingTarget(fragment)
    else if (activeHeading.current) headingTarget(activeHeading.current, false)
    visited.current = fragment
  }, [fragment, headingTarget, detail, choose])

  function jump(target: HTMLElement | null) {
    target?.focus({ preventScroll: true })
    target?.scrollIntoView({ block: 'start' })
  }
  function source(line?: number) {
    clearHeading()
    const target = original.current?.querySelector<HTMLElement>(`[data-line="${line}"]`)
    marked.current?.removeAttribute('data-marked')
    if (target) {
      target.dataset.marked = 'true'
      target.tabIndex = -1
    }
    marked.current = target ?? null
    jump(target ?? original.current)
  }

  const workLine = initialPassage && !('query' in initialPassage) ? initialPassage.line : undefined
  useLayoutEffect(() => {
    if (!initialPassage || !article.current || fragment) return
    const { line, cellOffset } = initialPassage
    const destination =
      (workLine !== undefined
        ? verification.current?.querySelector<HTMLElement>(`[data-case-line="${workLine}"]`)
        : undefined) ??
      original.current?.querySelector<HTMLElement>(
        cellOffset === undefined
          ? `[data-search-line="${line}"],[data-line="${line}"]`
          : `[data-search-cell="${cellOffset}"]`,
      )
    if (!destination) return
    for (
      let parent = destination.closest('details');
      parent;
      parent = parent.parentElement?.closest('details') ?? null
    )
      parent.open = true
    destination.dataset.passage = 'true'
    destination.scrollIntoView({ block: 'center' })
    return () => {
      delete destination.dataset.passage
    }
  }, [initialPassage, workLine, fragment, detail.recordRef])

  const current = reading.builds.find((build) => build.id === reading.currentBuild)
  const header = (
    <header className="record-status">
      <h1>{record.title || t('untitled')}</h1>
      <div className="signals">
        {status}
        {priority && (
          <span>
            {t('priorityLabel')} · {priority}
          </span>
        )}
        {risk && (
          <span>
            {t('riskLabel')} · {risk}
          </span>
        )}
        {record.conflict && <span className="hold">{t('conflict')}</span>}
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
      {detail.saved?.map((item) => (
        <div className="saved-status" key={item.repo + '/' + item.kind + item.number}>
          {t('savedStatus.description', {
            repo: item.repo,
            kind: t(`savedStatus.${item.kind}`),
            number: item.number,
            state: t(`savedStatus.${item.isDraft ? 'draft' : item.state}`),
            date: new Intl.DateTimeFormat(i18n.language, {
              dateStyle: 'medium',
              timeStyle: 'short',
            }).format(new Date(item.observedAt)),
          })}
        </div>
      ))}
      {archived &&
        corrections
          ?.filter((c) => c.uuid === record.uuid)
          .map((change) => <ArchiveReview key={change.id} change={change} source={source} />)}
      {summary.map(
        (text, index) =>
          text && (
            <div className="compact-next" key={index}>
              {text}
            </div>
          ),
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
        <Button
          aria-pressed={showEvidence}
          onClick={() => {
            setPendingReveal(undefined)
            setShowEvidence(true)
          }}
        >
          <span aria-hidden="true" className="icon i-lucide-file-text" />
          {t('evidenceTab')}
        </Button>
        <Button className="focus-toggle" onClick={toggleFocus}>
          <span
            aria-hidden="true"
            className={focus ? 'icon i-lucide-minimize-2' : 'icon i-lucide-maximize-2'}
          />
          {focus ? t('exitFocus') : t('focusMode')}
        </Button>
        {focus && !showEvidence && <FocusOutline article={article} />}
      </div>
      {showEvidence && (
        <div
          className="source-view"
          onKeyDown={(e) => {
            if (
              e.key === 'Escape' &&
              !focus &&
              !sidebarOpen &&
              !e.defaultPrevented &&
              !document.querySelector('.link-popup')
            ) {
              setShowEvidence(false)
              recordTab.current?.focus()
            }
          }}
        >
          {header}
          {lost && <p role="status">{t('lostCitation')}</p>}
          <ComparisonRead.Provider value={observe}>
            <Evidence
              viewId={viewId}
              detail={detail}
              selected={selected}
              choose={choose}
              whole={whole}
              navigation={navigation}
              reveal={reveal}
            />
          </ComparisonRead.Provider>
        </div>
      )}
      <article
        data-find-record={record.recordRef}
        onClick={(event) => {
          if (
            focus &&
            event.target instanceof Element &&
            event.target.closest('.record-chapter > summary')
          )
            event.preventDefault()
        }}
        ref={article}
        hidden={showEvidence}
        tabIndex={0}
      >
        {header}
        <FieldWarnings detail={detail} onDuplicate={onDuplicate}>
          <div className="record-sections">
            {missing && (
              <p role="status" className="section-warning">
                {t('sectionMissing', { section: missing })}
              </p>
            )}
            <WarningSection section="summary" />
            <div className="shortcuts">
              <Button onClick={checks}>
                <span aria-hidden="true" className="icon i-lucide-list-checks" />
                {t('verification')}
              </Button>
              <Button onClick={() => source(assessment?.line)}>
                <span className="icon i-lucide-file-text" aria-hidden="true" />
                {t('originalRecord')}
              </Button>
              <WarningMenu />
            </div>
            <RecordSections
              choose={choose}
              detail={detail}
              archived={archived}
              links={links}
              source={source}
              goToChecks={checks}
              onHeading={headingTarget}
              target={
                target && detail.citations.includes(target)
                  ? detail.outline.owners[target.start]
                  : workLine
              }
            >
              <details className="record-chapter checks" ref={verification} tabIndex={-1}>
                <summary>
                  <b>{t('verification')}</b> <WarningBadge section="verification" />
                  <span>
                    {reading.cases.length
                      ? [
                          reading.builds.find((b) => b.id === reading.currentBuild)?.label ??
                            t('targetUnknown'),
                          progress
                            ? t('confirmedCases', {
                                passed: progress.passed + progress.reused,
                                total: reading.cases.length,
                              })
                            : t('caseTotal', { total: reading.cases.length }),
                          record.conflict && t('conflict'),
                          record.reviewHold && t('reviewHold'),
                        ]
                          .filter(Boolean)
                          .join(' · ')
                      : t('noCases')}
                  </span>
                </summary>
                <WarningSection section="verification" />
                <Verification
                  initialCaseLine={workLine}
                  revealId={pendingReveal?.citationId}
                  onHeading={headingTarget}
                  archived={archived}
                  links={links}
                  reading={reading}
                  onSource={source}
                />
                <Button onClick={() => source()}>{t('originalRecord')}</Button>
              </details>
            </RecordSections>
          </div>
        </FieldWarnings>
        <div data-original="" ref={original} tabIndex={-1}>
          <Body
            webLinks={detail.webLinks}
            text={detail.text}
            citations={detail.citations}
            choose={choose}
          />
        </div>
      </article>
    </>
  )
}
