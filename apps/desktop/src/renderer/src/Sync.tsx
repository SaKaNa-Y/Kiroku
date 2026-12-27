import type { CollectionView } from '../../shared/bridge'
import type { SyncRequest, SyncState } from '../../shared/sync'
import { Button } from '@base-ui/react/button'
import { Popover } from '@base-ui/react/popover'
import { useEffect, useEffectEvent, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { SyncActivity } from './SyncActivity'
import { observeSync } from './sync-status'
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
  const { viewId } = view
  // A cancelled refresh can resume the same view after it missed a revocation.
  const scope = useMemo(() => ({ viewId, disabled }), [viewId, disabled])
  const [snapshot, setSnapshot] = useState<{ scope: typeof scope; data: SyncState }>()
  const state = snapshot?.scope === scope ? snapshot.data : undefined
  const [failed, setFailed] = useState(false)
  const [busy, setBusy] = useState(false)
  const [success, setSuccess] = useState(false)
  const observer = useRef<ReturnType<typeof observeSync>>(undefined)
  const changed = useRef<number | null | undefined>(undefined)
  const manual = useRef<number | null | undefined>(undefined)
  const timer = useRef<number>(undefined)
  const running = state?.stage === 'checking' || state?.stage === 'saving'

  const publish = useEffectEvent(
    (source: typeof scope, next: SyncState | undefined, action: SyncRequest['action']) => {
      if (disabled || source !== scope) return
      setBusy(false)
      if (!next) {
        setFailed(true)
        setSnapshot(undefined)
        setSuccess(false)
        return
      }
      setFailed(false)
      setSnapshot({ scope, data: next })
      if (
        action !== 'configure' &&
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
        action !== 'configure' &&
        changed.current !== undefined &&
        updated !== undefined &&
        updated !== changed.current
      changed.current = updated ?? null
      if (reload) refresh()
    },
  )

  useEffect(() => {
    if (scope.disabled) return
    const current = observeSync(window.kiroku, scope.viewId, (next, action) =>
      publish(scope, next, action),
    )
    observer.current = current
    return () => {
      observer.current = undefined
      current.close()
    }
  }, [scope])
  useEffect(() => {
    if (!failed) return
    const retry = () => void observer.current?.read()
    window.addEventListener('focus', retry)
    return () => window.removeEventListener('focus', retry)
  }, [failed])
  useEffect(() => () => window.clearTimeout(timer.current), [])

  async function request(input: SyncRequest) {
    const current = observer.current
    if (!current || busy) return
    setBusy(true)
    setSuccess(false)
    await current.request(input)
  }

  function show(value: boolean) {
    setOpen(value)
    if (value && failed) void observer.current?.read()
  }

  function start() {
    show(true)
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
      <Popover.Root open={open} onOpenChange={show}>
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
              ) : open ? (
                <SyncActivity
                  key={JSON.stringify([
                    view.connectionId,
                    snapshot?.data.grants,
                    snapshot?.data.destination,
                    snapshot?.data.folder,
                  ])}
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
              ) : null}
            </Popover.Popup>
          </Popover.Positioner>
        </Popover.Portal>
      </Popover.Root>
    </div>
  )
}
