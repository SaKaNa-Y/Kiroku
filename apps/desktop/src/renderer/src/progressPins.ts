import type { RecordSummary } from '../../shared/bridge'
import { useEffect, useState } from 'react'

const changed = 'kiroku-pins-changed'

export type Pin = { uuid: string; projectId: string; number: string }

function prefix(source: string) {
  return 'kiroku.pin.v1.' + JSON.stringify(source) + ':'
}

// One entry per immutable identity. A move or a renumbering leaves its key alone.
// Never write record text, paths or the transient recordRef to personal storage.
export function savePin(source: string, pin: Pin, active: boolean) {
  const key = prefix(source) + pin.uuid
  if (active)
    localStorage.setItem(key, JSON.stringify({ projectId: pin.projectId, number: pin.number }))
  else localStorage.removeItem(key)
  window.dispatchEvent(new Event(changed))
}

export function readPins(source: string) {
  const start = prefix(source)
  const pins = new Map<string, Pin>()
  let failed = false
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i)
      if (!key?.startsWith(start)) continue
      const uuid = key.slice(start.length)
      try {
        const pin = JSON.parse(localStorage.getItem(key) ?? 'null')
        if (uuid && typeof pin?.number === 'string' && typeof pin?.projectId === 'string')
          pins.set(uuid, { uuid, projectId: pin.projectId, number: pin.number })
        else failed = true
      } catch {
        failed = true
      }
    }
  } catch {
    failed = true
  }
  return { pins, failed }
}

export function pinFor(record: RecordSummary, projectId: string): Pin | undefined {
  if (!record.uuid || record.duplicateUuid) return
  return { uuid: record.uuid, number: record.number, projectId }
}

export function usePins(source: string) {
  const [state, setState] = useState(() => ({ source, ...readPins(source) }))
  useEffect(() => {
    function update() {
      setState({ source, ...readPins(source) })
    }
    update()
    window.addEventListener('storage', update)
    window.addEventListener(changed, update)
    return () => {
      window.removeEventListener('storage', update)
      window.removeEventListener(changed, update)
    }
  }, [source])
  return state.source === source ? state : readPins(source)
}
