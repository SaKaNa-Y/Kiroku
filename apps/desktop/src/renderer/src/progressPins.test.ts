import { afterEach, expect, it, vi } from 'vitest'
import { pinFor, readPins, savePin } from './progressPins'

afterEach(() => vi.unstubAllGlobals())

function setup() {
  const entries = new Map<string, string>()
  vi.stubGlobal('window', new EventTarget())
  vi.stubGlobal('localStorage', {
    key: (i: number) => [...entries.keys()][i],
    get length() {
      return entries.size
    },
    getItem: (key: string) => entries.get(key),
    setItem: (key: string, value: string) => entries.set(key, value),
    removeItem: (key: string) => entries.delete(key),
  })
  return entries
}

it('keeps each pin across source changes and only unpins a matching UUID', () => {
  const entries = setup()
  const pin = { uuid: 'first', projectId: 'calendar', number: '001' }
  savePin('a', pin, true)
  savePin('a', { ...pin, uuid: 'second', projectId: 'other' }, true)
  expect(readPins('b').pins.size).toBe(0)
  savePin('b', pin, true)
  savePin('a', pin, false)
  expect([...readPins('a').pins.keys()]).toEqual(['second'])
  expect(readPins('b').pins.get(pin.uuid)).toEqual(pin)
  entries.set([...entries.keys()][0], '{')
  expect(readPins('a').failed).toBe(true)
  expect(readPins('b').failed).toBe(false)
})

it('does not attach a pin to a missing or duplicate identity', () => {
  const row = {
    recordRef: 'r',
    number: '001',
    type: 'finding',
    lifecycle: 'active',
    assessment: 'unknown',
    decisionPending: false,
    reviewHold: false,
  } as const
  expect(pinFor(row, 'calendar')).toBeUndefined()
  expect(pinFor({ ...row, duplicateUuid: 'dupe' }, 'calendar')).toBeUndefined()
  expect(pinFor({ ...row, uuid: 'stable', lifecycle: 'archived' }, 'calendar')?.uuid).toBe('stable')
})
