import { useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import {
  sameRevision,
  type Discussion as Thread,
  type Side,
  type ReviewLocal,
} from '../../../shared/review'
import { range, revision, revisionLabel, short, type Editor } from './useReview'

type Location = {
  diffSide?: Side
  startDiffSide?: Side | null
  line: number | null
  startLine: number | null
  subjectType?: 'FILE' | 'LINE'
}

// The same line number can name two different changes in a replacement.
// Use the same label in the tree, the diff and the final confirmation.
export function useLineLabel() {
  const { t } = useTranslation()
  const side = (value: Side) => (value === 'LEFT' ? t('prReview.old') : t('prReview.new'))
  return (position: Location | Thread) => {
    if ('subjectType' in position && position.subjectType === 'FILE') return t('prReview.fileNote')
    const { diffSide, startDiffSide } = position
    const original = 'isOutdated' in position && position.isOutdated
    const line = original ? position.originalLine : position.line
    const start = original ? position.originalStartLine : position.startLine
    if (!diffSide || !line) return t('prReview.unverifiedLine')
    if (start && startDiffSide && startDiffSide !== diffSide)
      return side(startDiffSide) + ' ' + start + ' → ' + side(diffSide) + ' ' + line
    return side(diffSide) + ' ' + range(start, line)
  }
}

export function ThreadLocation({ thread }: { thread: Thread }) {
  const { t } = useTranslation()
  const label = useLineLabel()
  const original = range(thread.originalStartLine, thread.originalLine)
  return (
    <>
      <strong>
        {thread.path} · {label(thread)}
      </strong>
      {thread.isOutdated && <small>{t('prReview.outdated')}</small>}
      {thread.originalCommit ? (
        <small title={thread.originalCommit}>
          {t('prReview.originalCommit', { sha: short(thread.originalCommit) })}
          {!thread.isOutdated &&
            original &&
            original !== range(thread.startLine, thread.line) &&
            ' · ' + label({ ...thread, isOutdated: true })}
        </small>
      ) : (
        thread.isOutdated && <small>{t('prReview.missingCommit')}</small>
      )}
    </>
  )
}

export function Conversation({
  data,
  edit,
  prepare,
  thread,
  showDiff,
}: Editor & { thread?: Thread; showDiff?: () => void }) {
  const { t } = useTranslation()
  const { local } = data
  const message = thread ? local.replies.find((reply) => reply.thread === thread.id) : local.comment
  const earlier = message && !sameRevision(message.revision, data)
  const label = thread ? t('prReview.reply') : t('prReview.comment')
  function change(body: string, renew = false) {
    const entry = { body, revision: renew || !message ? revision(data) : message.revision }
    if (!thread) edit({ comment: body ? entry : undefined })
    else {
      const replies = local.replies.filter((item) => item.thread !== thread.id)
      if (body) replies.push({ ...entry, thread: thread.id })
      edit({ replies })
    }
  }
  const allow =
    data.canComment &&
    !data.partial &&
    data.storage &&
    !data.uncertain &&
    !(thread?.isOutdated && !thread.originalCommit)
  const resolve =
    thread && (thread.isResolved ? thread.viewerCanUnresolve : thread.viewerCanResolve)
  return (
    <div className="rv-discussion">
      {thread && (
        <>
          <div className="rv-row">
            <ThreadLocation thread={thread} />
            <small>{thread.isResolved ? t('prReview.resolved') : t('prReview.unresolved')}</small>
          </div>
          {showDiff && (
            <>
              <pre className="rv-excerpt">{thread.excerpt}</pre>
              <button data-review-source={thread.id} onClick={showDiff}>
                {t('prReview.inspect')}
              </button>
            </>
          )}
          {thread.comments.map((comment) => (
            <div className="rv-message" key={comment.id}>
              <strong>@{comment.author}</strong>
              <div>{comment.body}</div>
            </div>
          ))}
        </>
      )}
      <label>
        {label}
        <textarea
          rows={3}
          maxLength={60000}
          value={message?.body ?? ''}
          disabled={!data.storage || !!data.uncertain}
          placeholder={t('prReview.localHint')}
          onChange={(event) => change(event.target.value)}
        />
      </label>
      {earlier && (
        <div className="rv-note">
          {t('prReview.earlier', { sha: revisionLabel(message.revision) })}
          <button onClick={() => change(message.body, true)}>{t('prReview.useCurrent')}</button>
        </div>
      )}
      <div className="rv-row">
        <button
          className="rv-primary"
          disabled={
            !allow || !!earlier || !message?.body.trim() || (thread && !thread.viewerCanReply)
          }
          onClick={() =>
            prepare(thread ? { kind: 'reply', thread: thread.id } : { kind: 'comment' })
          }
        >
          {thread ? t('prReview.previewReply') : t('prReview.previewComment')}
        </button>
        {thread && (
          <button
            disabled={!allow || !resolve}
            onClick={() =>
              prepare({ kind: 'resolve', thread: thread.id, resolved: !thread.isResolved })
            }
          >
            {thread.isResolved ? t('prReview.previewReopen') : t('prReview.previewResolve')}
          </button>
        )}
      </div>
    </div>
  )
}

type Reply = ReviewLocal['replies'][number]
function UnavailableReply({ reply, discard }: { reply: Reply; discard?: () => void }) {
  const { t } = useTranslation()
  const field = useRef<HTMLTextAreaElement>(null)
  const [confirm, setConfirm] = useState(false)
  const [copyState, setCopyState] = useState<'copied' | 'manual'>()
  async function copy() {
    try {
      await navigator.clipboard.writeText(reply.body)
      setCopyState('copied')
    } catch {
      field.current?.select()
      setCopyState('manual')
    }
  }
  return (
    <div className="rv-message">
      <label>
        {t('prReview.replyVersion', { sha: revisionLabel(reply.revision) })}
        <textarea ref={field} readOnly value={reply.body} />
      </label>
      <div className="rv-row">
        <button onClick={copy}>{t('prReview.copyReply')}</button>
        {copyState && (
          <small role="status">
            {copyState === 'copied' ? t('codeCopied') : t('prReview.copyManually')}
          </small>
        )}
        {confirm && <button onClick={() => setConfirm(false)}>{t('prReview.cancel')}</button>}
        <button disabled={!discard} onClick={confirm ? discard : () => setConfirm(true)}>
          {confirm ? t('prReview.confirmDiscard') : t('prReview.discardReply')}
        </button>
      </div>
    </div>
  )
}

// A thread can disappear or be outside the current page. Keep its draft
// available to its author without offering to send it to a different thread.
export function UnavailableReplies({
  replies,
  discard,
}: {
  replies: Reply[]
  discard?: (thread: string) => void
}) {
  const { t } = useTranslation()
  if (!replies.length) return null
  return (
    <details className="rv-note rv-unavailable">
      <summary>{t('prReview.unavailableReplies', { count: replies.length })}</summary>
      <small>{t('prReview.unavailableHint')}</small>
      {replies.map((reply) => (
        <UnavailableReply
          key={reply.thread}
          reply={reply}
          discard={discard && (() => discard(reply.thread))}
        />
      ))}
    </details>
  )
}
