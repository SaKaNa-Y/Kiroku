import type { PullFacts } from '@kiroku/github-sync/work'
import { useTranslation } from 'react-i18next'
import type { WorkRow } from './github-work'
import { workStatus, type WorkStatus } from './github-work-status'
import './work-status.css'

export function useWorkLabels() {
  const { t } = useTranslation()
  return {
    changes: t('workState.changes'),
    review: t('workState.review'),
    conflicts: t('workState.conflicts'),
    failed: t('workState.failed'),
    assigned: t('workState.assigned'),
    activity: t('workState.activity'),
    ready: t('workState.ready'),
    requestReview: t('workState.requestReview'),
    reply: t('workState.reply'),
    awaitingReview: t('workState.awaitingReview'),
    maintainer: t('workState.maintainer'),
    queued: t('workState.queued'),
    checking: t('workState.checking'),
    draft: t('savedStatus.draft'),
    blocked: t('workState.blocked'),
    unknown: t('workState.unknown'),
    open: t('savedStatus.open'),
    finished: t('workState.finished'),
  } satisfies Record<WorkStatus, string>
}

export function useCheckLabels() {
  const { t } = useTranslation()
  const unknown = t('workState.unconfirmed')
  return {
    SUCCESS: t('workState.passed'),
    FAILURE: t('workState.failure'),
    ERROR: t('workState.failure'),
    PENDING: t('workState.pending'),
    EXPECTED: t('workState.pending'),
    NONE: t('workState.noChecks'),
    UNKNOWN: unknown,
  }
}

function PullEvidence({ pr }: { pr: PullFacts }) {
  const { t } = useTranslation()
  const unknown = t('workState.unconfirmed')
  const review = {
    APPROVED: t('workState.approved'),
    CHANGES_REQUESTED: t('workState.changeFact'),
    REVIEW_REQUIRED: t('workState.required'),
    NONE: t('workState.none'),
    UNKNOWN: unknown,
  }[pr.review]
  const checks = useCheckLabels()[pr.checks]
  const merge = {
    CLEAN: t('workState.clean'),
    DIRTY: t('workState.conflicting'),
    BLOCKED: t('workState.blockedFact'),
    BEHIND: t('workState.behind'),
    DRAFT: t('savedStatus.draft'),
    HAS_HOOKS: t('workState.hooks'),
    UNSTABLE: t('workState.unstable'),
    UNKNOWN: unknown,
  }[pr.mergeState]
  const access = {
    write: t('workState.write'),
    read: t('workState.read'),
    unknown,
  }[pr.permission]
  return (
    <dl className="work-facts">
      <div>
        <dt>{t('workState.decision')}</dt>
        <dd>{review}</dd>
        {pr.requested === null && <dd>{t('workState.unknownRequests')}</dd>}
        {!!pr.requested && <dd>{t('workState.requested', { count: pr.requested })}</dd>}
      </div>
      <div>
        <dt>
          {t('workState.checks')} {pr.head && <code title={pr.head}>{pr.head.slice(0, 7)}</code>}
        </dt>
        <dd data-checks={pr.checks}>{checks}</dd>
      </div>
      <div>
        <dt>{t('workState.merge')}</dt>
        <dd>
          {pr.queued
            ? t('workState.queued')
            : pr.mergeable === 'CONFLICTING'
              ? t('workState.conflicting')
              : pr.mergeState === 'CLEAN' &&
                  (pr.draft !== false || pr.mergeable === 'UNKNOWN' || pr.queued === null)
                ? unknown
                : merge}
        </dd>
      </div>
      <div>
        <dt>{t('workState.permission')}</dt>
        <dd>{access}</dd>
      </div>
    </dl>
  )
}

export function WorkDetails({
  row,
  since,
  toggleWait,
}: {
  row: WorkRow
  since?: string
  toggleWait: () => void
}) {
  const { t } = useTranslation()
  const labels = useWorkLabels()
  const status = workStatus(row, since)
  if (status === 'finished') return null
  const notes: Partial<Record<WorkStatus, string>> = {
    reply: t('workState.replyNote'),
    activity: t('workState.activityNote'),
    review: t('workState.reviewNote'),
    changes: t('workState.changesNote'),
    ready: t('workState.readyNote'),
    maintainer: t('workState.maintainerNote'),
    requestReview: t('workState.requestNote'),
    unknown: t('workState.unknownNote'),
  }
  // Only the role lists can bring a marked item back on an overview refresh.
  const canWait = row.roles.length > 0 && workStatus(row, row.item.updatedAt) === 'reply'
  return (
    <div className="work-details">
      <div className="work-action">
        <strong role="status" data-status={status}>
          {labels[status]}
        </strong>
        {(canWait || since) && (
          <button onClick={toggleWait} title={t('workState.session')}>
            <span aria-hidden className={since ? 'icon i-lucide-x' : 'icon i-lucide-clock-3'} />
            {since ? t('workState.clear') : t('workState.mark')}
          </button>
        )}
      </div>
      {notes[status] && <p>{notes[status]}</p>}
      {row.item.pull && <PullEvidence pr={row.item.pull} />}
    </div>
  )
}
