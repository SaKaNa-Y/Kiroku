import type { RecordsSync } from './sync'
import { syncRequest } from '../shared/sync'
import type { Accounts } from './accounts'
import { accountRequest } from '../shared/accounts'
import { denyChecks, runChecks } from './checks'
import { denyReview, hasReviewDraft, runReview } from './review'
import { actionsInput } from '../shared/actions'
import { runActions, revokeActions } from './actions'
import { inboxInput } from '../shared/inbox'
import { denyInbox, runInbox } from './inbox'
import { runOffline } from './offline'
import { hidePreviews, isOfflineLocal, offlineInput } from '../shared/offline'
import { relatedInput } from '../shared/related'
import { runRelated } from './related'
import { reviewInput } from '../shared/review'
import { checksInput } from '../shared/checks'
import { workInput } from '../shared/github-work'
import { targetResolver, targetUrl } from '@kiroku/github-sync'
import type { WebContents, WebFrameMain } from 'electron'
import type { CommonError, ImportRequest, Requests, Result } from '../shared/bridge'
import type { Diagnostics } from './diagnostics'
import type { Calendar } from './calendar'
import type { Workspace } from './workspace'
import * as z from 'zod/mini'
import { channels } from '../shared/bridge'
import { getGitHubCliHint } from './github-cli'

const importRequest: z.ZodMiniType<ImportRequest> = z.strictObject({ importId: z.uuidv4() })

function fail(code: CommonError['code']): Result<never, CommonError> {
  return { status: 'error', error: { code } }
}

