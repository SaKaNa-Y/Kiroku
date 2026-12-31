import { OpenGitHubWork } from './GitHubWorkspace'
import { WebLink } from './WebLink'
import { WarningSection, WarningBadge } from './FieldWarnings'
import Body from './Body'
import type { ReactNode } from 'react'
import type { EvidenceCitation, RecordDetail, Reading } from '../../shared/bridge'
import { useState, useMemo } from 'react'
import { Button } from '@base-ui/react/button'
import { useTranslation } from 'react-i18next'
import { actionGroups, actionPreview, purposeOf, timeline } from '../../shared/records/outline'

function Actions({
  label,
  actions,
  target,
  links,
}: {
  label: string
  actions: Reading['nextActions']
  target?: number
  links: (line: number) => ReactNode
}) {
  const { t } = useTranslation()
  const [expanded, setExpanded] = useState(false)
  if (!actions.length) return null
  const shown = expanded ? actions : actionPreview(actions, target)
  return (
    <section className="next-action">
      <b>{label}</b>
      {shown.map((action) => (
        <p key={action.line}>
          {action.text} {links(action.line)}
        </p>
      ))}
      {!expanded && shown.length < actions.length && (
        <Button onClick={() => setExpanded(true)}>
          {t('moreSteps', { count: actions.length - shown.length })}
        </Button>
      )}
    </section>
  )
}

interface Props {
  choose: (item: EvidenceCitation) => void
  children: ReactNode
  detail: RecordDetail
  archived: boolean
  links: (ids?: string[]) => ReactNode
  source: (line?: number) => void
  onHeading: (fragment: string) => void
  goToChecks: () => void
  target?: number
}

