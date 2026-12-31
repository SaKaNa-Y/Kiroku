import { useEffect, useRef } from 'react'
import { useTranslation } from 'react-i18next'
import {
  sameRevision,
  type LineDraft,
  type ReviewAction,
  type ReviewData,
  type ReviewLocal,
} from '../../../shared/review'
import { ThreadLocation, useLineLabel } from './Discussion'
import {
  range,
  revision,
  revisionLabel,
  short,
  type Editor,
  type ReviewController,
} from './useReview'

export type Verdict = Extract<ReviewAction, { kind: 'submit' }>['verdict']

export function ConflictingEdit({ local }: { local: ReviewLocal }) {
  const { t } = useTranslation()
  const label = useLineLabel()
  function copyText(name: string, message: ReviewLocal['comment']) {
    return (
      message && (
        <label>
          {name} · {revisionLabel(message.revision)}
          <textarea readOnly value={message.body} />
        </label>
      )
    )
  }
  return (
    <details className="rv-note rv-unavailable">
      <summary>{t('prReview.conflictingEdit')}</summary>
      {copyText(t('prReview.comment'), local.comment)}
      {copyText(t('prReview.summary'), local.summary)}
      {local.lines.map((draft) => (
        <div key={draft.id}>
          {copyText(
            draft.path +
              ' · ' +
              label({ line: draft.line, startLine: draft.start, diffSide: draft.side }),
            draft,
          )}
        </div>
      ))}
      {local.replies.map((reply) => (
        <div key={reply.thread}>{copyText(t('prReview.reply'), reply)}</div>
      ))}
    </details>
  )
}

function DraftLabel({ draft }: { draft: LineDraft }) {
  const { t } = useTranslation()
  return (
    <>
      <strong>
        {draft.path} · {draft.side === 'RIGHT' ? t('prReview.new') : t('prReview.old')}{' '}
        {range(draft.start, draft.line)}
      </strong>
      <span>{draft.body}</span>
    </>
  )
}

function RemoteDraft({ data }: { data: ReviewData }) {
  const { t } = useTranslation()
  const label = useLineLabel()
  const pending = data.pending
  if (!pending) return null
  return (
    <div className="rv-pending">
      <strong>{t('prReview.remote', { count: pending.comments.length })}</strong>
      {pending.head && <small> · {short(pending.head)}</small>}
      {pending.body && <div className="rv-text">{pending.body}</div>}
      {pending.comments.map((comment) => (
        <div className="rv-message" key={comment.id}>
          <strong>
            {comment.path} · {label(comment)}
          </strong>
          {comment.outdated && <small>{t('prReview.outdated')}</small>}
          <div>{comment.body}</div>
        </div>
      ))}
      <small>{t('prReview.entire')}</small>
    </div>
  )
}

