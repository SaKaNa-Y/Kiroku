import { useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { plan, type Plan, type Report } from './actions'
import { choices, entryKey, type Entry, type Row } from './model'

export type Invoke = (task: Plan) => void

export function useLabels() {
  const { t } = useTranslation()
  return {
    read: t('triage.read'),
    unread: t('triage.markUnread'),
    save: t('triage.save'),
    unsave: t('triage.unsave'),
    restore: t('triage.restore'),
    done: t('triage.done'),
    snooze: t('triage.snooze'),
    clear: t('triage.clear'),
    unsubscribe: t('triage.unsubscribe'),
    displayed: t('triage.read'),
  }
}

function summary(items: Entry[]) {
  const github = items.filter((entry) => entry.source === 'github').length
  return { github, records: items.length - github }
}

export function Bulk({
  rows,
  manual,
  extended,
  invoke,
  clear,
  extend,
}: {
  rows: Row[]
  manual: boolean
  extended: boolean
  invoke: Invoke
  clear: () => void
  extend?: () => void
}) {
  const { t } = useTranslation()
  const labels = useLabels()
  const items = rows.flatMap((row) => row.entries)
  function button(task: Plan, source?: string) {
    const { action, targets } = task
    if (!targets.length) return null
    return (
      <button key={action + (source ?? '')} onClick={() => invoke({ ...task, extended })}>
        {labels[action]}
        {source && ' · ' + source} ({action === 'save' ? task.rows : targets.length})
      </button>
    )
  }
  return (
    <section className="triage-bulk">
      <div className="triage-line">
        <strong>{t('triage.selected', { rows: rows.length, ...summary(items) })}</strong>
        <button onClick={clear}>{t('triage.clearSelection')}</button>
      </div>
      {extend && (
        <button className="triage-link" onClick={extend}>
          {t('triage.extend')}
        </button>
      )}
      <div className="triage-actions">
        {button(plan('read', rows, manual))}
        {button(plan('save', rows, manual))}
        {button(plan('done', rows, manual))}
      </div>
      <details>
        <summary>{t('triage.more')}</summary>
        <div className="triage-actions">
          {button(plan('snooze', rows, manual, 'github'), t('triage.github'))}
          {button(plan('snooze', rows, manual, 'records'), t('triage.records'))}
          {button(plan('unread', rows, manual, 'records'), t('triage.records'))}
          {button(plan('unsubscribe', rows, manual), t('triage.github'))}
          {button(plan('done', rows, manual, 'github'), t('triage.github'))}
          {button(plan('done', rows, manual, 'records'), t('triage.records'))}
          {button(plan('restore', rows, manual), t('triage.records'))}
          {button(plan('unsave', rows, manual))}
        </div>
      </details>
    </section>
  )
}

function Times({ task, run }: { task: Plan; run: Invoke }) {
  const { t, i18n } = useTranslation()
  const [date, setDate] = useState('')
  const [opened] = useState(Date.now)
  const clock = new Intl.DateTimeFormat(i18n.language, { dateStyle: 'medium', timeStyle: 'short' })
  const times = choices(opened)
  const until = new Date(date).getTime()
  return (
    <>
      <h3>
        {t('triage.snooze')} ({task.targets.length})
      </h3>
      <div className="triage-times">
        {(['hour', 'tomorrow', 'monday'] as const).map((label) => {
          const time = times[label]
          return (
            time && (
              <button key={label} onClick={() => run({ ...task, time })}>
                {t(`triage.${label}`)} <small>{clock.format(time.until)}</small>
              </button>
            )
          )
        })}
      </div>
      <form
        onSubmit={(event) => {
          event.preventDefault()
          if (until > Date.now()) run({ ...task, time: { until } })
        }}
      >
        <label>
          {t('triage.custom')}
          <input
            type="datetime-local"
            value={date}
            onChange={(event) => setDate(event.target.value)}
          />
        </label>
        <button disabled={!(until > opened)}>{t('triage.snooze')}</button>
      </form>
    </>
  )
}

export function Prompt({
  task,
  run,
  cancel,
  scope,
}: {
  task: Plan
  run: Invoke
  cancel: () => void
  scope: string
}) {
  const { t } = useTranslation()
  const unsubscribe = task.action === 'unsubscribe'
  const title = unsubscribe
    ? t('triage.confirmUnsubscribe', { value: task.targets.length })
    : t('triage.confirmDone', { rows: task.rows })
  return (
    <section className="triage-panel" aria-live="polite">
      {task.action === 'snooze' ? (
        <Times task={task} run={run} />
      ) : (
        <>
          <h3>{title}</h3>
          {unsubscribe ? (
            <>
              <p>{t('triage.stopUpdates')}</p>
              <ul>
                {task.targets.map((entry) => (
                  <li key={entryKey(entry)}>
                    {entry.item.repo} · {entry.item.title}
                  </li>
                ))}
              </ul>
            </>
          ) : (
            <>
              <p>{scope}</p>
              <p>{t('triage.confirmScope', summary(task.targets))}</p>
            </>
          )}
          <button className="triage-primary" onClick={() => run(task)}>
            {unsubscribe ? t('triage.unsubscribe') : t('triage.done')}
          </button>
        </>
      )}
      <button onClick={cancel}>{t('triage.cancel')}</button>
    </section>
  )
}

export function Result({
  report,
  active,
  retry,
  close,
  check,
}: {
  report: Report
  active: Entry[]
  retry: Invoke
  close: () => void
  check: () => void
}) {
  const { t } = useTranslation()
  const labels = useLabels()
  const live = new Set(active.map(entryKey))
  function item(entry: Entry, message: ReactNode) {
    if (!live.has(entryKey(entry))) return <li key={entryKey(entry)}>{t('triage.later')}</li>
    return (
      <li key={entryKey(entry)}>
        {t(`triage.${entry.source}`)} · {entry.item.repo} {entry.item.title} · {message}
      </li>
    )
  }
  const { succeeded, failed, unknown, plan: original } = report
  const retryable = failed.filter((entry) => live.has(entryKey(entry)))
  return (
    <section role="status" className="triage-panel">
      <strong>
        {labels[original.action]} ·{' '}
        {t('triage.result', {
          success: succeeded,
          failure: failed.length,
          unknown: unknown.length,
        })}
      </strong>
      <ul>
        {failed.map((entry) => item(entry, t('triage.failedItem')))}
        {unknown.map((entry) => item(entry, t('triage.unknown')))}
      </ul>
      {!!retryable.length && original.action !== 'displayed' && (
        <button
          onClick={() =>
            retry({
              ...original,
              targets: retryable,
              extended: false,
              advance: false,
            })
          }
        >
          {t('triage.failed')} ({retryable.length})
        </button>
      )}
      {!!unknown.length && <button onClick={check}>{t('triage.check')}</button>}
      <button onClick={close}>{t('triage.close')}</button>
    </section>
  )
}
