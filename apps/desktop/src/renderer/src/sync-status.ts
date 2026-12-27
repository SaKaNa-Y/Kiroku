import { QueryClient } from '@tanstack/react-query'
import type { DesktopBridge } from '../../shared/bridge'
import type { SyncRequest, SyncState } from '../../shared/sync'

// Workspace remounts Sync when the account changes. Never reuse a cache across mounts.
export function observeSync(
  api: Pick<DesktopBridge, 'sync' | 'onSyncChanged'>,
  viewId: string,
  publish: (state: SyncState | undefined, action: SyncRequest['action']) => void,
) {
  const client = new QueryClient()
  const queryKey = ['sync', viewId]
  let closed = false
  let reading = false
  let dirty = false
  let mutating = false
  let commandVersion = 0

  async function read() {
    if (closed) return
    if (reading || mutating) {
      dirty = true
      return
    }
    reading = true
    do {
      dirty = false
      const version = commandVersion
      void client.invalidateQueries({ queryKey, exact: true })
      const state = await client
        .fetchQuery({
          queryKey,
          staleTime: Infinity,
          networkMode: 'always',
          retry: false,
          queryFn: async () => {
            const result = await api.sync({ action: 'status', viewId })
            if (result.status === 'error') throw new Error(result.error.code)
            return result.data
          },
        })
        .catch(() => undefined)
      // Hide a denied read immediately unless a newer command superseded it.
      if (!closed && version === commandVersion && (!dirty || !state)) publish(state, 'status')
    } while (!closed && !mutating && dirty)
    reading = false
  }

  const unsubscribe = api.onSyncChanged((notice) => {
    if (notice.viewId === viewId) void read()
  })
  void read()

  return {
    read,
    async request(input: SyncRequest) {
      if (closed || mutating || input.viewId !== viewId) return
      mutating = true
      commandVersion++
      if (reading) dirty = true
      try {
        const result = await api.sync(input).catch(() => undefined)
        if (!closed) publish(result?.status === 'ok' ? result.data : undefined, input.action)
      } finally {
        mutating = false
        if (dirty && !reading) void read()
      }
    },
    close() {
      closed = true
      unsubscribe()
      client.clear()
    },
  }
}

export async function readPreview(
  api: Pick<DesktopBridge, 'sync'>,
  viewId: string,
  previewId: string,
) {
  const result = await api.sync({ action: 'status', viewId, previewId })
  if (result.status === 'error') throw new Error(result.error.code)
  const { grants, preview } = result.data
  if (!grants.read || !grants.managed || !grants.write || preview?.id !== previewId)
    throw new Error('ACCESS_DENIED')
  return preview.changes
}
