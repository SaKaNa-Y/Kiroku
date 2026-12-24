import { expect, it } from 'vitest'
import { createTranslations } from './i18n'

it('falls back to English for an unavailable message without changing the selected language', async () => {
  const i18n = await createTranslations('zh-Hans')
  expect(i18n.t('language')).toBe('语言')
  i18n.removeResourceBundle('zh-Hans', 'translation')
  expect(i18n.t('language')).toBe('Language')
  expect(i18n.language).toBe('zh-Hans')
})
