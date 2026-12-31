import { useTranslation } from 'react-i18next'
import type { CheckState } from '../../../shared/checks'
import type { Issue } from './model'

export function useLabels() {
  const { t } = useTranslation()
  const status = {
    failed: t('workState.failure'),
    running: t('workState.pending'),
    passed: t('workState.passed'),
    skipped: t('ciReader.skipped'),
    cancelled: t('ciReader.cancelled'),
    unknown: t('workState.unconfirmed'),
    none: t('workState.noChecks'),
    omitted: t('ciReader.omitted'),
  } satisfies Record<CheckState | 'none' | 'omitted', string>
  const errors = {
    access: t('ciReader.denied'),
    account: t('ciReader.account'),
    limited: t('ciReader.limited'),
    unavailable: t('ciReader.unavailable'),
    expired: t('ciReader.expired'),
    busy: t('ciReader.busy'),
    source: t('ciReader.invalidSource'),
  } satisfies Record<Issue, string>
  return { t, status, errors }
}
