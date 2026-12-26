import type { PreferenceState, PreferenceRequest } from '../../shared/preferences'
import type { Language } from '../../shared/language'
import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { defaults } from '../../shared/preferences'

export async function readPreferences(): Promise<PreferenceState> {
  const result = await window.kiroku.preferences({ kind: 'read' })
  return result.status === 'ok' ? result.data : { revision: 0, values: defaults, problem: 'denied' }
}

export function usePreferences(initial: PreferenceState, system: Language) {
  const { i18n } = useTranslation()
  const [state, setState] = useState(initial)
  const [pending, preview] = useState(initial.values)
  const current = useRef(initial)
  const saving = useRef(0)
  function accept(update: PreferenceState) {
    if (update.revision < current.current.revision) return
    current.current = update
    setState(update)
    if (!saving.current) preview(update.values)
  }
  useEffect(() => window.kiroku.onPreferences(accept), [])
  useEffect(() => {
    document.documentElement.dataset.theme = pending.appearance
    void i18n.changeLanguage(pending.language === 'system' ? system : pending.language)
  }, [pending, system, i18n])
  async function change(request: PreferenceRequest) {
    saving.current++
    if (request.kind === 'set')
      preview((values) =>
        'language' in request
          ? { ...values, language: request.language }
          : { ...values, appearance: request.appearance },
      )
    const result = await window.kiroku.preferences(request)
    const update = result.status === 'ok' ? result.data : await readPreferences()
    saving.current--
    accept(update)
    if (!saving.current) preview(current.current.values)
  }
  return { state, pending, change }
}
