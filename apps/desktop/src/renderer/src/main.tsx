import '@fontsource-variable/geist'
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { I18nextProvider } from 'react-i18next'
import { readPreferences } from './preferences'
import { App } from './App'
import { createTranslations } from './i18n'
import 'virtual:uno.css'
import './style.css'

const language = await window.kiroku.getSystemLanguage()
const systemLanguage = language.ok ? language.data : 'en'
const initial = await readPreferences()
document.documentElement.dataset.theme = initial.values.appearance
const i18n = await createTranslations(
  initial.values.language === 'system' ? systemLanguage : initial.values.language,
)
const root = document.getElementById('root')!

createRoot(root).render(
  <StrictMode>
    <I18nextProvider i18n={i18n}>
      <App systemLanguage={systemLanguage} initial={initial} />
    </I18nextProvider>
  </StrictMode>,
)
