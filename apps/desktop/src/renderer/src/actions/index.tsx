import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { nextRead } from '../related/visits'
import type { WorkItem } from '@kiroku/github-sync/work'
import type { Account } from '../../../shared/accounts'
import type { Job, RunRef } from '../../../shared/checks'
import type {
  ActionFailure,
  ActionPlan,
  ActionRequest,
  ActionsOutput,
  ActionStart,
  MergeMethod,
} from '../../../shared/actions'
import './actions.css'

type Common = { account: Account; onRefresh?: () => void }

function Failure({ reason }: { reason: ActionFailure }) {
  const { t } = useTranslation()
  return (
    <div role="alert">
      {
        (
          {
            stale: t('prActions.stale'),
            denied: t('prActions.denied'),
            attemptDenied: t('ciReader.denied'),
            unavailable: t('prActions.unavailable'),
            uncertain: t('prActions.uncertain'),
            limited: t('prActions.limited'),
            blocked: t('prActions.blocked'),
            automatic: t('prActions.automatic'),
            protected: t('prActions.protected'),
            shared: t('prActions.shared'),
            missing: t('prActions.missing'),
            expired: t('prActions.expired'),
            inProgress: t('prActions.inProgress'),
          } satisfies Record<ActionFailure, string>
        )[reason]
      }
    </div>
  )
}

interface ConfirmationProps {
  plan: ActionPlan
  login: string
  cancel: () => void
  confirm: (method?: MergeMethod) => void
}

export function Confirmation({ plan, login, cancel, confirm }: ConfirmationProps) {
  const { t, i18n } = useTranslation()
  const [method, setMethod] = useState(plan.kind === 'merge' ? plan.methods[0] : undefined)
  const heading = useRef<HTMLHeadingElement>(null)
  useEffect(() => {
    heading.current?.focus()
  }, [])
  const methods = {
    MERGE: t('prActions.submitMerge'),
    SQUASH: t('prActions.submitSquash'),
    REBASE: t('prActions.submitRebase'),
  }
  const title =
    plan.kind === 'merge'
      ? t('prActions.confirmMerge')
      : plan.kind === 'cleanup'
        ? t('prActions.confirmCleanup')
        : t('prActions.confirmRerun')
  return (
    <section className="pa-confirm" aria-label={title}>
      <h4 tabIndex={-1} ref={heading}>
        {title}
      </h4>
      <strong>
        @{login} · {plan.repo} #{plan.number}
      </strong>
      <div>
        {t('prActions.source')}{' '}
        <bdi>
          {plan.source}:{plan.branch}
        </bdi>
        <code>{plan.head}</code>
      </div>
      {plan.kind === 'merge' ? (
        <>
          <div>
            {t('prActions.target')}{' '}
            <bdi>
              {plan.repo}:{plan.baseName}
            </bdi>
            <code>{plan.base}</code>
          </div>
          {plan.automaticDeletion && <div className="pa-warning">{t('prActions.autoDelete')}</div>}
          <label>
            {t('prActions.strategy')}
            <select
              value={method}
              onChange={(event) => setMethod(event.target.value as MergeMethod)}
            >
              {plan.methods.map((value) => (
                <option key={value} value={value}>
                  {methods[value]}
                </option>
              ))}
            </select>
          </label>
        </>
      ) : plan.kind === 'cleanup' ? (
        <>
          <div>
            {t('prActions.verified', {
              date: new Date(plan.mergedAt).toLocaleString(i18n.language),
            })}
            <code aria-label={t('prActions.merged')}>{plan.mergeCommit}</code>
          </div>
          <div className="pa-warning">{t('prActions.removeWarning')}</div>
        </>
      ) : (
        <>
          <div>
            {t('prActions.workflow', {
              name: plan.run.name,
              number: plan.run.number,
              attempt: plan.run.attempt,
            })}
          </div>
          <ul>
            {plan.failed.map((job, index) => (
              <li key={index}>
                <bdi>{job}</bdi>
              </li>
            ))}
          </ul>
          <div className="pa-warning">{t('prActions.effects')}</div>
        </>
      )}
      <div className="pa-buttons">
        <button onClick={cancel}>{t('prActions.cancel')}</button>
        <button
          className="pa-submit"
          data-delete={plan.kind === 'cleanup'}
          onClick={() => confirm(method)}
        >
          {method
            ? methods[method]
            : plan.kind === 'cleanup'
              ? t('prActions.submitDelete')
              : t('prActions.submitRun')}
        </button>
      </div>
    </section>
  )
}

