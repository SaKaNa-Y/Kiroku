import type { WebContents } from 'electron'
import type { Preferences } from './preferences'
import { preferenceChannel, preferenceChanged } from '../shared/preferences'
import { preferenceRequest } from './preferences'

export function registerPreferences(
  contents: WebContents,
  entry: string,
  preferences: Preferences,
) {
  contents.ipc.handle(preferenceChannel, async (event, ...args) => {
    const frame = event.senderFrame
    if (!frame || event.sender !== contents || frame !== contents.mainFrame || frame.url !== entry)
      return { status: 'error', error: { code: 'ACCESS_DENIED' } }
    const input = preferenceRequest.safeParse(args[0])
    if (!input.success || args.length !== 1)
      return { status: 'error', error: { code: 'INVALID_REQUEST' } }
    try {
      return { status: 'ok', data: await preferences.run(input.data) }
    } catch {
      return { status: 'error', error: { code: 'INTERNAL' } }
    }
  })
  const unsubscribe = preferences.subscribe((state) => {
    if (contents.isDestroyed()) return
    const frame = contents.mainFrame
    if (!frame.detached && frame.url === entry) frame.send(preferenceChanged, state)
  })
  contents.once('destroyed', unsubscribe)
}
