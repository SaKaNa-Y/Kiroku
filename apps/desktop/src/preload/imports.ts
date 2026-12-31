import type { IpcRenderer, IpcRendererEvent } from 'electron'
import type { GitHubApi, ImportApi, ImportProgress, ReaderApi, Requests } from '../shared/bridge'
import { channels } from '../shared/bridge'

export function importBridge(
  ipc: Pick<IpcRenderer, 'invoke' | 'on' | 'removeListener'>,
): ImportApi & ReaderApi & GitHubApi & Pick<Requests, 'sync'> {
  let active: string | undefined

  async function invoke<K extends keyof Requests>(
    name: K,
    ...args: Parameters<Requests[K]>
  ): Promise<
    Awaited<ReturnType<Requests[K]>> | { status: 'error'; error: { code: 'IPC_FAILURE' } }
  > {
    try {
      return await ipc.invoke(channels[name], ...args)
    } catch {
      return { status: 'error', error: { code: 'IPC_FAILURE' } }
    }
  }

  async function run<T>(start: (importId: string) => Promise<T>) {
    if (active) return { status: 'error', error: { code: 'IMPORT_BUSY' } } as const
    active = globalThis.crypto.randomUUID()
    try {
      return await start(active)
    } finally {
      active = undefined
    }
  }

  return {
    sync: (...args) => invoke('sync', ...args),
    githubAccounts: (...args) => invoke('githubAccounts', ...args),
    githubChecks: (...args) => invoke('githubChecks', ...args),
    githubReview: (...args) => invoke('githubReview', ...args),
    githubInbox: (...args) => invoke('githubInbox', ...args),
    githubActions: (...args) => invoke('githubActions', ...args),
    githubOffline: (...args) => {
      if (globalThis.navigator && 'onLine' in navigator && navigator.onLine === false)
        args[0] = { ...args[0], disconnected: true }
      return invoke('githubOffline', ...args)
    },
    onLibraryDenied(listener) {
      const forward = (_event: IpcRendererEvent, ...args: Parameters<typeof listener>) =>
        listener(...args)
      ipc.on(channels.libraryDenied, forward)
      return () => ipc.removeListener(channels.libraryDenied, forward)
    },
    githubRelated: (...args) => invoke('githubRelated', ...args),
    githubWork: (...args) => invoke('githubWork', ...args),
    onGitHubAccessDenied(listener) {
      const forward = (_event: IpcRendererEvent, ...args: Parameters<typeof listener>) =>
        listener(...args)
      ipc.on(channels.githubAccessDenied, forward)
      return () => ipc.removeListener(channels.githubAccessDenied, forward)
    },
    onGitHubSessionEnded(listener) {
      const forward = (_event: IpcRendererEvent, version: string) => listener(version)
      ipc.on(channels.githubSessionEnded, forward)
      return () => ipc.removeListener(channels.githubSessionEnded, forward)
    },
    openTokenForm: (...args) => invoke('openTokenForm', ...args),
    async getGitHubCliHint(...args) {
      if (args.length !== 0) return { status: 'error', error: { code: 'INVALID_REQUEST' } }
      return invoke('getGitHubCliHint', {})
    },
    async calendarExample(...args) {
      if (args.length !== 1) return { status: 'error', error: { code: 'INVALID_REQUEST' } }
      return run((importId) => invoke('calendarExample', { ...args[0], importId }))
    },
    async listConnections(...args) {
      if (args.length !== 0) return { status: 'error', error: { code: 'INVALID_REQUEST' } }
      return invoke('listConnections', {})
    },
    disconnectCollection: (...args) => invoke('disconnectCollection', ...args),
    async resumeCollection(...args) {
      if (args.length !== 1) return { status: 'error', error: { code: 'INVALID_REQUEST' } }
      return run((importId) => invoke('resumeCollection', { ...args[0], importId }))
    },
    async openCollection(...args) {
      if (args.length !== 0) return { status: 'error', error: { code: 'INVALID_REQUEST' } }
      return run((importId) => invoke('openCollection', { importId }))
    },
    async refreshCollection(...args) {
      if (args.length !== 1) return { status: 'error', error: { code: 'INVALID_REQUEST' } }
      return run((importId) => invoke('refreshCollection', { ...args[0], importId }))
    },
    cancelImport: (...args) => invoke('cancelImport', ...args),
    listRecords: (...args) => invoke('listRecords', ...args),
    openEvidence: (...args) => invoke('openEvidence', ...args),
    revealEvidence: (...args) => invoke('revealEvidence', ...args),
    openWebLink: (...args) => invoke('openWebLink', ...args),
    getRecord: (...args) => invoke('getRecord', ...args),
    onCacheRebuilt(listener) {
      const forward = () => listener()
      ipc.on(channels.cacheRebuilt, forward)
      return () => {
        ipc.removeListener(channels.cacheRebuilt, forward)
      }
    },
    onSyncChanged(listener) {
      const forward = (_event: IpcRendererEvent, { viewId }: { viewId: string }) =>
        listener({ viewId })
      ipc.on(channels.syncChanged, forward)
      return () => {
        ipc.removeListener(channels.syncChanged, forward)
      }
    },
    onCollectionChanged(listener) {
      const forward = (_event: IpcRendererEvent, { viewId }: { viewId: string }) =>
        listener({ viewId })
      ipc.on(channels.changed, forward)
      return () => {
        ipc.removeListener(channels.changed, forward)
      }
    },
    onGitHubPower(listener) {
      const forward = (_event: IpcRendererEvent, sleeping: boolean) => listener(sleeping)
      ipc.on(channels.githubPower, forward)
      return () => {
        ipc.removeListener(channels.githubPower, forward)
      }
    },
    onWatchStatus(listener) {
      const forward = (
        _event: IpcRendererEvent,
        { viewId, failed }: { viewId: string; failed: boolean | 'revoked' },
      ) => listener({ viewId, failed })
      ipc.on(channels.watchStatus, forward)
      return () => {
        ipc.removeListener(channels.watchStatus, forward)
      }
    },
    onImportProgress(listener) {
      const forward = (_event: IpcRendererEvent, update: ImportProgress) => {
        if (active && update.importId === active) listener(update)
      }
      ipc.on(channels.progress, forward)
      return () => {
        ipc.removeListener(channels.progress, forward)
      }
    },
  }
}
