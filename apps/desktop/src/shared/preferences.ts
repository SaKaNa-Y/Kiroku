import type { CommonError, Result } from './bridge'
import type { Language } from './language'

export interface Preferences {
  language: Language | 'system'
  appearance: 'system' | 'light' | 'dark'
}

export const defaults: Preferences = { language: 'system', appearance: 'system' }
type PreferenceProblem = 'damaged' | 'denied' | 'newer' | 'write' | 'repair'
export interface PreferenceState {
  revision: number
  values: Preferences
  problem?: PreferenceProblem
  retry?: PreferenceUpdate
}
type PreferenceUpdate =
  | { kind: 'reset' }
  | { kind: 'retryRepair' }
  | { kind: 'set'; language: Preferences['language'] }
  | { kind: 'set'; appearance: Preferences['appearance'] }
export type PreferenceRequest = { kind: 'read' } | PreferenceUpdate

export const preferenceChannel = 'kiroku:preferences'
export const preferenceChanged = 'kiroku:preferences-changed'
export interface PreferenceBridge {
  preferences: (request: PreferenceRequest) => Promise<Result<PreferenceState, CommonError>>
  onPreferences: (listener: (state: PreferenceState) => void) => () => void
}
