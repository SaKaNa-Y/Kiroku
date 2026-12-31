import { Button } from '@base-ui/react/button'
import { Popover } from '@base-ui/react/popover'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { ConnectionList, CollectionView } from '../../shared/bridge'
import './collections.css'

type Connection = ConnectionList['items'][number]

interface Props {
  view?: CollectionView
  connections: ConnectionList
  busy: boolean
  open: (id?: string, locate?: boolean) => void
  disconnect: (id: string, clearSource?: string) => void
}

export function CollectionMenu({ view, connections, busy, open, disconnect }: Props) {
  const { t } = useTranslation()
  const [visible, setVisible] = useState(false)
  const [manage, setManage] = useState(false)
  const [clear, setClear] = useState(false)
  const [target, setTarget] = useState<Connection>()
  function close() {
    setTarget(undefined)
    setManage(false)
    setVisible(false)
  }
  function choose(id?: string, locate = false) {
    close()
    open(id, locate)
  }
  const body = (
    <div
      className="collections"
      onKeyDown={(event) => {
        if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return
        const buttons = Array.from(
          event.currentTarget.querySelectorAll<HTMLButtonElement>('button:enabled'),
        )
        if (!buttons.length) return
        event.preventDefault()
        const index = buttons.indexOf(event.target as HTMLButtonElement)
        const next =
          event.key === 'ArrowDown' ? index + 1 : index <= 0 ? buttons.length - 1 : index - 1
        buttons[next % buttons.length].focus()
      }}
    >
      {target ? (
        <>
          <h2>{t('confirmDisconnect')}</h2>
          <p>{target.path}</p>
          <p>{t('keepFiles')}</p>
          <label className="clear-inbox">
            <input
              type="checkbox"
              checked={clear}
              disabled={busy}
              onChange={(event) => setClear(event.target.checked)}
            />
            {t('recordInbox.clear', { name: target.label })}
          </label>
          <button disabled={busy} onClick={() => setTarget(undefined)}>
            {t('cancel')}
          </button>
          <button
            disabled={busy}
            onClick={() => {
              close()
              disconnect(target.id, clear ? target.inboxScope : undefined)
            }}
          >
            {t('disconnect')}
          </button>
        </>
      ) : (
        <>
          <h2>{manage ? t('manageCollections') : t('collections')}</h2>
          <div className="connections">
            {connections.items.map((row) => {
              const current = view?.connectionId === row.id
              return (
                <div className="connection" key={row.id}>
                  <button aria-current={current} disabled={busy} onClick={() => choose(row.id)}>
                    <span aria-hidden="true" className="icon i-lucide-folder" />
                    <span>
                      {row.label}
                      <small>{row.path}</small>
                    </span>
                    {current && <span aria-hidden="true" className="icon i-lucide-check" />}
                  </button>
                  {manage && (
                    <div>
                      <button
                        disabled={busy}
                        aria-label={t('locate') + ' · ' + row.path}
                        onClick={() => choose(row.id, true)}
                      >
                        {t('locate')}
                      </button>
                      <button
                        disabled={busy}
                        aria-label={t('disconnect') + ' · ' + row.path}
                        onClick={() => {
                          setClear(false)
                          setTarget(row)
                        }}
                      >
                        {t('disconnect')}
                      </button>
                    </div>
                  )}
                </div>
              )
            })}
          </div>
          {view && !manage && (
            <button disabled={busy} onClick={() => choose()}>
              <span aria-hidden="true" className="icon i-lucide-folder-open" />
              {t('open')}…
            </button>
          )}
          <button disabled={busy} onClick={() => setManage(!manage)}>
            <span
              aria-hidden="true"
              className={manage ? 'icon i-lucide-arrow-left' : 'icon i-lucide-sliders-horizontal'}
            />
            {manage ? t('collections') : t('manageCollections')}
          </button>
        </>
      )}
    </div>
  )
  if (!view) return connections.items.length ? body : null
  const name = view.collection.label
  return (
    <Popover.Root open={visible} onOpenChange={(value) => (value ? setVisible(true) : close())}>
      <Popover.Trigger
        render={<Button />}
        className="collection-switch"
        disabled={busy}
        aria-label={t('switchCollection') + ' · ' + name}
      >
        <span aria-hidden="true" className="project-mark">
          {Array.from(name)[0]?.toUpperCase()}
        </span>
        <span>{name}</span>
        <span aria-hidden="true" className="icon i-lucide-chevron-down" />
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Positioner align="start" sideOffset={6}>
          <Popover.Popup className="collection-popup" aria-label={t('collections')}>
            {body}
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  )
}
