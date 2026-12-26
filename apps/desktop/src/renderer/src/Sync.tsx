import type { CollectionView } from '../../shared/bridge'
import type { SyncRequest, SyncState } from '../../shared/sync'
import { Button } from '@base-ui/react/button'
import { Popover } from '@base-ui/react/popover'
import { useEffect, useEffectEvent, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { SyncActivity } from './SyncActivity'
import './sync.css'

interface Props {
  view: CollectionView
  disabled: boolean
  refresh: () => void
  navigate: (project: string, uuid: string) => void
}

export default function Sync({ view, disabled, refresh, navigate }: Props) {
  const { t } = useTranslation()
  const [open, setOpen] = useState(false)
  const [state, setState] = useState<SyncState>()
  const [failed, setFailed] = useState(false)
  const [busy, setBusy] = useState(false)
  const [success, setSuccess] = useState(false)
  const serial = useRef(0)
  const mutation = useRef(false)
  const polling = useRef(false)
  const changed = useRef<number | null | undefined>(undefined)
  const manual = useRef<number | null | undefined>(undefined)
  const timer = useRef<number>(undefined)
  const { viewId } = view
  const running = state?.stage === 'checking' || state?.stage === 'saving'

  async function request(input: SyncRequest) {
    const status = input.action === 'status'
    if (mutation.current || (status && polling.current)) return
    const id = ++serial.current
    if (status) polling.current = true
    else {
      mutation.current = true
      setBusy(true)
      setSuccess(false)
    }
    try {
      const result = await window.kiroku.sync(input)
      if (id !== serial.current) return
      if (result.status === 'error') {
        setFailed(true)
        setState(undefined)
        return
      }
      const next = result.data
      setFailed(false)
      setState(next)
      if (
        input.action !== 'configure' &&
        manual.current !== undefined &&
        next.latestManual &&
        next.latestManual.at !== manual.current &&
        next.stage === 'idle' &&
        !next.problems?.length
      ) {
        window.clearTimeout(timer.current)
        setSuccess(true)
        timer.current = window.setTimeout(() => setSuccess(false), 1800)
      }
      manual.current = next.latestManual?.at ?? null
      const updated = next.latestChange?.at
      const reload =
        input.action !== 'configure' &&
        changed.current !== undefined &&
        updated !== undefined &&
        updated !== changed.current
      changed.current = updated ?? null
      if (reload) refresh()
    } catch {
      if (id === serial.current) {
        setFailed(true)
        setState(undefined)
      }
    } finally {
      if (status) polling.current = false
      else {
        mutation.current = false
        if (id === serial.current) setBusy(false)
      }
    }
  }

  const poll = useEffectEvent(() => request({ action: 'status', viewId }))
  const interval = running || open ? 1000 : state && state.grants.frequency !== 'off' ? 15000 : 0
  useEffect(() => {
    if (disabled) return
    void Promise.resolve().then(() => poll())
    if (!interval) return
    const watch = window.setInterval(() => void poll(), interval)
    return () => window.clearInterval(watch)
  }, [viewId, disabled, interval])
  useEffect(
    () => () => {
      serial.current++
      polling.current = false
      window.clearTimeout(timer.current)
    },
    [],
  )

  function start() {
    setOpen(true)
    if (!busy && state?.stage === 'idle' && state.pending === 0 && state.grants.read)
      void request({ action: 'start', viewId })
  }
  const label = running
    ? t(`sync.stage.${state.stage}`)
    : success
      ? t('sync.complete')
      : t('sync.start')
  return (
    <div className="sync-controls">
      <Button disabled={disabled} onClick={start} title={label} aria-label={label}>
        <span
          className={success ? 'icon i-lucide-check' : 'icon i-lucide-cloud'}
          aria-hidden="true"
        />
        <span role="status">{label}</span>
        {!!state?.reminders?.length && (
          <span className="sync-badge" aria-label={t('sync.followUp')}>
            {state.reminders.length}
          </span>
        )}
        {!!state?.pending && (
          <span className="sync-badge" aria-label={t('sync.pending', { total: state.pending })}>
            {state.pending}
          </span>
        )}
      </Button>
      <Popover.Root open={open} onOpenChange={setOpen}>
        <Popover.Trigger
          className="sync-arrow"
          aria-label={t('sync.activity')}
          title={t('sync.activity')}
          disabled={disabled}
        >
          <span aria-hidden="true" className="icon i-lucide-chevron-down" />
        </Popover.Trigger>
        <Popover.Portal>
          <Popover.Positioner align="end" sideOffset={8}>
            <Popover.Popup className="sync-popup">
              <header>
                <Popover.Title>{t('sync.activity')}</Popover.Title>
                <Popover.Close aria-label={t('close')}>
                  <span className="icon i-lucide-x" aria-hidden="true" />
                </Popover.Close>
              </header>
              {failed ? (
                <p role="alert">{t('sync.unavailable')}</p>
              ) : state ? (
                <SyncActivity
                  view={view}
                  state={state}
                  busy={busy || disabled}
                  save={(grants) => void request({ action: 'configure', viewId, grants })}
                  review={(action, preview) => void request({ action, viewId, preview })}
                  dismiss={(plan) => void request({ action: 'dismiss', viewId, plan })}
                  navigate={(project, uuid) => {
                    setOpen(false)
                    navigate(project, uuid)
                  }}
                  archive={() => void request({ action: 'archive', viewId })}
                  retry={() => void request({ action: 'retry', viewId })}
                />
              ) : (
                <p role="status">{t('sync.loading')}</p>
              )}
            </Popover.Popup>
          </Popover.Positioner>
        </Popover.Portal>
      </Popover.Root>
    </div>
  )
}