export function RecordSections({
  children,
  choose,
  detail,
  archived,
  links,
  source,
  goToChecks,
  onHeading,
  target,
}: Props) {
  const { t } = useTranslation()
  const { outline, reading, citations, text } = detail
  const { assessment, implementation, nextActions, cases } = reading
  const { decisions, archiveReason, recommendation, scope, headings, connections, options } =
    outline
  const webByStart = new Map(detail.webLinks?.map((item) => [item.start, item]))
  function connection(link: (typeof connections)[number]) {
    const web = webByStart.get(link.at.start)
    return web && web.end === link.at.end ? (
      <WebLink key={web.request.linkId} link={web}>
        {link.url}
      </WebLink>
    ) : (
      link.url
    )
  }
  const pending = decisions.filter(
    (item) => item.choice === 'pending' && item.effective && !archived,
  )
  const { now, waiting } = actionGroups(nextActions, archived)
  const groups: Partial<Record<ReturnType<typeof purposeOf>, EvidenceCitation[]>> = {}
  for (const item of citations) {
    const purpose = purposeOf(outline, item)
    const group = groups[purpose] ?? []
    group.push(item)
    groups[purpose] = group
  }
  const lineIds = new Map<number, string[]>()
  for (const item of citations) {
    const owner = outline.owners[item.start]
    if (owner === undefined) continue
    const ids = lineIds.get(owner) ?? []
    ids.push(item.citationId)
    lineIds.set(owner, ids)
  }
  const byLine = (line: number) => links(lineIds.get(line))
  const { dated, history, descriptionRange, optionsRange } = useMemo(() => {
    const dated = timeline(headings)
    const history = dated.map(({ start, until }) => ({ start, end: until }))
    return {
      dated,
      history,
      descriptionRange: [{ start: headings[0]?.end ?? 0, end: headings[1]?.start }],
      optionsRange: options ? [options] : [],
    }
  }, [headings, options])
  const introduction =
    headings[0] && headings[0].title !== 'Current summary'
      ? text.slice(headings[0].end, headings[1]?.start).trim()
      : ''
  const separateAssessment = assessment?.text && assessment.text.trim() !== introduction
  const related = groups.relatedWork ?? []
  function section(key: string, title: string, summary: string, body: ReactNode) {
    return (
      <details className={'record-chapter ' + key}>
        <summary>
          <b>{title}</b> {key === 'implementation' && <WarningBadge section="delivery" />}
          {key === 'decisions' && <WarningBadge section="decisions" />}
          <span
            className={
              key === 'background' && separateAssessment ? 'assessment-summary' : undefined
            }
          >
            {summary}
          </span>
        </summary>
        {body}
        <Button onClick={() => source()}>{t('originalRecord')}</Button>
      </details>
    )
  }
  function referenced(items: EvidenceCitation[]) {
    return items.map((item) => (
      <p key={item.citationId}>
        {links([item.citationId])} {lines[item.line - 1]?.replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')}
      </p>
    ))
  }
  const lines = text.split(/\r?\n/)
  return (
    <>
      {archiveReason && <p>{archiveReason}</p>}
      {pending.map((item) => (
        <p key={item.line}>{item.text}</p>
      ))}
      <Actions label={t('nowSteps')} actions={now} links={byLine} target={target} />
      <Actions label={t('waitingSteps')} actions={waiting} links={byLine} target={target} />
      <div className="shortcuts">
        <Button
          onClick={(event) =>
            event.currentTarget
              .closest('.record-sections')
              ?.querySelectorAll<HTMLDetailsElement>('details.record-chapter')
              .forEach((el) => {
                el.open = true
              })
          }
        >
          {t('expandSections')}
        </Button>
      </div>
      {(assessment?.text || introduction || groups.background) &&
        section(
          'background',
          t('background'),
          assessment?.text || introduction,
          <>
            {introduction && (
              <Body
                webLinks={detail.webLinks}
                text={text}
                ranges={descriptionRange}
                citations={citations}
                choose={choose}
              />
            )}
            {assessment && (
              <Button onClick={() => source(assessment.line)}>{t('assessmentSource')}</Button>
            )}
            {links(
              groups.background
                ?.filter((c) => !introduction || c.start >= (headings[1]?.start ?? text.length))
                .map((c) => c.citationId),
            )}
          </>,
        )}
      {section(
        'decisions',
        t('decisions'),
        decisions.findLast((d) => d.effective)?.text || decisions.at(-1)?.text || t('noDecision'),
        <>
          <WarningSection section="decisions" />
          {!decisions.length && <p>{t('noDecision')}</p>}
          {recommendation && (
            <p>
              {t('recommendationLabel')} · {recommendation} {scope}
            </p>
          )}
          {options && (
            <Body
              webLinks={detail.webLinks}
              text={text}
              ranges={optionsRange}
              citations={citations}
              choose={choose}
            />
          )}
          {decisions.map((item) => (
            <div key={item.line}>
              <small>
                {item.day} · {item.choice} {item.effective && t('effectiveDecision')}
              </small>
              <p>
                {item.text} {byLine(item.line)}
              </p>
              {item.id && item.id === outline.workFor && (
                <Button
                  onClick={(event) => {
                    const entry = event.currentTarget
                      .closest('.record-sections')
                      ?.querySelector<HTMLDetailsElement>('.implementation')
                    if (entry) {
                      entry.open = true
                      entry.scrollIntoView({ block: 'center' })
                    }
                  }}
                >
                  {t('implementation')}
                </Button>
              )}
              {item.id && cases.some((row) => row.decisionId === item.id) && (
                <Button onClick={goToChecks}>{t('viewChecks')}</Button>
              )}
            </div>
          ))}
        </>,
      )}
      {implementation.length ? (
        section(
          'implementation',
          t('implementation'),
          implementation.map((entry) => entry.text).join(' · '),
          <>
            <WarningSection section="delivery" />
            {implementation.map((item) => (
              <div key={item.line}>
                {item.role && (
                  <small>
                    {item.role} · {item.ownership}
                  </small>
                )}
                <p>
                  {item.text} {byLine(item.line)}
                </p>
                {outline.localTargets
                  .filter((entry) => entry.line === item.line)
                  .map((entry) => (
                    <Button key={entry.fragment} onClick={() => onHeading(entry.fragment)}>
                      {entry.label}
                    </Button>
                  ))}
                {connections
                  .filter((link) => outline.owners[link.at.start] === item.line)
                  .map((link) => (
                    <p key={link.at.start}>
                      {connection(link)} {link.target && <OpenGitHubWork target={link.target} />}
                    </p>
                  ))}
                <Button onClick={() => source(item.line)}>{t('implementationSource')}</Button>
              </div>
            ))}
            {waiting.map((item) => (
              <p key={item.line}>
                {t('waitingSteps')} · {item.text}
              </p>
            ))}
          </>,
        )
      ) : (
        <WarningSection section="delivery" />
      )}
      {children}
      {(related.length > 0 || connections.length > 0) &&
        section(
          'relatedWork',
          t('relatedWork'),
          [...related.map((item) => item.label), ...connections.map((item) => item.label)].join(
            ' · ',
          ),
          <>
            {referenced(related)}
            {connections.map((link) => (
              <p key={link.at.start}>
                {lines[link.at.line - 1]} · {connection(link)}
              </p>
            ))}
          </>,
        )}
      {dated.length > 0 &&
        section(
          'history',
          t('history'),
          dated.map((entry) => entry.title).join(' · '),
          <>
            <Body
              webLinks={detail.webLinks}
              text={text}
              ranges={history}
              citations={citations}
              choose={choose}
            />
          </>,
        )}
    </>
  )
}
