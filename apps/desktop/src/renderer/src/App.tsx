import type { Language } from '../../shared/language'
import { Radio } from '@base-ui/react/radio'
import { RadioGroup } from '@base-ui/react/radio-group'
import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import notebook from './notebook.svg'

type LanguageMode = 'system' | Language
type Appearance = 'system' | 'light' | 'dark'

export function App() {
  const { t, i18n } = useTranslation()
  const [mode, setMode] = useState<LanguageMode>('system')
  const selectedLanguage = useRef(mode)
  const [appearance, setAppearance] = useState<Appearance>('system')

  useEffect(() => {
    document.documentElement.lang = i18n.language
    document.title = t('title')
  }, [i18n.language, t])

  async function selectLanguage(value: LanguageMode) {
    selectedLanguage.current = value
    setMode(value)
    if (value === 'system') {
      const result = await window.kiroku.getSystemLanguage()
      if (selectedLanguage.current !== 'system') return
      await i18n.changeLanguage(result.ok ? result.data : 'en')
    } else {
      await i18n.changeLanguage(value)
    }
  }

  return (
    <main className="shell grid min-h-screen" data-theme={appearance}>
      <div className="art grid place-items-center" aria-hidden="true">
        <img src={notebook} alt="" draggable={false} />
      </div>
      <section className="panel self-center">
        <h1>{t('title')}</h1>
        <p className="intro">{t('intro')}</p>
        <div className="label flex items-baseline justify-between">
          <h2 id="language">{t('language')}</h2>
          <span className="resolved">
            {t('resolved', { language: i18n.language === 'en' ? t('english') : t('chinese') })}
          </span>
        </div>
        <RadioGroup<LanguageMode>
          aria-labelledby="language"
          value={mode}
          onValueChange={selectLanguage}
        >
          <Radio.Root value="system">{t('system')}</Radio.Root>
          <Radio.Root value="en" lang="en">
            {t('english')}
          </Radio.Root>
          <Radio.Root value="zh-Hans" lang="zh-Hans">
            {t('chinese')}
          </Radio.Root>
        </RadioGroup>
        <h2 className="label" id="appearance">
          {t('appearance')}
        </h2>
        <RadioGroup<Appearance>
          aria-labelledby="appearance"
          value={appearance}
          onValueChange={setAppearance}
        >
          <Radio.Root value="system">
            <span aria-hidden="true" className="i-lucide-monitor" />
            {t('system')}
          </Radio.Root>
          <Radio.Root value="light">
            <span aria-hidden="true" className="i-lucide-sun" />
            {t('light')}
          </Radio.Root>
          <Radio.Root value="dark">
            <span aria-hidden="true" className="i-lucide-moon" />
            {t('dark')}
          </Radio.Root>
        </RadioGroup>
        <p className="note flex gap-2 items-center">
          <span aria-hidden="true" className="i-lucide-info shrink-0" />
          {t('note')}
        </p>
      </section>
    </main>
  )
}