export function registerImports(
  contents: WebContents,
  entry: string,
  workspace: Workspace,
  choose: () => Promise<string | undefined>,
  confirm: (
    previous: string,
    next: string,
    language: 'en' | 'zh-Hans',
  ) => Promise<boolean> = async () => false,
  diagnostics?: Diagnostics,
  calendar?: Calendar,
  activated: () => Promise<boolean> = async () => false,
  accounts?: Accounts,
  openExternal?: (url: string) => Promise<void>,
  sync?: RecordsSync,
  foreground: () => boolean = () => false,
  online: () => boolean = () => true,
) {
  function handle<K extends keyof Requests>(
    name: K,
    request: z.ZodMiniType<Parameters<Requests[K]>[0]>,
    run: (input: Parameters<Requests[K]>[0], frame: WebFrameMain) => ReturnType<Requests[K]>,
  ) {
    contents.ipc.handle(channels[name], async (event, ...args) => {
      try {
        const frame = event.senderFrame
        if (
          !frame ||
          event.sender !== contents ||
          frame !== contents.mainFrame ||
          frame.url !== entry
        )
          return fail('ACCESS_DENIED')
        const input = request.safeParse(args[0])
        if (!input.success || args.length !== 1) return fail('INVALID_REQUEST')
        const result = await run(input.data, frame)
        diagnostics?.observe(name, result)
        return result
      } catch {
        diagnostics?.observe(name, fail('INTERNAL'))
        return fail('INTERNAL')
      }
    })
  }
  handle(
    'openTokenForm',
    z.strictObject({ type: z.enum(['classic', 'fine-grained']) }),
    async ({ type }, frame) => {
      if (
        !openExternal ||
        !(await activated()) ||
        frame.detached ||
        frame !== contents.mainFrame ||
        frame.url !== entry
      )
        return fail('ACCESS_DENIED')
      // Only the main process chooses the destination. Never append the submitted token.
      await openExternal(
        type === 'classic'
          ? 'https://github.com/settings/tokens/new?description=Kiroku'
          : 'https://github.com/settings/personal-access-tokens/new?name=Kiroku&issues=read&pull_requests=read',
      )
      return { status: 'ok' as const, data: null }
    },
  )
  if (sync) {
    const unsubscribe = sync.subscribe((connection) => {
      const view = workspace.current?.view
      if (!view || view.connectionId !== connection || contents.isDestroyed()) return
      const frame = contents.mainFrame
      if (!frame.detached && frame.url === entry)
        frame.send(channels.syncChanged, { viewId: view.viewId })
    })
    contents.once('destroyed', unsubscribe)
  }
  handle('sync', syncRequest, async (request, frame) => {
    const active = workspace.current
    const current = () =>
      workspace.current === active &&
      !contents.isDestroyed() &&
      !frame.detached &&
      frame === contents.mainFrame &&
      frame.url === entry
    if (
      !sync ||
      !active ||
      active.view.viewId !== request.viewId ||
      (request.action !== 'status' && !(await activated())) ||
      !current()
    )
      return fail('ACCESS_DENIED')
    try {
      const data = await sync.request(active, request, current)
      return current() ? { status: 'ok' as const, data } : fail('ACCESS_DENIED')
    } catch (error) {
      if (!current()) return fail('ACCESS_DENIED')
      if (error instanceof Error) {
        if (error.message === 'invalid-preview') return fail('INVALID_REQUEST')
        if (['access-changed', 'sign-in', 'exposure'].includes(error.message))
          return fail('ACCESS_DENIED')
      }
      throw error
    }
  })
  // Only this exact frame and account can reuse an open reader. Rotation
  // retires the old lifetime even when GitHub keeps the account identity.
  let githubFrame: { frame: WebFrameMain; version: string; controller: AbortController } | undefined
  function endSession() {
    githubFrame?.controller.abort()
    githubFrame = undefined
  }
  // Never rely on the renderer's correlation token for main-process ordering.
  let readOrder = 0
  async function session(
    frame: WebFrameMain,
    version: string,
    gesture = false,
    started?: number,
    library?: 'local' | 'network',
  ) {
    const order = ++readOrder
    const current = () =>
      !contents.isDestroyed() &&
      !frame.detached &&
      frame === contents.mainFrame &&
      frame.url === entry
    if (!accounts || (gesture && !(await activated())) || !current()) return
    if (githubFrame && (githubFrame.frame !== frame || githubFrame.version !== version)) return
    const active = (githubFrame ??= { frame, version, controller: new AbortController() })
    const result =
      library === 'local'
        ? await accounts.localSession(version, active.controller.signal, current)
        : await accounts.session(version, active.controller.signal, current)
    if (!result && githubFrame === active) endSession()
    if (!result) return
    result.readOrder = order
    result.denied = (scope) => {
      const linkOrder = started === undefined ? undefined : order
      if (!library) accounts.lockOffline(version, scope)
      accounts.notifyLibraryDenied(version, [scope])
      denyInbox(result.lifetime, scope)
      revokeActions(result.lifetime, scope, linkOrder)
      denyReview(result.lifetime, scope, linkOrder)
      void denyChecks(result.lifetime, scope, linkOrder)
      if (result.current()) frame.send(channels.githubAccessDenied, version, scope, started)
    }
    return result
  }
  if (accounts) {
    const offLibrary = accounts.onLibraryDenied((version, scopes) => {
      try {
        if (contents.isDestroyed()) return
        const frame = contents.mainFrame
        if (!frame.detached && frame.url === entry)
          frame.send(channels.libraryDenied, version, scopes)
      } catch {
        // A closing window must not prevent other windows from dropping a copy.
      }
    })
    contents.once('destroyed', offLibrary)
    const unsubscribe = accounts.onSessionEnded((version) => {
      if (githubFrame?.version === version) endSession()
      try {
        if (contents.isDestroyed()) return
        const frame = contents.mainFrame
        if (!frame.detached && frame.url === entry) frame.send(channels.githubSessionEnded, version)
      } catch {
        // A closing window must not interrupt credential retirement.
      }
    })
    contents.once('destroyed', unsubscribe)
  }
  handle('githubChecks', checksInput, async ({ version, request }, frame) => {
    const gesture =
      request.kind === 'browser' ||
      request.kind === 'actionsPage' ||
      request.kind === 'source' ||
      request.kind === 'open' ||
      request.kind === 'retry' ||
      (request.kind === 'advance' && !!request.approve) ||
      (request.kind === 'preference' && request.memoryOnly !== undefined)
    const active = await session(frame, version, gesture)
    if (!active) return fail('ACCESS_DENIED')
    const data = await runChecks(active, request, openExternal)
    return active.current() ? { status: 'ok' as const, data } : fail('ACCESS_DENIED')
  })
  handle('githubInbox', inboxInput, async ({ version, request }, frame) => {
    const gesture =
      !['status', 'more', 'refresh', 'inspect', 'unavailable'].includes(request.kind) &&
      !(request.kind === 'action' && (request.action === 'displayed' || request.action === 'check'))
    const requiresActivation =
      gesture &&
      !('ticket' in request && request.ticket) &&
      request.kind !== 'snooze' &&
      !(request.kind === 'action' && ['save', 'unsave', 'clear'].includes(request.action))
    const active = await session(frame, version, requiresActivation)
    if (!active) return fail('ACCESS_DENIED')
    active.foreground = foreground
    active.hasDraft = (thread) =>
      thread.number ? hasReviewDraft(active, thread.repo, thread.number) : Promise.resolve(false)
    const data = await runInbox(active, request)
    return active.current() ? { status: 'ok' as const, data } : fail('ACCESS_DENIED')
  })
  handle('githubActions', actionsInput, async ({ version, request }, frame) => {
    const active = await session(frame, version, request.kind !== 'cancel')
    if (!active) return fail('ACCESS_DENIED')
    const data = await runActions(active, request)
    return active.current() ? { status: 'ok' as const, data } : fail('ACCESS_DENIED')
  })
  handle('githubReview', reviewInput, async ({ version, request }, frame) => {
    const active = await session(
      frame,
      version,
      ['preview', 'confirm', 'checked'].includes(request.kind),
    )
    if (!active) return fail('ACCESS_DENIED')
    const data = await runReview(active, request)
    return active.current() ? { status: 'ok' as const, data } : fail('ACCESS_DENIED')
  })
  handle('githubOffline', offlineInput, async ({ version, request, disconnected }, frame) => {
    const gesture =
      request.kind !== 'list' &&
      request.kind !== 'seen' &&
      !(request.kind === 'check' && request.automatic)
    const local = isOfflineLocal(request)
    if (!local && (disconnected || !online()))
      return { status: 'ok' as const, data: { outcome: 'unavailable' as const } }
    const active = await session(frame, version, gesture, undefined, local ? 'local' : 'network')
    if (!active || !accounts) return fail('ACCESS_DENIED')
    active.offlineOnly ||= !!disconnected || !online()
    active.foreground = foreground
    active.identityMismatch = () => {
      if (!active.current()) return
      endSession()
      void accounts.rejectIdentity(version).catch(() => {})
    }
    const data = await runOffline(active, request)
    if (!active.current()) return fail('ACCESS_DENIED')
    // Connectivity can change while the OS vault is unlocking. Only an
    // explicit copy may cross this bridge after the connection goes away.
    if (data.list && (active.offlineOnly || !online())) data.list = hidePreviews(data.list)
    return { status: 'ok' as const, data }
  })
  handle('githubRelated', relatedInput, async ({ version, request, started }, frame) => {
    // After the user changes layers, the stack reader refreshes its read-only metadata.
    const active = await session(frame, version, false, started)
    if (!active) return fail('ACCESS_DENIED')
    const data = await runRelated(active, request)
    return active.current() ? { status: 'ok' as const, data } : fail('ACCESS_DENIED')
  })
  handle('githubWork', workInput, async ({ version, request, started }, frame) => {
    const order = ++readOrder
    const current = () =>
      !contents.isDestroyed() &&
      !frame.detached &&
      frame === contents.mainFrame &&
      frame.url === entry
    if (!accounts || !(await activated()) || !current()) return fail('ACCESS_DENIED')
    if (request.kind === 'browser') {
      const ref = targetResolver()(request.url)
      if (!openExternal || !ref || targetUrl(ref) !== request.url.toLowerCase())
        return fail('INVALID_REQUEST')
      const result = await accounts.run({ action: 'list' })
      const owner = result.kind === 'accounts' ? result.accounts[0] : undefined
      if (!owner || owner.version !== version || owner.state !== 'connected' || !current())
        return fail('ACCESS_DENIED')
      await openExternal(targetUrl(ref))
      return { status: 'ok' as const, data: { kind: 'opened' as const } }
    }
    const data = await accounts.readWork(version, request)
    if (
      data.kind === 'error' &&
      data.reason === 'inaccessible' &&
      data.denied &&
      githubFrame?.version === version
    ) {
      denyInbox(githubFrame.controller.signal, data.denied)
      // Other readers drop old summaries without superseding a newer read.
      if (current()) frame.send(channels.githubAccessDenied, version, data.denied, started)
      revokeActions(githubFrame.controller.signal, data.denied, order)
      denyReview(githubFrame.controller.signal, data.denied, order)
      await denyChecks(githubFrame.controller.signal, data.denied, order)
    }
    if (!current()) return fail('ACCESS_DENIED')
    return { status: 'ok' as const, data }
  })
  handle('githubAccounts', accountRequest, async (request, frame) => {
    if (!accounts) return fail('INTERNAL')
    if (
      request.action === 'remove' &&
      request.cleanup &&
      Object.values(request.cleanup).some(Boolean) &&
      !(await activated())
    )
      return fail('ACCESS_DENIED')
    if (request.action === 'open-profile') {
      if (!openExternal || !(await activated())) return fail('ACCESS_DENIED')
      const result = await accounts.run({ action: 'list' })
      const account = result.kind === 'accounts' ? result.accounts[0] : undefined
      if (
        !account ||
        account.version !== request.version ||
        // A paused account can retain a login that now belongs to someone else.
        account.state !== 'connected' ||
        frame.detached ||
        frame !== contents.mainFrame ||
        frame.url !== entry
      )
        return fail('ACCESS_DENIED')
      await openExternal('https://github.com/' + account.login)
      return { status: 'ok' as const, data: { kind: 'opened' as const } }
    }
    const data = await accounts.run(request)
    if (request.action !== 'list' && data.kind === 'accounts')
      sync?.accountChanged(data.accounts[0]?.version)
    return { status: 'ok' as const, data }
  })
  handle('getGitHubCliHint', z.strictObject({}), async () => ({
    status: 'ok' as const,
    data: await getGitHubCliHint(),
  }))
  handle(
    'calendarExample',
    z.strictObject({
      importId: z.uuidv4(),
      action: z.enum(['open', 'change', 'reconnect', 'fresh', 'create', 'reveal', 'back']),
    }),
    async ({ action, importId }, frame) => {
      if (!calendar || !(await activated()) || frame.detached || frame !== contents.mainFrame)
        return fail('ACCESS_DENIED')
      return calendar.run(action, importId, (update) => {
        if (!frame.detached) frame.send(channels.progress, update)
      })
    },
  )
  handle('listConnections', z.strictObject({}), async () => {
    if (!workspace.connections) return fail('INTERNAL')
    return { status: 'ok' as const, data: await workspace.connections.list() }
  })
  handle(
    'disconnectCollection',
    z.strictObject({ connectionId: z.uuidv4() }),
    async ({ connectionId }) => {
      const result = await workspace.disconnect(connectionId, () => sync?.suspend(connectionId))
      if (result.status === 'ok') sync?.disconnect(connectionId)
      return result
    },
  )
  handle(
    'resumeCollection',
    z.strictObject({
      connectionId: z.uuidv4(),
      importId: z.uuidv4(),
      locate: z.boolean(),
      language: z.enum(['en', 'zh-Hans']),
    }),
    ({ importId, ...request }, frame) =>
      workspace.open(
        importId,
        choose,
        (update) => {
          if (!frame.detached) frame.send(channels.progress, update)
        },
        { ...request, confirm: (previous, next) => confirm(previous, next, request.language) },
      ),
  )
  handle('openCollection', importRequest, ({ importId }, frame) =>
    workspace.open(importId, choose, (update) => {
      if (!frame.detached) frame.send(channels.progress, update)
    }),
  )
  handle(
    'refreshCollection',
    z.strictObject({
      importId: z.uuidv4(),
      viewId: z.uuidv4(),
      retryWatch: z.optional(z.literal(true)),
    }),
    ({ importId, viewId, retryWatch }, frame) =>
      workspace.refresh(
        importId,
        viewId,
        (update) => {
          if (!frame.detached) frame.send(channels.progress, update)
        },
        retryWatch,
      ),
  )
  handle('cancelImport', importRequest, async ({ importId }) => ({
    status: 'ok' as const,
    data: { accepted: workspace.cancel(importId) || (calendar?.cancel(importId) ?? false) },
  }))
  handle(
    'listRecords',
    z.strictObject({ viewId: z.uuidv4(), projectId: z.string(), work: z.optional(z.boolean()) }),
    (input) => workspace.listRecords(input),
  )
  handle('getRecord', z.strictObject({ viewId: z.uuidv4(), recordRef: z.uuidv4() }), (input) =>
    workspace.getRecord(input),
  )
  const scope = { viewId: z.uuidv4(), recordRef: z.uuidv4() }
  handle('revealEvidence', z.strictObject({ ...scope, fileId: z.uuidv4() }), (input) =>
    workspace.revealEvidence(input),
  )
  handle(
    'openWebLink',
    z.strictObject({
      ...scope,
      fileId: z.optional(z.uuidv4()),
      linkId: z.string().check(z.regex(/^[a-f0-9]{64}$/)),
    }),
    (input) => workspace.openWebLink(input),
  )
  handle(
    'openEvidence',
    z.strictObject({
      viewId: z.uuidv4(),
      recordRef: z.uuidv4(),
      target: z.discriminatedUnion('kind', [
        z.strictObject({ kind: z.literal('citation'), citationId: z.uuidv4() }),
        z.strictObject({
          kind: z.literal('file'),
          fileId: z.uuidv4(),
          atCitationId: z.optional(z.uuidv4()),
        }),
      ]),
    }),
    (input) => workspace.openEvidence(input),
  )
  const reset = () => {
    endSession()
    calendar?.reset()
    workspace.reset()
  }
  contents.on('did-start-navigation', (event) => {
    if (event.isMainFrame && !event.isSameDocument) reset()
  })
  contents.on('render-process-gone', reset)
  contents.once('destroyed', reset)
}
