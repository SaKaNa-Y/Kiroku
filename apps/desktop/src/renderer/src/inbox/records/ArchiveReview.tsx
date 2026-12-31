import { useContext, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { ArchiveCorrection } from '../../../../shared/sync'
import { InboxNavigation } from '../button'
import './archive-review.css'

type Case = ArchiveCorrection['cases'][number]

function Criteria({ result }: { result: Pick<Case, 'checks' | 'status'> }) {
  const { t } = useTranslation()
  return (
    <div>
      <strong>{t(`archiveReview.${result.status}`)}</strong>
      <ul>
        {result.checks.map(({ rule, result }) => (
          <li key={rule}>
            {t(`archiveReview.${rule}`)} · {t(`archiveReview.${result}`)}
          </li>
        ))}
      </ul>
    </div>
  )
}

export function ArchiveReview({
  change,
  source,
  lines,
}: {
  change: ArchiveCorrection
  source?: (line: number) => void
  lines?: string[]
}) {
  const { t } = useTranslation()
  const retry = useContext(InboxNavigation)?.local?.compare
  const [progress, set] = useState<'busy' | 'failed' | 'done'>()
  const { cases, previous, corrected, original } = change
  const address = change.url.split('/')
  return (
    <section className="archive-review">
      <strong>{change.gap ? t('archiveReview.gap') : t('recordInbox.correction')}</strong>
      <div>
        {address.slice(3, 5).join('/')} #{address.at(-1)}
      </div>
      <div>
        {t('archiveReview.previous')} <code>{previous}</code>
      </div>
      <div>
        {t('archiveReview.corrected')} <code>{corrected}</code>
      </div>
      {previous !== original && (
        <div>
          {t('archiveReview.original')} <code>{original}</code>
        </div>
      )}
      <p>{change.gap ? t('archiveReview.explainGap') : t('archiveReview.explain')}</p>
      {cases.map((row) => (
        <div className="archive-case" key={row.decisionId + '/' + row.caseId}>
          <strong>
            {row.decisionId} / {row.caseId}
          </strong>
          <div>
            {t('archiveReview.tested')} <code>{row.tested}</code>
          </div>
          <div>
            {t('archiveReview.pass')} <code>{row.from}</code>
          </div>
          {row.check && <p>{row.check}</p>}
          {row.reason && <p>{row.reason}</p>}
          {source && (
            <>
              <button onClick={() => source(row.resultLine)}>{t('archiveReview.showPass')}</button>
              <button onClick={() => source(row.line)}>{t('archiveReview.showReuse')}</button>
            </>
          )}
          {lines && (
            <pre>
              <mark>{lines[row.resultLine - 1]}</mark>
              {'\n'}
              <mark>{lines[row.line - 1]}</mark>
            </pre>
          )}
          <div>{t('archiveReview.historical')}</div>
          {row.missingRules && <p>{t('archiveReview.missing')}</p>}
          {row.retest && <p>{t('archiveReview.retest')}</p>}
          <Criteria result={row} />
          {row.current && (
            <>
              <div>{t('archiveReview.current')}</div>
              <Criteria result={row.current} />
            </>
          )}
        </div>
      ))}
      {retry &&
        cases.some(
          (row) =>
            row.status === 'unknown' ||
            [row, ...(row.current ? [row.current] : [])].some((criteria) =>
              criteria.checks.some((c) => c.result === 'unknown'),
            ),
        ) && (
          <>
            <p>{t('archiveReview.incomplete')}</p>
            <button
              disabled={progress === 'busy'}
              onClick={async () => {
                set('busy')
                set((await retry(change.id)) ? 'done' : 'failed')
              }}
            >
              {t('archiveReview.retry')}
            </button>
            {progress && <small role="status">{t(`archiveReview.${progress}`)}</small>}
          </>
        )}
    </section>
  )
}
