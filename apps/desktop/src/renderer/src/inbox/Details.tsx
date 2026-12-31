import { useContext } from 'react'
import { InboxNavigation } from './button'
import { ArchiveReview } from './records/ArchiveReview'
import { useTranslation } from 'react-i18next'
import { reminderTime, type InboxThread } from '../../../shared/inbox'
import { eligible, plan, type Command } from './actions'
import { entryKey, type Entry, type InboxProps, type RecordNotice, type Row } from './model'
import { type Invoke, useLabels } from './Controls'

type Open = (entry: Entry) => void

type Manage = (thread: InboxThread, action: 'exception' | 'rule' | 'check') => void

type Trail = {
  notices: RecordNotice[]
  locate: (item: RecordNotice) => void
}

function NoticeLinks({
  item,
  trail,
  invoke,
}: {
  item: RecordNotice
  trail: Trail
  invoke: Invoke
}) {
  const { t, i18n } = useTranslation()
  return (
    <>
      {(['previous', 'latest'] as const).map((direction) => {
        const id = item[direction]
        if (!id) return null
        const linked = trail.notices.find((notice) => notice.id === id && !notice.detached)
        if (!linked) return null
        const label = t(
          direction === 'previous' ? 'recordInbox.previous' : 'recordInbox.latestNotice',
        )
        return linked.done ? (
          <details key={id}>
            <summary>
              {label} ({t('triage.dismissed')})
            </summary>
            <p>{linked.description}</p>
            <small>
              {new Date(linked.updatedAt).toLocaleString(i18n.language)} ·{' '}
              {linked.unread ? t('triage.unread') : t('recordInbox.read')}
            </small>
            <button
              onClick={() =>
                invoke({
                  action: 'restore',
                  targets: [{ source: 'records', item: linked }],
                  rows: 1,
                })
              }
            >
              {t('triage.restore')}
            </button>
          </details>
        ) : (
          <button key={id} onClick={() => trail.locate(linked)}>
            {label}
          </button>
        )
      })}
    </>
  )
}

function Destination({
  trail,
  entry,
  manual,
  invoke,
  open,
  now,
  manage,
}: {
  trail?: Trail
  entry: Entry
  manual: boolean
  invoke: Invoke
  open: Open
  now: number
  manage: Manage
}) {
  const { t, i18n } = useTranslation()
  const labels = useLabels()
  const corrections = useContext(InboxNavigation)?.local?.corrections
  const { item, source } = entry
  const time = reminderTime(item)
  function control(action: Command, label: string = labels[action]) {
    if (!eligible(action, entry, manual)) return null
    return <button onClick={() => invoke({ action, targets: [entry], rows: 1 })}>{label}</button>
  }
  return (
    <section className="triage-destination">
      <div className="triage-line">
        <strong>{t(`triage.${source}`)}</strong>
        {item.unread && <span className="triage-dot" aria-label={t('triage.unread')} role="img" />}
        <small>{new Date(item.updatedAt).toLocaleString(i18n.language)}</small>
      </div>
      {entry.source === 'records' ? (
        <p>{entry.item.description}</p>
      ) : (
        <p>
          {entry.item.kind} · {entry.item.reason}
          {entry.item.unsubscribed && ' · ' + t('triage.unsubscribed')}
          {entry.item.unknown && ' · ' + t('triage.unknown')}
        </p>
      )}
      {entry.source === 'records' &&
        corrections
          ?.filter((change) => change.id === entry.item.correction?.id)
          .map((change) => <ArchiveReview key={change.id} change={change} />)}
      {item.done && <p>{source === 'github' ? t('triage.done') : t('triage.dismissed')}</p>}
      {time && (
        <p>
          {time > now ? t('triage.snoozed') : t('triage.due')} ·{' '}
          {new Date(time).toLocaleString(i18n.language)}
        </p>
      )}
      <div className="triage-actions">
        <button
          className="triage-primary"
          data-notice={source === 'records' ? item.id : undefined}
          onClick={() => open(entry)}
        >
          {source === 'github' ? t('triage.open') : t('triage.openRecord')}
        </button>
        {entry.source === 'github' && entry.item.unknown === 'unsubscribe' && (
          <button onClick={() => manage(entry.item, 'check')}>{t('triage.check')}</button>
        )}
        {entry.source === 'records' && control('done', t('triage.dismiss'))}
        {control('read')}
        {control('unread')}
        {control('restore')}
        {control('snooze', time ? t('triage.changeTime') : t('triage.snooze'))}
        {time && control('clear', time > now ? t('triage.returnNow') : t('triage.clear'))}
        {control('save')}
        {control('unsave')}
        {control('unsubscribe')}
        {entry.source === 'github' && !entry.item.detached && (
          <>
            <button onClick={() => manage(entry.item, 'exception')}>
              {entry.item.exception ? t('triage.removeException') : t('triage.exception')}
            </button>
            <button onClick={() => manage(entry.item, 'rule')}>{t('triage.makeRule')}</button>
          </>
        )}
      </div>
      {entry.source === 'records' && trail && (
        <NoticeLinks item={entry.item} trail={trail} invoke={invoke} />
      )}
    </section>
  )
}

