import type { Language } from '../../shared/language'
import { createInstance } from 'i18next'
import en from './locales/en.json'
import chinese from './locales/zh-Hans.json'

declare module 'i18next' {
  interface CustomTypeOptions {
    resources: { translation: typeof en }
  }
}

export async function createTranslations(language: Language) {
  const instance = createInstance()
  await instance.init({
    lng: language,
    fallbackLng: 'en',
    resources: {
      en: { translation: en },
      'zh-Hans': { translation: chinese },
    },
    interpolation: { escapeValue: false },
  })
  return instance
}
