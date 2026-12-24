export type Language = 'en' | 'zh-Hans'

export function resolveLanguage(preferences: string[], locale: string): Language {
  for (const tag of [...preferences, locale]) {
    try {
      const candidate = new Intl.Locale(tag.replaceAll('_', '-'))
      if (candidate.language === 'en') return 'en'
      if (candidate.language === 'zh' && candidate.maximize().script === 'Hans') return 'zh-Hans'
    } catch {
      // A malformed preference must not hide the next supported language.
      continue
    }
  }
  return 'en'
}
