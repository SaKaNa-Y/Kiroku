import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { I18nextProvider } from 'react-i18next'
import { App } from './App'
import { createTranslations } from './i18n'
import 'virtual:uno.css'
import './style.css'

const language = await window.kiroku.getSystemLanguage()
const i18n = await createTranslations(language.ok ? language.data : 'en')
const root = document.getElementById('root')!

createRoot(root).render(
  <StrictMode>
    <I18nextProvider i18n={i18n}>
      <App />
    </I18nextProvider>
  </StrictMode>,
)
