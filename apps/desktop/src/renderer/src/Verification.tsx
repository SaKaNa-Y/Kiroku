import { useVisitState } from './VisitState'
import type { ReactNode } from 'react'
import type { Attempt, Reading, VerificationCase } from '../../shared/bridge'
import { statusFor, progressFor } from '../../shared/records/progress'
import { restoreItem, sameAttempt } from './restore'
import { useRef, useState } from 'react'
import { Button } from '@base-ui/react/button'
import { Tabs } from '@base-ui/react/tabs'
import { useTranslation } from 'react-i18next'

interface Props {
  initialCaseLine?: number
  revealId?: string
  archived?: boolean
  links: (ids?: string[]) => ReactNode
  onHeading: (fragment: string) => void
  reading: Reading
  onSource: (line: number) => void
}

function Outcome({ status }: { status: string }) {
  const { t } = useTranslation()
  const labels = new Map([
    ['passed', t('passed')],
    ['conflict', t('conflict')],
    ['reused', t('reused')],
    ['failed', t('checkFailed')],
    ['blocked', t('blocked')],
    ['skipped', t('skipped')],
    ['untested', t('untested')],
  ])
  const icon =
    status === 'passed'
      ? 'i-lucide-circle-check'
      : status === 'failed'
        ? 'i-lucide-circle-x'
        : 'i-lucide-circle'
  return (
    <span className={'outcome ' + status}>
      <span aria-hidden="true" className={'icon ' + icon} />
      {labels.get(status) ?? t('assessment.unknown')}
    </span>
  )
}

function Observation({
  attempt,
  reading,
  onSource,
  links,
  details,
  deferHold,
}: Props & { attempt: Attempt; details?: boolean; deferHold?: boolean }) {
  const { t } = useTranslation()
  const build = reading.builds.find((b) => b.id === attempt.build)
  return (
    <>
      <div className="attempt-meta">
        {build?.label ?? t('buildUnknown')} · {attempt.day}
        {details && ' · ' + [attempt.phase, attempt.conditions].filter(Boolean).join(' · ')}
      </div>
      <p>{attempt.text}</p>
      {links(attempt.citationIds)}
      {attempt.dispositions
        .filter((d) => !deferHold || d.stage !== 'review' || d.action !== 'hold')
        .map((d) => (
          <div key={d.line} className="disposition">
            <b>
              {d.stage === 'review' && d.action === 'hold'
                ? t('reviewHold')
                : d.stage + ' · ' + d.action}
            </b>
            <div>{[d.by, d.on].filter(Boolean).join(' · ')}</div>
            <p>{[d.reason, d.text].filter(Boolean).join(' · ')}</p>
            {links(d.citationIds)}
          </div>
        ))}
      <Button className="original-check" onClick={() => onSource(attempt.line)}>
        <span className="icon i-lucide-file-text" aria-hidden="true" />
        {t('originalCheck')}
      </Button>
    </>
  )
}

