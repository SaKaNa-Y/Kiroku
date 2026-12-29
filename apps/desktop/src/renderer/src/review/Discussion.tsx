import { useTranslation } from 'react-i18next'
import { sameRevision, type Discussion as Thread } from '../../../shared/review'
import { range, revision, short, type Editor } from './useReview'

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
  const allow = data.write && !data.partial && data.storage && !data.uncertain
  const resolve =
    thread && (thread.isResolved ? thread.viewerCanUnresolve : thread.viewerCanResolve)
  return (
    <div className="rv-discussion">
      {thread && (
        <>
          <div className="rv-row">
            <strong>
              {thread.path}{' '}
              {range(
                thread.startLine ?? thread.originalStartLine,
                thread.line ?? thread.originalLine,
              )}
            </strong>
            <small>{thread.isResolved ? t('prReview.resolved') : t('prReview.unresolved')}</small>
            {thread.isOutdated && <small>{t('prReview.outdated')}</small>}
          </div>
          {showDiff && (
            <>
              <pre className="rv-excerpt">{thread.excerpt}</pre>
              <button onClick={showDiff}>{t('prReview.inspect')}</button>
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
          {t('prReview.earlier', { sha: short(message.revision.head) })}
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
