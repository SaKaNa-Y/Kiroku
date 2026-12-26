import type { CollectionView, RecordSummary } from '../../shared/bridge'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { type Pin, pinFor, savePin, usePins } from './progressPins'

function TogglePin({ source, pin, active }: { source: string; pin?: Pin; active: boolean }) {
  const { t } = useTranslation()
  const [failed, setFailed] = useState(false)
  const label = !pin
    ? t('progressTable.ambiguous')
    : active
      ? t('progressTable.unpin')
      : t('progressTable.pin')
  return (
    <>
      <button
        type="button"
        aria-label={label}
        title={label}
        disabled={!pin}
        onClick={() => {
          if (!pin) return
          try {
            savePin(source, pin, !active)
            setFailed(false)
          } catch {
            setFailed(true)
          }
        }}
      >
        <span
          aria-hidden="true"
          className={active ? 'icon i-lucide-pin-off' : 'icon i-lucide-pin'}
        />
      </button>
      {failed && <span role="alert">{t('progressTable.failed')}</span>}
    </>
  )
}

export function PinButton({
  view,
  record,
  projectId,
}: {
  view: CollectionView
  record: RecordSummary
  projectId: string
}) {
  const { t } = useTranslation()
  const source = view.collection.sourceId
  const { pins, failed } = usePins(source)
  const pin = pinFor(record, projectId)
  return (
    <>
      <TogglePin source={source} pin={pin} active={!!pin && pins.has(pin.uuid)} />
      {failed && <span role="alert">{t('progressTable.failed')}</span>}
    </>
  )
}