function CaseRow({
  row,
  target,
  generation,
  ...props
}: Props & { row: VerificationCase; target?: string; generation: number }) {
  const { t } = useTranslation()
  const prefix = JSON.stringify([row.decisionId, row.id, target, generation])
  const [expanded, setExpanded] = useVisitState(
    prefix + 'expanded',
    props.initialCaseLine === row.line,
  )
  const [selected, setSelected] = useVisitState(prefix + 'selected', () =>
    Math.max(
      0,
      row.attempts.findIndex((a) => a.build === target),
    ),
  )
  const [details, setDetails] = useVisitState(prefix + 'details', false)
  const panel = useRef<HTMLDivElement>(null)
  const { attempts } = row
  const [previous, setPrevious] = useVisitState(prefix + 'attempts', attempts)
  if (previous !== attempts) {
    setPrevious(attempts)
    if (selected >= 0 && previous[selected]) {
      const match = restoreItem(previous, attempts, previous[selected], sameAttempt)
      if (match) setSelected(attempts.indexOf(match))
      else {
        setSelected(-1)
        setDetails(false)
      }
    }
  }
  // Mount the requested observation before RecordView locates its citation.
  const [lastReveal, setLastReveal] = useState<string>()
  if (lastReveal !== props.revealId) {
    setLastReveal(props.revealId)
    if (props.revealId) {
      const id = props.revealId
      const index = attempts.findIndex(
        (attempt) =>
          attempt.citationIds?.includes(id) ||
          attempt.dispositions.some((d) => d.citationIds?.includes(id)),
      )
      if (index >= 0) {
        setSelected(index)
        setDetails(false)
        setExpanded(true)
      } else if (row.reuses.some((r) => r.target === target && r.citationIds.includes(id))) {
        setExpanded(true)
      }
    }
  }
  const names = new Set<string>()
  const repeated = new Set<string>()
  for (const { name } of attempts) {
    if (!name) continue
    if (names.has(name)) repeated.add(name)
    names.add(name)
  }
  const status = statusFor(row, target)
  const state = status === 'noCheck' ? t('noCheck') : <Outcome status={status} />
  const reuse =
    row.reuses.find((item) => item.target === target && !item.pending) ??
    row.reuses.find((item) => item.target === target)
  const gap = row.reuseGaps?.find((item) => item.target === target)
  const original = attempts.find((a) => a.line === reuse?.sourceLine)
  const source = props.reading.builds.find((b) => b.id === original?.build)
  const conflict = status === 'conflict'
  const phases = new Set(attempts.filter((a) => a.build === target).map((a) => a.phase))
  const previousPass =
    target && status === 'noCheck' && !props.archived && !props.reading.nextActions.length
      ? attempts.find(
          (a) =>
            a.build &&
            a.build !== target &&
            a.status === 'passed' &&
            statusFor(row, a.build) === 'passed',
        )
      : undefined

  function inspect(index: number, show: boolean) {
    setSelected(index)
    setDetails(show)
    requestAnimationFrame(() => {
      panel.current
        ?.querySelector<HTMLElement>(
          show ? '[aria-selected=true], .close-details' : '[aria-pressed=true]',
        )
        ?.focus({ preventScroll: true })
      panel.current?.parentElement?.scrollIntoView({ block: 'start' })
    })
  }
  return (
    <div className="verification-case" data-case-line={row.line}>
      <Button
        className="case-row"
        disabled={!attempts.length}
        aria-expanded={expanded}
        onClick={(event) => {
          const section = event.currentTarget.parentElement
          if (!expanded) requestAnimationFrame(() => section?.scrollIntoView({ block: 'start' }))
          setExpanded(!expanded)
        }}
      >
        <span
          aria-hidden="true"
          className={
            'icon ' +
            (!attempts.length
              ? 'i-lucide-minus'
              : expanded
                ? 'i-lucide-chevron-down'
                : 'i-lucide-chevron-right')
          }
        />
        <span className="case-info">
          <span className="case-title">
            <b>{row.id}</b>
            <span>
              {attempts.length === 1
                ? t('oneAttempt')
                : t('attemptCount', { count: attempts.length })}
            </span>
          </span>
          <span className="signals">
            {state}
            {status === 'reused' && source && original && (
              <span>
                {source.label} · {original.day}
              </span>
            )}
            {(target
              ? attempts.some((a) => a.reviewHold && a.build === target)
              : row.reviewHold) && (
              <span className="hold">
                <span aria-hidden="true" className="icon i-lucide-circle-pause" />
                {t('reviewHold')}
              </span>
            )}
          </span>
          {row.text}
          {status === 'unknown' && target && phases.size > 1
            ? [...phases].map((phase) => (
                <small key={phase}>
                  {phase} ·{' '}
                  <Outcome
                    status={statusFor(
                      { ...row, attempts: attempts.filter((a) => a.phase === phase) },
                      target,
                    )}
                  />
                </small>
              ))
            : status === 'unknown' && <small>{t('comparisonUnknown')}</small>}
          {status === 'noCheck' && (reuse?.pending || gap) && (
            <small>
              {reuse?.pending ? t('pendingComparison') : gap && t(`reuseGap.${gap.reason}`)}
            </small>
          )}
        </span>
      </Button>
      {status === 'passed' && target && !props.archived && !props.reading.nextActions.length && (
        <details className="different-build">
          <summary>{t('otherBuild')}</summary>
          <aside className="record-suggestion">
            <b>{t('suggestedBy')}</b>
            <p>{t('repeatScope')}</p>
            {attempts
              .filter((a) => a.build === target && a.status === 'passed')
              .map((a) => (
                <Button
                  key={a.line}
                  onClick={() =>
                    a.checkTarget?.startsWith('#')
                      ? props.onHeading(a.checkTarget.slice(1))
                      : props.onSource(a.line)
                  }
                >
                  {a.name || t('originalCheck')}
                </Button>
              ))}
          </aside>
        </details>
      )}
      {previousPass && (
        <aside className="record-suggestion">
          <b>{t('suggestedBy')}</b>
          <p>
            {t('compareBuilds', {
              build: props.reading.builds.find((b) => b.id === previousPass.build)?.label,
              target: props.reading.builds.find((b) => b.id === target)?.label,
            })}
          </p>
          <Button onClick={() => props.onSource(previousPass.line)}>{t('originalCheck')}</Button>
        </aside>
      )}
      {expanded && (
        <div
          ref={panel}
          onKeyDown={(event) => {
            if (details && event.key === 'Escape') {
              event.preventDefault()
              inspect(selected, false)
            }
          }}
        >
          {selected === -1 && (
            <p className="attempt-lost" role="status">
              {t('lostAttempt')}
            </p>
          )}
          {reuse && original && source && (
            <div className="reuse-note">
              <Button
                className="build-link"
                onClick={() => inspect(attempts.indexOf(original), true)}
              >
                {t('reuseSource', { build: source.label, day: original.day })}
              </Button>
              <p>{reuse.text}</p>
              {props.links(reuse.citationIds)}
              {reuse.sections.map(({ fragment, label }, index) => (
                <Button
                  className="build-link"
                  key={index}
                  onClick={() => props.onHeading(fragment)}
                >
                  {label || fragment}
                </Button>
              ))}
              {props.links(original.citationIds)}
              {original.checkTarget?.startsWith('#') && (
                <Button
                  className="build-link"
                  onClick={() => props.onHeading(original.checkTarget!.slice(1))}
                >
                  {original.name || t('originalCheck')}
                </Button>
              )}
            </div>
          )}
          {details ? (
            <Tabs.Root value={selected} onValueChange={(value) => setSelected(Number(value))}>
              <div className="attempt-heading">
                <Tabs.List activateOnFocus aria-label={row.text || row.id}>
                  {attempts.map((a, i) => (
                    <Tabs.Tab key={a.line} value={i}>
                      <span className="attempt-name" title={a.name}>
                        {a.name && !repeated.has(a.name)
                          ? a.name
                          : t('attemptNumber', { number: i + 1 })}
                      </span>
                      <Outcome status={a.status} />
                    </Tabs.Tab>
                  ))}
                </Tabs.List>
                <Button
                  className="close-details"
                  aria-label={t('closeDetails')}
                  onClick={() => inspect(selected, false)}
                >
                  <span aria-hidden="true" className="icon i-lucide-x" />
                </Button>
              </div>
              {attempts.map(
                (a, i) =>
                  a.reviewHold &&
                  (!target || a.build === target) &&
                  selected !== i && (
                    <div key={a.line} className="held-elsewhere">
                      <span className="hold">
                        {t('reviewHold')} · {t('attemptNumber', { number: i + 1 })}
                      </span>
                      {a.dispositions
                        .filter((d) => d.stage === 'review')
                        .map((d) => (
                          <div key={d.line}>
                            {[d.reason, d.text].filter(Boolean).join(' · ')}
                            {props.links(d.citationIds)}
                          </div>
                        ))}
                    </div>
                  ),
              )}
              {attempts.map((a, i) => (
                <Tabs.Panel key={a.line} value={i}>
                  <Observation details attempt={a} {...props} />
                </Tabs.Panel>
              ))}
            </Tabs.Root>
          ) : (
            <div className="attempts">
              {attempts.map((a, i) => (
                <div className="attempt" key={a.line}>
                  <Button aria-pressed={selected === i} onClick={() => setSelected(i)}>
                    {t('attemptNumber', { number: i + 1 })}
                    <Outcome status={a.status} />
                  </Button>
                  <Observation deferHold={conflict} attempt={a} {...props} />
                  <Button className="inspect" onClick={() => inspect(i, true)}>
                    {t('viewDetails')}
                    <span aria-hidden="true" className="icon i-lucide-arrow-right" />
                  </Button>
                </div>
              ))}
            </div>
          )}
          {conflict &&
            !details &&
            attempts.map(
              (a, i) =>
                a.reviewHold &&
                a.dispositions
                  .filter((d) => d.stage === 'review' && d.action === 'hold')
                  .map((d) => (
                    <div className="disposition" key={d.line}>
                      <b>
                        {t('reviewHold')} · {t('attemptNumber', { number: i + 1 })}
                      </b>
                      <p>{[d.reason, d.text, d.by, d.on].filter(Boolean).join(' · ')}</p>
                      {props.links(d.citationIds)}
                    </div>
                  )),
            )}
        </div>
      )}
    </div>
  )
}

