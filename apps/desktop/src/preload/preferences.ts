import type { IpcRenderer, IpcRendererEvent } from 'electron'
import type { PreferenceBridge, PreferenceState } from '../shared/preferences'
import { preferenceChannel, preferenceChanged } from '../shared/preferences'

export function preferenceBridge(
  ipc: Pick<IpcRenderer, 'invoke' | 'on' | 'removeListener'>,
): PreferenceBridge {
  return {
    async preferences(...args) {
      try {
        return await ipc.invoke(preferenceChannel, ...args)
      } catch {
        return { status: 'error', error: { code: 'IPC_FAILURE' } }
      }
    },
    onPreferences(listener) {
      const forward = (_event: IpcRendererEvent, state: PreferenceState) => listener(state)
      ipc.on(preferenceChanged, forward)
      return () => {
        ipc.removeListener(preferenceChanged, forward)
      }
    },
  }
}