export interface Opened {
  entry: Extract<Entry, { source: 'github' }>
  displayed: () => void
  unavailable: () => void
}

export function Details({
  trail,
  selected,
  visible,
  back,
  invoke,
  manual,
  open,
  now,
  opened,
  renderReader,
  locked,
  manage,
}: {
  trail?: Trail
  selected?: Row
  visible?: Row
  back: () => void
  invoke: Invoke
  manual: boolean
  open: Open
  now: number
  manage: Manage
  opened?: Opened
  renderReader?: InboxProps['renderReader']
  locked: boolean
}) {
  const { t } = useTranslation()
  if (!selected)
    return (
      <section className="triage-idle">
        <span className="icon i-lucide-inbox" aria-hidden />
        <p>{t('triage.start')}</p>
        <small>{t('triage.keys')}</small>
      </section>
    )
  const row = visible ?? selected
  const active = row.entries.filter(
    (entry) => !entry.item.done && !(entry.source === 'github' && entry.item.detached),
  )
  const done = plan('done', [row], manual)
  const save = plan('save', [row], manual)
  const localGroup =
    row.entries.length > 1 && row.entries.every((entry) => entry.source === 'records')
  const mark = plan('read', [row], manual)
  const both =
    active.some((item) => item.source === 'github') &&
    active.some((item) => item.source === 'records')
  const blocked = active.length !== done.targets.length
  const show = opened && row.entries.some((entry) => entryKey(entry) === entryKey(opened.entry))
  return (
    <section className="triage-reader" tabIndex={-1} aria-label={t('triage.summary')}>
      <div className="triage-reader-bar">
        <button onClick={back} title={t('triage.back')} aria-label={t('triage.back')}>
          <span className="icon i-lucide-arrow-left" aria-hidden />
        </button>
        {visible && save.targets.length > 1 && (
          <button disabled={locked} onClick={() => invoke(save)}>
            {t('triage.save')}
          </button>
        )}
        {visible && localGroup && !!mark.targets.length && (
          <button disabled={locked} onClick={() => invoke(mark)}>
            {t('recordInbox.markGroup', { total: mark.targets.length })}
          </button>
        )}
        {visible && !localGroup && !!active.length && (
          <>
            <button disabled={blocked || locked} onClick={() => invoke(done)}>
              {t('triage.done')}
              {active.length > 1 && ' (' + active.length + ')'}
            </button>
            <button
              className="triage-primary"
              aria-keyshortcuts="Alt+X"
              title={t('triage.keys')}
              disabled={blocked || locked}
              onClick={() => invoke({ ...done, advance: true })}
            >
              {t('triage.doneNext')} <kbd>⌥ X</kbd>
            </button>
          </>
        )}
      </div>
      {visible && both && (
        <div className="triage-actions triage-separate">
          <button
            disabled={locked || !manual || blocked}
            onClick={() => invoke(plan('done', [row], manual, 'github'))}
          >
            {t('triage.doneGitHub')}
          </button>
          <button disabled={locked} onClick={() => invoke(plan('done', [row], manual, 'records'))}>
            {t('triage.doneRecords')}
          </button>
        </div>
      )}
      {visible && blocked && !manual && <p className="triage-hint">{t('triage.doneHint')}</p>}
      {show &&
      renderReader &&
      (opened.entry.item.target ||
        opened.entry.item.kind === 'CheckSuite' ||
        opened.entry.item.reason === 'ci_activity') ? (
        <div className="triage-conversation" key={entryKey(opened.entry)}>
          <details className="triage-commands">
            <summary>{t('triage.more')}</summary>
            <fieldset disabled={locked}>
              {row.entries.map((entry) => (
                <Destination
                  trail={trail}
                  key={entryKey(entry)}
                  entry={entry}
                  now={now}
                  manual={manual}
                  invoke={invoke}
                  open={open}
                  manage={manage}
                />
              ))}
            </fieldset>
          </details>
          <div className="triage-embedded">
            {renderReader(opened.entry.item, opened.displayed, opened.unavailable)}
          </div>
        </div>
      ) : (
        <div className="triage-detail">
          {row.repo && <small>{row.repo}</small>}
          <h2>{row.title}</h2>
          {show && <p>{t('triage.noTarget')}</p>}
          <fieldset disabled={locked}>
            {row.entries.map((entry) => (
              <Destination
                trail={trail}
                key={entryKey(entry)}
                entry={entry}
                now={now}
                manual={manual}
                invoke={invoke}
                open={open}
                manage={manage}
              />
            ))}
          </fieldset>
        </div>
      )}
    </section>
  )
}