export default function Verification(props: Props) {
  const { t } = useTranslation()
  const { cases, builds, currentBuild } = props.reading
  const [historical, setHistorical] = useVisitState<string | undefined>('build', undefined)
  const [selection, setSelection] = useVisitState('generation', 0)
  function changeBuild(id?: string) {
    setHistorical(id)
    setSelection((n) => n + 1)
  }
  const target = builds.some((b) => b.id === historical) ? historical : currentBuild
  if (historical && (target !== historical || target === currentBuild)) setHistorical(undefined)
  const active = builds.find((b) => b.id === target)
  function progress(id: string) {
    const { passed, reused, failed, conflict } = progressFor(cases, id)
    const summary = t('confirmedCases', {
      passed: passed + reused,
      total: cases.length,
    })
    const parts = [summary]
    if (cases.some((c) => c.reuses.some((reuse) => reuse.target === id)))
      parts.push(
        t('passSources', {
          passed,
          reused,
          run: cases.filter((c) =>
            c.attempts.some(
              (a) => a.build === id && (a.status === 'passed' || a.status === 'failed'),
            ),
          ).length,
        }),
      )
    if (conflict) parts.push(t('conflictCount', { total: conflict }))
    if (failed) parts.push(t('casesWithFailures', { failed }))
    return parts.join(' · ')
  }
  if (!cases.length) return <p>{t('noCases')}</p>
  return (
    <div className="verification">
      {!currentBuild && <b>{t('targetUnknown')}</b>}
      {active && (
        <div className="build-summary">
          <b>
            {target === currentBuild ? t('currentBuild') : t('historicalBuild')} · {active.label}
          </b>
          {progress(active.id)}
        </div>
      )}
      {target !== currentBuild && (
        <Button className="build-link" onClick={() => changeBuild()}>
          {t('returnTarget')}
        </Button>
      )}
      {builds
        .filter((b) => b.id !== target && b.id !== currentBuild)
        .map((build) => {
          const days = new Set(
            cases.flatMap((c) => c.attempts.filter((a) => a.build === build.id).map((a) => a.day)),
          )
          return (
            <Button className="build-link" key={build.id} onClick={() => changeBuild(build.id)}>
              {[t('inspectBuild', { build: build.label }), [...days].join(', '), progress(build.id)]
                .filter(Boolean)
                .join(' · ')}
            </Button>
          )
        })}
      <div key={selection}>
        {cases.map((row) => (
          <CaseRow
            key={JSON.stringify([row.decisionId, row.id])}
            row={row}
            target={target}
            generation={selection}
            {...props}
          />
        ))}
      </div>
    </div>
  )
}
