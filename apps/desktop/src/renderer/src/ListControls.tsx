import { useTranslation } from 'react-i18next'
import { fields, type Field, type ListState } from './recordList'
import { useState } from 'react'
export function ListControls({
  state,
  update,
}: {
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
        {(['type', 'sort', 'filters'] as const).map((k) => (
          <button
            key={k}
            aria-expanded={panel === k}
            onClick={() => setPanel(panel === k ? undefined : k)}
          >
            {t(`listUI.${k}`)}
            {k === 'filters' && count > 0 ? ' ' + count : ''}
          </button>
        ))}
      </div>
      {panel === 'sort' && (
        <div>
          {(['number', 'date', 'title'] as const).map((order) => (
            <button
              key={order}
              aria-pressed={order === state.order}
              onClick={() => update({ order })}
            >
              {t(`listUI.${order}`)}
            </button>
          ))}
          <button onClick={() => update({ descending: !state.descending })}>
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