function Action({
  account,
  start,
  onRefresh,
  onAttemptDenied,
}: Common & { start: ActionStart; onAttemptDenied?: () => void }) {
  const { t } = useTranslation()
  const [result, setResult] = useState<ActionsOutput>()
  const [busy, setBusy] = useState(false)
  const sequence = useRef(0)
  const locked = useRef<ActionRequest['kind'] | undefined>(undefined)
  const button = useRef<HTMLButtonElement>(null)
  const plan = result?.kind === 'preview' ? result.plan : undefined
  useEffect(
    () => () => {
      sequence.current++
    },
    [],
  )
  useEffect(() => {
    if (!plan) return
    return window.kiroku.onGitHubAccessDenied((version, scope) => {
      if (version !== account.version) return
      const repo = scope.repo.toLowerCase()
      if (
        (plan.repo.toLowerCase() === repo &&
          (scope.number === undefined || scope.number === plan.number)) ||
        (plan.source.toLowerCase() === repo && scope.number === undefined)
      ) {
        sequence.current++
        const submitted = locked.current === 'confirm'
        locked.current = undefined
        setBusy(false)
        setResult({ kind: 'error', reason: submitted ? 'uncertain' : 'denied' })
      }
    })
  }, [account.version, plan])

  async function run(request: ActionRequest) {
    if (locked.current) return
    const current = ++sequence.current
    locked.current = request.kind
    setBusy(true)
    const error: ActionsOutput = {
      kind: 'error',
      reason: request.kind === 'confirm' ? 'uncertain' : 'unavailable',
    }
    try {
      const response = await window.kiroku.githubActions({
        version: account.version,
        started: nextRead(),
        request,
      })
      const data = response.status === 'ok' ? response.data : error
      if (data.kind === 'error' && data.reason === 'attemptDenied') onAttemptDenied?.()
      if (sequence.current === current) setResult(data)
    } catch {
      if (sequence.current === current) setResult(error)
    } finally {
      if (sequence.current === current) {
        setBusy(false)
        locked.current = undefined
      }
    }
  }
  useEffect(() => {
    if (result?.kind === 'cancelled') button.current?.focus()
  }, [result])
  const sent = result?.kind === 'sent'
  const unknown = result?.kind === 'error' && result.reason === 'uncertain'
  const entry =
    start.kind === 'rerun'
      ? t('prActions.previewRerun')
      : start.kind === 'merge'
        ? t('prActions.previewMerge')
        : t('prActions.previewCleanup')
  return (
    <div className="pr-action" data-open={!!plan || (!!result && result.kind !== 'cancelled')}>
      {busy ? (
        <span role="status">{plan ? t('prActions.applying') : t('prActions.checking')}</span>
      ) : result?.kind === 'preview' ? (
        <Confirmation
          key={result.ticket}
          plan={result.plan}
          login={account.login}
          cancel={() => void run({ kind: 'cancel', ticket: result.ticket })}
          confirm={(method) =>
            void run({
              kind: 'confirm',
              ticket: result.ticket,
              confirmed: true,
              ...(method && { method }),
            })
          }
        />
      ) : (
        <>
          {sent && (
            <div role="status">
              {start.kind === 'merge'
                ? t('prActions.acceptedMerge')
                : start.kind === 'cleanup'
                  ? t('prActions.acceptedCleanup')
                  : t('prActions.acceptedRun')}
            </div>
          )}
          {result?.kind === 'error' && <Failure reason={result.reason} />}
          {!sent && !unknown && (
            <button className="pa-launch" ref={button} onClick={() => void run(start)}>
              {entry}
            </button>
          )}
          {(sent || unknown) && onRefresh && (
            <button onClick={onRefresh}>{t('prActions.reload')}</button>
          )}
        </>
      )}
    </div>
  )
}

export function PullActions({ item, account, onRefresh }: Common & { item: WorkItem }) {
  if (!item.pull || item.state === 'CLOSED' || account.state !== 'connected') return null
  if (!item.pull.head) return <Failure reason="unavailable" />
  const start: ActionStart = {
    kind: item.state === 'MERGED' ? 'cleanup' : 'merge',
    id: item.id,
    repo: item.repo,
    number: item.number,
    head: item.pull.head,
  }
  return (
    <Action
      key={JSON.stringify([account.version, start])}
      account={account}
      start={start}
      onRefresh={onRefresh}
    />
  )
}

export function RerunAction({
  reader,
  run,
  jobs,
  account,
  onRefresh,
  onAttemptDenied,
}: Common & { reader: string; run: RunRef; jobs: Job[]; onAttemptDenied: () => void }) {
  if (
    account.state !== 'connected' ||
    !jobs.some((job) => job.state === 'failed') ||
    jobs.some((job) => job.state === 'running' || job.state === 'unknown')
  )
    return null
  const start: ActionStart = { kind: 'rerun', reader, run: run.id, attempt: run.attempt }
  return (
    <Action
      key={JSON.stringify([account.version, start, run.sha])}
      onAttemptDenied={onAttemptDenied}
      account={account}
      start={start}
      onRefresh={onRefresh}
    />
  )
}
