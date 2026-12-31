import { useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import type {
  CopyDetails,
  OfflineConversation,
  PublishedComment,
  SubmittedState,
} from '../../../shared/offline'
import type { ReviewFile } from '../../../shared/review'
import Body from '../Body'
import { tooLarge } from '../code/highlight'
import { HunkLines } from '../review/HunkLines'

export function Timestamp({ time }: { time: number | string }) {
  const { i18n } = useTranslation()
  const date = new Date(time)
  return (
    <time dateTime={date.toISOString()}>
      {date.toLocaleString(i18n.language, {
        dateStyle: 'medium',
        timeStyle: 'short',
      })}
    </time>
  )
}

function Pages<T>({ rows, render }: { rows: T[]; render: (row: T) => ReactNode }) {
  const { t } = useTranslation()
  const [page, select] = useState(0)
  const start = page * 25
  return (
    <>
      {rows.slice(start, start + 25).map(render)}
      {rows.length > 25 && (
        <div className="shelf-actions">
          <button disabled={page === 0} onClick={() => select(page - 1)}>
            {t('offlineWork.previous')}
          </button>
          <small>
            {start + 1}–{Math.min(rows.length, start + 25)} / {rows.length}
          </small>
          <button disabled={start + 25 >= rows.length} onClick={() => select(page + 1)}>
            {t('offlineWork.next')}
          </button>
        </div>
      )}
    </>
  )
}

// Render the same inert Markdown as Records. No evidence destinations or web
// links are supplied. Images, remote HTML, attachments and logs cannot load.
function Message({ item }: { item: PublishedComment & { state?: SubmittedState } }) {
  const { t } = useTranslation()
  return (
    <article className="shelf-message">
      <header>
        <strong>{item.author ? '@' + item.author : t('offlineWork.unknown')}</strong>
        {item.state && <span>{t(`offlineWork.reviewState.${item.state}`)}</span>}
        <Timestamp time={item.createdAt} />
      </header>
      {item.body && <Body text={item.body} />}
    </article>
  )
}

function Discussion({ thread }: { thread: OfflineConversation['threads'][number] }) {
  const { t } = useTranslation()
  const [expanded, set] = useState(false)
  const line = thread.line ?? thread.originalLine
  return (
    <details className="shelf-thread" onToggle={(event) => set(event.currentTarget.open)}>
      <summary>
        {thread.path}
        {line ? ' · ' + line : ''} ({thread.comments.length})
        {thread.isOutdated && ' · ' + t('offlineWork.outdated')}
        {thread.isResolved && ' · ' + t('offlineWork.resolved')}
      </summary>
      {expanded && (
        <Pages
          rows={thread.comments}
          render={(comment) => <Message key={comment.id} item={comment} />}
        />
      )}
    </details>
  )
}

function SavedPatch({ file }: { file: ReviewFile }) {
  // Keep large patches selectable without constructing a DOM row per line.
  const text = file.hunks.flatMap((hunk) => [hunk.header, ...hunk.lines]).join('\n')
  if (tooLarge(text))
    return (
      <pre dir="ltr" className="shelf-patch">
        {text}
      </pre>
    )
  return (
    <div className="rv shelf-patch" dir="ltr">
      {file.hunks.map((hunk, index) => (
        <HunkLines key={index} file={file} hunk={hunk} split={false}>
          {({ left, right }, rowIndex, code) => (
            <div key={rowIndex} className="rv-code">
              <span>{left?.line}</span>
              <span>{right?.line}</span>
              {code(right ?? left)}
            </div>
          )}
        </HunkLines>
      ))}
    </div>
  )
}

function File({ file }: { file: ReviewFile }) {
  const { t } = useTranslation()
  const [expanded, set] = useState(false)
  return (
    <details className="shelf-thread" onToggle={(event) => set(event.currentTarget.open)}>
      <summary>
        {file.previous && file.previous + ' → '}
        {file.path}
        <span className="shelf-add"> +{file.additions}</span>
        <span className="shelf-remove"> −{file.deletions}</span>
      </summary>
      {expanded &&
        (file.hunks.length ? <SavedPatch file={file} /> : <p>{t('offlineWork.noPatch')}</p>)}
    </details>
  )
}

export function SavedReader({
  details,
  conversation,
}: {
  details: CopyDetails
  conversation: OfflineConversation
}) {
  const { t } = useTranslation()
  const { header } = details
  const messages = [...conversation.comments, ...conversation.reviews].sort(
    (a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt),
  )
  return (
    <article className="shelf-reader">
      <small>
        {header.repo} #{header.number} · {t(`offlineWork.${header.state}`)}
      </small>
      <h2>{header.title}</h2>
      <p>
        {t('offlineWork.synced')} <Timestamp time={details.syncedAt} /> · {t('offlineWork.remote')}{' '}
        <Timestamp time={header.updatedAt} />
      </p>
      {header.head && (
        <p>
          {t('offlineWork.revision')} <code>{header.head}</code>
        </p>
      )}
      <aside>
        <strong>{t('offlineWork.snapshot')}</strong>
        <p>{t('offlineWork.boundary')}</p>
        <p>
          {t('offlineWork.coverage', {
            comments: conversation.comments.length,
            reviews: conversation.reviews.length,
            threads: conversation.threads.length,
          })}
        </p>
        {header.pull && !details.diff && <p>{t('offlineWork.noDiff')}</p>}
        {details.missingPatches > 0 && (
          <p>{t('offlineWork.missing', { value: details.missingPatches })}</p>
        )}
      </aside>
      <h3>
        {t('offlineWork.description')}
        {header.author && ' · @' + header.author}
      </h3>
      {conversation.body ? (
        <Body text={conversation.body} />
      ) : (
        <p>{t('offlineWork.noDescription')}</p>
      )}
      {!!messages.length && (
        <>
          <h3>
            {t('offlineWork.messages')} ({messages.length})
          </h3>
          <Pages rows={messages} render={(item) => <Message item={item} key={item.id} />} />
        </>
      )}
      {!!conversation.threads.length && (
        <>
          <h3>
            {t('offlineWork.discussions')} ({conversation.threads.length})
          </h3>
          <Pages
            rows={conversation.threads}
            render={(thread) => <Discussion thread={thread} key={thread.id} />}
          />
        </>
      )}
      {conversation.files && (
        <>
          <h3>
            {t('offlineWork.files')} ({conversation.files.length})
          </h3>
          <Pages
            rows={conversation.files}
            render={(file) => <File file={file} key={file.path} />}
          />
        </>
      )}
    </article>
  )
}
