import { SettingsScope } from './GitHubSettings'
import { GitHubProvider } from './GitHubProvider'
import { InboxScope } from './inbox/Host'
import { GitHubWorkspace } from './GitHubWorkspace'
import type { PreferenceState } from '../../shared/preferences'
import { usePreferences } from './preferences'
import type { Language } from '../../shared/language'
import { Settings } from './Settings'
import { Radio } from '@base-ui/react/radio'
import { RadioGroup } from '@base-ui/react/radio-group'
import { Select } from '@base-ui/react/select'
import { useEffect, useState } from 'react'
import type { CollectionView } from '../../shared/bridge'
import { useTranslation } from 'react-i18next'
import { Workspace } from './Workspace'

type LanguageMode = 'system' | Language
type Appearance = 'system' | 'light' | 'dark'

export function App({
  systemLanguage,
  initial,
}: {
  systemLanguage: Language
  initial: PreferenceState
}) {
  const { t, i18n } = useTranslation()
  const [collection, setCollection] = useState<CollectionView>()
  const { state, pending, change } = usePreferences(initial, systemLanguage)
  const { language: mode, appearance } = pending
  const blocked = state.problem && state.problem !== 'write'
  useEffect(() => {
    document.documentElement.lang = i18n.language
    document.title = t('title')
  }, [i18n.language, t])
  const languages = {
    system: t('system') + ' · ' + (systemLanguage === 'en' ? t('english') : t('chinese')),
    en: t('english'),
    'zh-Hans': t('chinese'),
  }
  const controls = (prefix: string) => (
    <>
      <div className="caption" id={prefix + 'language'}>
        {t('language')}
      </div>
      <Select.Root<LanguageMode>
        disabled={blocked}
        items={languages}
        value={mode}
        onValueChange={(value) => {
          if (!value) return
          void change({ kind: 'set', language: value })
        }}
      >
        <Select.Trigger className="language" aria-labelledby={prefix + 'language'}>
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
      <div className="caption" id={prefix + 'appearance'}>
        {t('appearance')}
      </div>
      <RadioGroup<Appearance>
        className="themes"
        aria-labelledby={prefix + 'appearance'}
        value={appearance}
        disabled={blocked}
        onValueChange={(value) => void change({ kind: 'set', appearance: value })}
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
    </>
  )
  return (
    <main className="shell">
      <GitHubProvider>
        <GitHubWorkspace collection={collection} />
        <SettingsScope>
          <InboxScope collection={collection}>
            <Workspace onCollection={setCollection} firstUseControls={controls('first-')}>
              <Settings
                state={state}
                retry={() => change(state.retry ?? { kind: 'read' })}
                reset={() => void change({ kind: 'reset' })}
              >
                {controls('settings-')}
              </Settings>
            </Workspace>
          </InboxScope>
        </SettingsScope>
      </GitHubProvider>
    </main>
  )
}
