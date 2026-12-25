import type { ReactNode } from 'react'
import type { Attempt, Reading, VerificationCase } from '../../shared/bridge'
import { restoreItem, sameAttempt } from './restore'
import { useRef, useState } from 'react'
import { Button } from '@base-ui/react/button'
import { Tabs } from '@base-ui/react/tabs'
import { useTranslation } from 'react-i18next'

interface Props {
  links: (ids?: string[]) => ReactNode
  reading: Reading
  onSource: (line: number) => void
}

function Outcome({ status }: { status: string }) {
  const { t } = useTranslation()
  const labels = new Map([
    ['passed', t('passed')],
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

function Observation({ attempt, reading, onSource, links }: Props & { attempt: Attempt }) {
  const { t } = useTranslation()
  const build = reading.builds.find((b) => b.id === attempt.build)
  return (
    <>
      <div className="attempt-meta">
        {build?.label ?? t('buildUnknown')} · {attempt.day} · {attempt.phase}
      </div>
      <p>{attempt.text}</p>
      {links(attempt.citationIds)}
      {attempt.dispositions.map((d) => (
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

// Only count a case on a known target. Mixed observations need further review.
function confirmed(attempts: Attempt[], target: string) {
  const checks = attempts.filter((a) => a.build === target)
  return checks.length > 0 && checks.every((a) => a.status === 'passed')
}

function CaseRow({ row, target, ...props }: Props & { row: VerificationCase; target?: string }) {
  const { t } = useTranslation()
  const [expanded, setExpanded] = useState(false)
  const [selected, setSelected] = useState(() =>
    Math.max(
      0,
      row.attempts.findIndex((a) => a.build === target),
    ),
  )
  const [details, setDetails] = useState(false)
  const panel = useRef<HTMLDivElement>(null)
  const { attempts } = row
  const [previous, setPrevious] = useState(attempts)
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
  const names = new Set<string>()
  const repeated = new Set<string>()
  for (const { name } of attempts) {
    if (!name) continue
    if (names.has(name)) repeated.add(name)
    names.add(name)
  }
  const outcomes = new Set(attempts.filter((a) => a.build === target).map((a) => a.status))
  const state =
    !attempts.length || (target && !outcomes.size) ? (
      t('noCheck')
    ) : (target || attempts.length === 1) && outcomes.size === 1 ? (
      <Outcome status={[...outcomes][0]} />
    ) : (
      t('assessment.unknown')
    )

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
    <div className="verification-case">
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
        </span>
      </Button>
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
                  <Observation attempt={a} {...props} />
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
                  <Observation attempt={a} {...props} />
                  <Button className="inspect" onClick={() => inspect(i, true)}>
                    {t('viewDetails')}
                    <span aria-hidden="true" className="icon i-lucide-arrow-right" />
                  </Button>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  )
}

export default function Verification(props: Props) {
  const { t } = useTranslation()
  const { cases, builds, currentBuild } = props.reading
  const [historical, setHistorical] = useState<string>()
  const [selection, setSelection] = useState(0)
  function changeBuild(id?: string) {
    setHistorical(id)
    setSelection((n) => n + 1)
  }
  const target = builds.some((b) => b.id === historical) ? historical : currentBuild
  if (historical && (target !== historical || target === currentBuild)) setHistorical(undefined)
  const active = builds.find((b) => b.id === target)
  function progress(id: string) {
    const summary = t('confirmedCases', {
      passed: cases.filter((c) => confirmed(c.attempts, id)).length,
      total: cases.length,
    })
    const failed = cases.filter((c) =>
      c.attempts.some((a) => a.build === id && a.status === 'failed'),
    ).length
    return failed ? summary + ' · ' + t('casesWithFailures', { failed }) : summary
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
              {t('inspectBuild', { build: build.label })} · {[...days].join(', ')} ·{' '}
              {progress(build.id)}
            </Button>
          )
        })}
      <div key={selection}>
        {cases.map((row) => (
          <CaseRow
            key={JSON.stringify([row.decisionId, row.id])}
            row={row}
            target={target}
            {...props}
          />
        ))}
      </div>
    </div>
  )
}
