import type { ReactNode } from 'react'
import type { RecordDetail, RecordSummary } from '../../shared/bridge'
import { useRef } from 'react'
import { useTranslation } from 'react-i18next'
import { Button } from '@base-ui/react/button'
import Body from './Body'
import Verification from './Verification'
import './verification.css'

interface Props {
  detail: RecordDetail
  record: RecordSummary
  status: ReactNode
}

export default function RecordView({ detail, record, status }: Props) {
  const { t } = useTranslation()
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

  return (
    <>
      <header className="record-status">
        <h1>{record.title || t('untitled')}</h1>
        <div className="signals">
          {status}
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
      <div className="record-sections">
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
        </div>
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
        <Verification reading={detail.reading} onSource={source} />
      </div>
      <div ref={original} tabIndex={-1}>
        <Body text={detail.text} />
      </div>
    </>
  )
}
