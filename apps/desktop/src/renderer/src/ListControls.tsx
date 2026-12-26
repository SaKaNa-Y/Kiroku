import { useTranslation } from 'react-i18next'
import { fields, type Field, type ListState } from './recordList'
import { useState } from 'react'
export function ListControls({
  header,
  state,
  update,
}: {
  header: React.ReactNode
  state: ListState
  update: (patch: Partial<ListState>) => void
}) {
  const { t } = useTranslation()
  const [panel, setPanel] = useState<'type' | 'filters' | 'sort'>()
  const suspended = state.lifecycle === 'active'
  const extra = ['assessment', 'indicators', 'outcome'] as const
  function toggle(field: Field, value: string) {
    const list = state[field]
    update({ [field]: list.includes(value) ? list.filter((v) => v !== value) : [...list, value] })
  }
  function label(field: Field, value: string) {
    if (field === 'indicators') return t(value as (typeof fields.indicators)[number])
    if (field === 'type') return t(`kind.${value as (typeof fields.type)[number]}`)
    if (field === 'outcome') return t(`outcome.${value as (typeof fields.outcome)[number]}`)
    return t(`assessment.${value as (typeof fields.assessment)[number]}`)
  }
  function options(field: Field) {
    return (
      <fieldset key={field}>
        <legend>{t(`listUI.${field}`)}</legend>
        {fields[field].map((v) => (
          <label key={v}>
            <input
              type="checkbox"
              checked={state[field].includes(v)}
              disabled={field === 'outcome' && suspended && !state.outcome.includes(v)}
              onChange={() => toggle(field, v)}
            />
            {label(field, v)}
          </label>
        ))}
      </fieldset>
    )
  }
  const count = extra.filter((k) => state[k].length && !(k === 'outcome' && suspended)).length
  return (
    <div className="list-controls">
      <header>
        {header}{' '}
        {(['sort', 'filters'] as const).map((k) => (
          <button
            key={k}
            aria-label={t(`listUI.${k}`)}
            title={t(`listUI.${k}`)}
            aria-expanded={panel === k}
            onClick={() => setPanel(panel === k ? undefined : k)}
          >
            <span
              aria-hidden
              className={k === 'sort' ? 'icon i-lucide-arrow-up-down' : 'icon i-lucide-list-filter'}
            />
            {k === 'filters' && count > 0 ? ' ' + count : ''}
          </button>
        ))}
      </header>
      <input
        className="project-query"
        aria-label={t('projectQuery.search')}
        placeholder={t('projectQuery.search')}
        value={state.query}
        onChange={(e) => {
          const query = e.target.value
          if (!query.trim()) update({ ...state.before, query, before: undefined, relevance: false })
          else if (!state.query.trim())
            update({
              query,
              before: { order: state.order, descending: state.descending },
              relevance: true,
            })
          else update({ query })
        }}
      />
      <div>
        <select
          aria-label={t('listUI.lifecycle')}
          value={state.lifecycle}
          onChange={(e) => update({ lifecycle: e.target.value as ListState['lifecycle'] })}
        >
          {(['active', 'archived', 'all'] as const).map((k) => (
            <option key={k} value={k}>
              {t(`listUI.${k}`)}
            </option>
          ))}
        </select>
        <button
          aria-expanded={panel === 'type'}
          onClick={() => setPanel(panel === 'type' ? undefined : 'type')}
        >
          {t('listUI.type')}
        </button>{' '}
      </div>
      {panel === 'sort' && (
        <div>
          {state.query.trim() && (
            <button
              aria-pressed={state.relevance}
              onClick={() => update({ ...state.before, relevance: true })}
            >
              {t('projectQuery.relevance')}
            </button>
          )}
          {(['number', 'date', 'title'] as const).map((order) => (
            <button
              key={order}
              aria-pressed={!state.relevance && order === state.order}
              onClick={() => update({ order, relevance: false })}
            >
              {t(`listUI.${order}`)}
            </button>
          ))}
          <button onClick={() => update({ relevance: false, descending: !state.descending })}>
            {state.descending ? t('listUI.desc') : t('listUI.asc')}
          </button>
        </div>
      )}
      {panel === 'type' && options('type')}
      {panel === 'filters' && extra.map(options)}
      {suspended && state.outcome.length > 0 && <p>{t('listUI.noOutcome')}</p>}
      <div>
        {(['type', ...extra] as const).flatMap((k) =>
          state[k].map((v) => (
            <button key={k + v} onClick={() => toggle(k, v)}>
              {k === 'outcome' && suspended && t('listUI.inactive') + ' '}
              {label(k, v)} ×
            </button>
          )),
        )}
        {extra.some((k) => state[k].length > 0) && (
          <button onClick={() => update({ assessment: [], indicators: [], outcome: [] })}>
            {t('listUI.clear')}
          </button>
        )}
      </div>
    </div>
  )
}
