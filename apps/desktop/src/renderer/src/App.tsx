import type { Language } from '../../shared/language'
import { Dialog } from '@base-ui/react/dialog'
import { Radio } from '@base-ui/react/radio'
import { RadioGroup } from '@base-ui/react/radio-group'
import { Select } from '@base-ui/react/select'
import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Workspace } from './Workspace'

type LanguageMode = 'system' | Language
type Appearance = 'system' | 'light' | 'dark'

export function App({ systemLanguage }: { systemLanguage: Language }) {
  const { t, i18n } = useTranslation()
  const [mode, setMode] = useState<LanguageMode>('system')
  const [appearance, setAppearance] = useState<Appearance>('system')

  useEffect(() => {
    document.documentElement.lang = i18n.language
    document.title = t('title')
  }, [i18n.language, t])
  useEffect(() => {
    document.documentElement.dataset.theme = appearance
  }, [appearance])

  const languages = {
    system: t('system') + ' · ' + (systemLanguage === 'en' ? t('english') : t('chinese')),
    en: t('english'),
    'zh-Hans': t('chinese'),
  }
  return (
    <main className="shell">
      <Workspace>
        <Dialog.Root>
          <Dialog.Trigger className="gear" aria-label={t('settings')} title={t('settings')}>
            <span aria-hidden="true" className="icon i-lucide-settings" />
          </Dialog.Trigger>
          <Dialog.Portal>
            <Dialog.Backdrop className="shade" />
            <Dialog.Popup className="popup preferences">
              <Dialog.Title>{t('settings')}</Dialog.Title>
              <Dialog.Close className="close" aria-label={t('close')}>
                <span aria-hidden="true" className="icon i-lucide-x" />
              </Dialog.Close>
              <div className="caption" id="language">
                {t('language')}
              </div>
              <Select.Root<LanguageMode>
                items={languages}
                value={mode}
                onValueChange={(value) => {
                  if (!value) return
                  setMode(value)
                  void i18n.changeLanguage(value === 'system' ? systemLanguage : value)
                }}
              >
                <Select.Trigger className="language" aria-labelledby="language">
                  <span className="icon i-lucide-languages" aria-hidden="true" />
                  <Select.Value />
                  <Select.Icon className="i-lucide-chevron-down" />
                </Select.Trigger>
                <Select.Portal>
                  <Select.Positioner
                    className="language-options"
                    sideOffset={4}
                    alignItemWithTrigger={false}
                  >
                    <Select.Popup>
                      {Object.entries(languages).map(([value, label]) => (
                        <Select.Item
                          className="option"
                          key={value}
                          value={value}
                          lang={value === 'system' ? undefined : value}
                        >
                          <Select.ItemText>{label}</Select.ItemText>
                          <Select.ItemIndicator className="i-lucide-check" />
                        </Select.Item>
                      ))}
                    </Select.Popup>
                  </Select.Positioner>
                </Select.Portal>
              </Select.Root>
              <div className="caption" id="appearance">
                {t('appearance')}
              </div>
              <RadioGroup<Appearance>
                className="themes"
                aria-labelledby="appearance"
                value={appearance}
                onValueChange={setAppearance}
              >
                {(['system', 'light', 'dark'] as const).map((value) => (
                  <Radio.Root key={value} value={value}>
                    <span aria-hidden="true" className={'sample ' + value}>
                      <span>Aa</span>
                    </span>
                    {value === 'system' ? t('system') : value === 'light' ? t('light') : t('dark')}
                  </Radio.Root>
                ))}
              </RadioGroup>
              <Dialog.Description>{t('note')}</Dialog.Description>
            </Dialog.Popup>
          </Dialog.Portal>
        </Dialog.Root>
      </Workspace>
    </main>
  )
}
