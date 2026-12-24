import type { Language } from './language'

export const languageChannel = 'kiroku:system-language'

export type LanguageResult = { ok: true; data: Language } | { ok: false; error: 'invalid-request' }

export interface DesktopBridge {
  getSystemLanguage: () => Promise<LanguageResult>
}