export function SubmitPanel({
  data,
  edit,
  prepare,
  inspect,
  move,
  selected,
  setSelected,
  verdict,
  setVerdict,
}: Editor & {
  inspect: (draft: LineDraft) => void
  move: (draft: LineDraft) => void
  verdict: Verdict
  setVerdict: (next: Verdict) => void
  selected: string[]
  setSelected: (next: string[]) => void
}) {
  const { t } = useTranslation()
  const { local, pending } = data
  const staleSummary = local.summary && !sameRevision(local.summary.revision, data)
  const stalePending =
    pending && (pending.head !== data.head || pending.comments.some((item) => item.outdated))
  const checked = local.lines
    .filter(
      (line) => selected.includes(line.id) && sameRevision(line.revision, data) && line.body.trim(),
    )
    .map((item) => item.id)
  const allow =
    data.write && data.open && !data.partial && data.storage && !stalePending && !data.uncertain
  const needsBody =
    verdict === 'REQUEST_CHANGES' ||
    (verdict === 'COMMENT' && !checked.length && !pending?.comments.length)
  const complete = !needsBody || !!local.summary?.body.trim() || !!pending?.body.trim()
  function summary(body: string, renew = false) {
    edit({
      summary: body
        ? { body, revision: renew || !local.summary ? revision(data) : local.summary.revision }
        : undefined,
    })
  }
  return (
    <div className="rv-submit">
      <RemoteDraft data={data} />
      {stalePending && <div className="rv-note">{t('prReview.stalePending')}</div>}
      <strong>{t('prReview.drafts', { count: local.lines.length })}</strong>
      {local.lines.map((draft) => {
        const stale = !sameRevision(draft.revision, data)
        return (
          <div className="rv-draft" key={draft.id}>
            <label>
              <input
                type="checkbox"
                disabled={stale || !draft.body.trim()}
                checked={checked.includes(draft.id)}
                onChange={(event) =>
                  setSelected(
                    event.target.checked
                      ? [...checked, draft.id]
                      : checked.filter((id) => id !== draft.id),
                  )
                }
              />
              <span>
                <DraftLabel draft={draft} />
              </span>
            </label>
            {stale && (
              <small>{t('prReview.earlier', { sha: revisionLabel(draft.revision) })}</small>
            )}
            <div className="rv-row">
              {stale && (
                <button disabled={!!data.uncertain || !data.open} onClick={() => move(draft)}>
                  {t('prReview.move')}
                </button>
              )}
              {!stale && (
                <button onClick={() => inspect(draft)}>{t('prReview.inspectLine')}</button>
              )}
              <button
                disabled={!!data.uncertain}
                onClick={() => edit({ lines: local.lines.filter((item) => item.id !== draft.id) })}
              >
                {t('prReview.removeDraft')}
              </button>
            </div>
          </div>
        )
      })}
      {!!local.lines.length && (
        <button
          disabled={!allow || !checked.length}
          onClick={() => prepare({ kind: 'pending', selected: checked })}
        >
          {pending
            ? t('prReview.previewAppend', { count: checked.length })
            : t('prReview.previewSave', { count: checked.length })}
        </button>
      )}
      <label>
        {t('prReview.summary')}
        <textarea
          rows={4}
          disabled={!data.storage || !!data.uncertain}
          maxLength={60000}
          value={local.summary?.body ?? ''}
          placeholder={pending?.body ? t('prReview.keepSummary') : t('prReview.summaryHint')}
          onChange={(event) => summary(event.target.value)}
        />
      </label>
      {staleSummary && local.summary && (
        <div className="rv-note">
          {t('prReview.earlier', { sha: revisionLabel(local.summary.revision) })}
          <button onClick={() => summary(local.summary!.body, true)}>
            {t('prReview.useCurrent')}
          </button>
        </div>
      )}
      <label>
        {t('prReview.verdict')}
        <select value={verdict} onChange={(event) => setVerdict(event.target.value as Verdict)}>
          <option value="COMMENT">{t('prReview.verdictComment')}</option>
          {!data.mine && <option value="APPROVE">{t('prReview.approve')}</option>}
          {!data.mine && <option value="REQUEST_CHANGES">{t('prReview.request')}</option>}
        </select>
      </label>
      {pending && !!checked.length && <small>{t('prReview.appendFirst')}</small>}
      {needsBody && !complete && <small>{t('prReview.needsBody')}</small>}
      <button
        className="rv-primary"
        disabled={!allow || !!staleSummary || !complete || !!(pending && checked.length)}
        onClick={() => prepare({ kind: 'submit', verdict, selected: checked })}
      >
        {t('prReview.previewReview')}
      </button>
    </div>
  )
}

export function Confirmation({
  data,
  controller,
  login,
  pr,
}: {
  data: ReviewData
  controller: ReviewController
  login: string
  pr: string
}) {
  const { t } = useTranslation()
  const title = useRef<HTMLHeadingElement>(null)
  useEffect(() => {
    title.current?.focus()
  }, [])
  if (!controller.preview) return null
  const action = controller.preview.action
  const local = data.local
  const thread =
    'thread' in action ? data.threads.find((item) => item.id === action.thread) : undefined
  const body =
    action.kind === 'reply'
      ? local.replies.find((item) => item.thread === action.thread)?.body
      : action.kind === 'comment'
        ? local.comment?.body
        : action.kind === 'submit'
          ? local.summary?.body
          : undefined
  const verb =
    action.kind === 'pending'
      ? data.pending
        ? t('prReview.append')
        : t('prReview.saveRemote')
      : action.kind === 'comment'
        ? t('prReview.sendComment')
        : action.kind === 'reply'
          ? t('prReview.sendReply')
          : action.kind === 'resolve'
            ? action.resolved
              ? t('prReview.resolve')
              : t('prReview.reopen')
            : action.verdict === 'COMMENT'
              ? t('prReview.sendReview')
              : action.verdict === 'APPROVE'
                ? t('prReview.sendApprove')
                : t('prReview.sendRequest')
  return (
    <div className="rv-confirm">
      <h3 tabIndex={-1} ref={title}>
        {t('prReview.confirmTitle')}
      </h3>
      <strong>
        @{login} · {pr}
      </strong>
      <code>
        {data.baseName} · {short(data.base)} → {short(data.head)}
      </code>
      <small>{action.kind === 'pending' ? t('prReview.private') : t('prReview.public')}</small>
      {thread && (
        <div className="rv-message">
          <div className="rv-row">
            <ThreadLocation thread={thread} />
          </div>
          <div>
            @{thread.comments[0].author} · {thread.comments[0].body}
          </div>
        </div>
      )}
      {'selected' in action && (
        <>
          <RemoteDraft data={data} />
          {local.lines
            .filter((item) => action.selected.includes(item.id))
            .map((line) => (
              <div key={line.id} className="rv-selected">
                <DraftLabel draft={line} />
              </div>
            ))}
        </>
      )}
      {body?.trim() && (
        <div className="rv-text">
          {action.kind === 'submit' && data.pending?.body && (
            <strong>{t('prReview.replaceSummary')}</strong>
          )}
          <div>{body}</div>
        </div>
      )}
      <div className="rv-row">
        <button onClick={controller.cancel}>{t('prReview.cancel')}</button>
        <button className="rv-primary" onClick={controller.confirm}>
          {verb}
        </button>
      </div>
    </div>
  )
}
