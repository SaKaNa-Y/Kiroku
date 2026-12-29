import { useTranslation } from 'react-i18next'
import type { Receipt, Status } from './useReview'

function Message({ status }: { status: Status }) {
  const { t } = useTranslation()
  return (
    {
      stale: t('prReview.stale'),
      denied: t('prReview.denied'),
      unavailable: t('prReview.unavailable'),
      storage: t('prReview.storage'),
      invalid: t('prReview.invalid'),
      uncertain: t('prReview.uncertain'),
      incomplete: t('prReview.incomplete'),
      partial: t('prReview.partial'),
      sent: t('prReview.sent'),
      pendingSaved: t('prReview.pendingSaved'),
      saveFailed: t('prReview.saveFailed'),
      previousEditFailed: t('prReview.previousEditFailed'),
    } satisfies Record<Status, string>
  )[status]
}

export function ReviewFeedback({
  receipt,
  status,
  expired,
  busy,
  refresh,
  retrySave,
}: {
  receipt?: Receipt
  status?: Status
  expired: boolean
  busy: boolean
  refresh: () => void
  retrySave: () => void
}) {
  const { t } = useTranslation()
  return (
    <>
      {receipt && (
        <div role="status" className="rv-note">
          {!!receipt.completed && (
            <strong>{t('prReview.completed', { count: receipt.completed })} </strong>
          )}
          <Message status={receipt.status} />
        </div>
      )}
      {expired && (
        <div className="rv-note">
          {t('prReview.previous')}
          <button disabled={busy} onClick={refresh}>
            {t('prReview.retryRefresh')}
          </button>
        </div>
      )}
      {status && (
        <div role="status" className="rv-note">
          <Message status={status} />
          {status === 'saveFailed' && (
            <button onClick={retrySave}>{t('prReview.retrySave')}</button>
          )}
        </div>
      )}
    </>
  )
}
