import { markTutorial, tutorialStatus, lastPage, rememberPage, type WorkPage } from './workPage'
import { GitHubShortcut, SettingsScope } from './GitHubSettings'
import { InboxButton, InboxNavigation } from './inbox/button'
import { storageKey } from './inbox/records/history'
import { GitHubWorkButton } from './GitHubWorkspace'
import { GitHubSignIn } from './GitHubSignIn'
import { useGitHub } from './GitHubProvider'
import { LayoutContext, useReaderLayout } from './ReaderLayout'
import type { ReactNode } from 'react'
import type {
  ExampleAction,
  ExamplePrompt,
  CollectionView,
  ConnectionList,
  ImportProgress,
  ImportReport,
  OpenResult,
  RefreshResult,
} from '../../shared/bridge'
import { isReferenceReason } from '../../shared/bridge'
import { useContext, useEffectEvent, useEffect, useRef, useState, useLayoutEffect } from 'react'
import { useTranslation } from 'react-i18next'
import { Button } from '@base-ui/react/button'
import { Dialog } from '@base-ui/react/dialog'
import { CollectionMenu } from './CollectionMenu'
import Refresh from './Refresh'
import Sync from './Sync'
import { ProjectRoutes } from './ProjectRoutes'
import { ExampleDialog } from './ExampleDialog'
import { Wave } from './Wave'

function Diagnostics({ report }: { report: ImportReport }) {
  const { t } = useTranslation()
  if (!report.diagnostics.length) return null
  return (
    <ul className="diagnostics">
      {report.diagnostics.map(
        (
          {
            code,
            file,
            projectId,
            line,
            field,
            reason,
            reference,
            declaredVersion,
            supportedVersion,
          },
          index,
        ) => (
          <li key={index}>
            <small>
              {[line ? `${file}:${line}` : file, projectId, field, reference ? undefined : reason]
                .filter(Boolean)
                .join(' · ')}
            </small>
            <p>
              {reference && isReferenceReason(reason)
                ? t(`reference.${reason}`, { reference })
                : t(`diagnostic.${code}`, { declaredVersion, supportedVersion })}
            </p>
          </li>
        ),
      )}
    </ul>
  )
}

function Report({ view }: { view: CollectionView }) {
  const { t } = useTranslation()
  const { report, projects, collection } = view
  const counts = report.counts!
  return (
    <section className="collection">
      <header>
        <p className="eyebrow">Records v{report.version}</p>
        <h2>{collection.label}</h2>
        <p className="source">{collection.sourceId}</p>
      </header>
      <dl className="totals">
        {Object.entries({
          findings: t('findings'),
          improvements: t('improvements'),
          explorations: t('explorations'),
          archive: t('archive'),
        }).map(([key, label]) => (
          <div key={key}>
            <dt>{label}</dt>
            <dd>{counts[key as keyof typeof counts]}</dd>
          </div>
        ))}
      </dl>
      <h3>
        {t('projects')} · {projects.length}
      </h3>
      {projects.length === 0 ? (
        <p className="source">{t('empty')}</p>
      ) : (
        <ul className="project-list">
          {projects.map(({ projectId, label, path }) => (
            <li key={projectId}>
              <span aria-hidden="true" className="i-lucide-folder" />
              <div>
                {label}
                <small>{path === label ? projectId : path}</small>
              </div>
            </li>
          ))}
        </ul>
      )}
      <Diagnostics report={report} />
      {report.ignored.length > 0 && (
        <details>
          <summary>
            {t('ignored')} · {report.ignored.length}
          </summary>
          {report.ignored.map(({ path, reason }) => (
            <p key={path}>
              {path} · {reason === 'not-primary' ? t('not-primary') : t('unknown-item')}
            </p>
          ))}
        </details>
      )}
    </section>
  )
}

export function Workspace({
  children,
  firstUseControls,
  onCollection,
}: {
  onCollection: (view?: CollectionView) => void
  children: ReactNode
  firstUseControls?: ReactNode
}) {
  const { t, i18n } = useTranslation()
  const layout = useReaderLayout()
  const { account, setAccount, ready } = useGitHub()
  const inbox = useContext(InboxNavigation)
  const [clearFailed, setClearFailed] = useState(false)
  const [signIn, showSignIn] = useState(false)
  const [tutorial, showTutorial] = useState(false)
  const [tip, showTip] = useState(false)
  const [connections, setConnections] = useState<ConnectionList>({
    items: [],
    cleanupPending: false,
  })
  const [prompt, setPrompt] = useState<ExamplePrompt>()
  const [disconnected, setDisconnected] = useState(false)
  const [unreadable, setUnreadable] = useState(false)
  const [uncertain, setUncertain] = useState(false)
  const [unsaved, setUnsaved] = useState<string>()
  const revision = useRef(0)
  const [destination, setDestination] = useState<WorkPage>()
  const touched = useRef(false)
  async function loadConnections(restore = false) {
    const current = ++revision.current
    const result = await window.kiroku.listConnections()
    if (current !== revision.current) return
    setUnreadable(result.status === 'error')
    if (result.status === 'ok') {
      setConnections(result.data)
      const page = restore ? lastPage() : undefined
      if (
        !touched.current &&
        page &&
        page.connection === result.data.last &&
        result.data.items.some((item) => item.id === page.connection)
      ) {
        void open(page.connection, false, undefined, page)
      }
      setUnsaved((id) => (result.data.items.some((item) => item.id === id) ? id : undefined))
    }
  }
  const initialize = useEffectEvent((restore: boolean) => loadConnections(restore))
  useEffect(() => {
    void Promise.resolve().then(() => initialize(true))
    return window.kiroku.onCacheRebuilt(() => {
      setDisconnected(false)
      void initialize(false)
    })
  }, [])
  const [view, setView] = useState<CollectionView>()
  const [error, setError] = useState<Extract<OpenResult, { status: 'error' }>['error']>()
  const [session, setSession] = useState(0)
  const [refreshing, setRefreshing] = useState(false)
  const [warning, setWarning] = useState<Extract<RefreshResult, { status: 'error' }>['error']>()
  const [success, setSuccess] = useState(false)
  const clearSuccess = useRef<number>(undefined)
  const [busy, setBusy] = useState(false)
  const [progress, setProgress] = useState<ImportProgress>()
  const [canceling, setCanceling] = useState(false)
  const [visibleImport, setVisibleImport] = useState<string>()
  const restoreFocus = useRef(false)
  const openButton = useRef<HTMLButtonElement>(null)
  useEffect(() => window.kiroku.onImportProgress(setProgress), [])
  const importId = progress?.importId
  useEffect(() => {
    if (!importId) return
    const timer = window.setTimeout(() => setVisibleImport(importId), 180)
    return () => window.clearTimeout(timer)
  }, [importId])
  useEffect(() => {
    if (!busy && restoreFocus.current) {
      restoreFocus.current = false
      if (document.activeElement === document.body) openButton.current?.focus()
    }
  }, [busy])

  useEffect(() => () => window.clearTimeout(clearSuccess.current), [])
  const [watch, setWatch] = useState<{ viewId: string; failed: boolean | 'revoked' }>()
  const revoked = watch?.viewId === view?.viewId && watch?.failed === 'revoked'
  const unavailable =
    revoked ||
    warning?.code === 'STALE_VIEW' ||
    warning?.code === 'IPC_FAILURE' ||
    (warning?.code === 'IMPORT_FAILED' &&
      warning.report.diagnostics.some(
        (d) => d.code === 'ROOT_UNAVAILABLE' || (d.code === 'SOURCE_CHANGED' && d.field === 'id'),
      ))
  useLayoutEffect(() => {
    onCollection(unavailable ? undefined : view)
  }, [view, unavailable, onCollection])
  const [automatic, setAutomatic] = useState(false)
  useEffect(() => window.kiroku.onWatchStatus(setWatch), [])
  useEffect(() =>
    window.kiroku.onCollectionChanged(({ viewId }) => {
      if (viewId === view?.viewId) void refreshView(true)
    }),
  )
  function refresh() {
    return refreshView(false)
  }
  async function refreshView(auto: boolean, retryWatch?: true) {
    if (!view || busy || unavailable) return
    window.clearTimeout(clearSuccess.current)
    setSuccess(false)
    setBusy(true)
    setAutomatic(auto)
    setRefreshing(true)
    if (!auto) setError(undefined)
    const result = await window.kiroku.refreshCollection({ viewId: view.viewId, retryWatch })
    if (result.status === 'ok') {
      setView(result.data)
      setWarning(undefined)
      if (!auto) {
        setSuccess(true)
        clearSuccess.current = window.setTimeout(() => setSuccess(false), 1500)
      }
    } else if (result.error.code !== 'IMPORT_CANCELED') setWarning(result.error)
    setBusy(false)
    setRefreshing(false)
    setCanceling(false)
    setProgress(undefined)
  }
  useEffect(() => {
    function shortcut(event: KeyboardEvent) {
      if (
        !view ||
        !event.metaKey ||
        event.altKey ||
        event.shiftKey ||
        event.key.toLowerCase() !== 'r'
      )
        return
      event.preventDefault()
      if (!event.repeat) void refresh()
    }
    window.addEventListener('keydown', shortcut)
    return () => window.removeEventListener('keydown', shortcut)
  })
  async function disconnect(id: string, clearSource?: string) {
    if (busy) return
    setBusy(true)
    setError(undefined)
    const result = await window.kiroku.disconnectCollection({ connectionId: id })
    if (result.status === 'error' && result.error.code === 'IMPORT_BUSY') {
      setError(result.error)
    } else {
      if (result.status === 'ok' && clearSource) {
        try {
          localStorage.removeItem(storageKey(clearSource))
          if (inbox?.local?.collection === clearSource) inbox.local.forget?.()
          setClearFailed(false)
        } catch {
          setClearFailed(true)
        }
      }
      if (view?.connectionId === id) {
        if (tutorial) markTutorial('finished')
        rememberPage()
        setView(undefined)
        setWarning(undefined)
      }
      setUncertain(result.status === 'error' && result.error.code !== 'SAVE_FAILED')
      setDisconnected(result.status === 'ok')
      setUnsaved(result.status === 'ok' ? undefined : id)
      await loadConnections()
    }
    setBusy(false)
  }
  async function open(id?: string, locate = false, example?: ExampleAction, page?: WorkPage) {
    touched.current = true
    if (busy) return
    setSuccess(false)
    setBusy(true)
    setError(undefined)
    if (example === 'open') markTutorial('started')
    const result = example
      ? await window.kiroku.calendarExample({ action: example })
      : id
        ? await window.kiroku.resumeCollection({
            connectionId: id,
            locate,
            language: i18n.language === 'zh-Hans' ? 'zh-Hans' : 'en',
          })
        : await window.kiroku.openCollection()
    if (result.status === 'prompt') {
      setProgress(undefined)
      setCanceling(false)
      setPrompt(result.data)
      setBusy(false)
      return
    }
    setPrompt(undefined)
    if (
      result.status === 'ok' ||
      (result.status === 'error' && result.error.code === 'IPC_FAILURE')
    )
      await loadConnections()
    if (result.status === 'ok') {
      inbox?.local?.dismissSummary?.()
      setDestination(page)
      if (!page) rememberPage(result.data.connectionId)
      const id = result.data.connectionId
      const history = tutorialStatus()
      const started = !!example && !!result.data.initialRecord
      if (started && id) markTutorial(id)
      const resumed =
        !!page &&
        !!id &&
        result.data.example === true &&
        (history === id || history === id + '-dismissed')
      showTutorial(started || resumed)
      showTip(started || (resumed && history === id))
      setView(result.data)
      setDisconnected(false)
      setSession((s) => s + 1)
      setWarning(undefined)
    } else if (result.status === 'error' && result.error.code !== 'IMPORT_CANCELED') {
      setError(result.error)
      if (result.error.code === 'IPC_FAILURE') setView(undefined)
    }
    restoreFocus.current = result.status !== 'ok'
    setBusy(false)
    setProgress(undefined)
    setCanceling(false)
  }

  function cancel() {
    if (!canceling) setCanceling(true)
  }

  useEffect(() => {
    if (canceling && importId) void window.kiroku.cancelImport({ importId })
  }, [canceling, importId])
  const importing = !refreshing && progress && visibleImport === progress.importId
  const menu = (
    <CollectionMenu
      connections={connections}
      view={view}
      busy={busy || !!unsaved}
      open={open}
      disconnect={disconnect}
    />
  )
  const summary = view?.inboxScope === inbox?.local?.collection ? inbox?.local?.summary : undefined
  const connectionProblem = clearFailed ? (
    <div className="connection-problem" role="alert">
      {t('recordInbox.clearFailed')}{' '}
      <button onClick={() => setClearFailed(false)}>{t('gh.dismiss')}</button>
    </div>
  ) : unsaved ? (
    <div className="connection-problem" role="alert">
      {uncertain ? t('disconnectUnknown') : t('disconnectFailed')}{' '}
      <button disabled={busy} onClick={() => disconnect(unsaved)}>
        {t('retryEvidence')}
      </button>
    </div>
  ) : unreadable ? (
    <div className="connection-problem" role="alert">
      {t('workspaceDamaged')}{' '}
      <button disabled={busy} onClick={() => loadConnections()}>
        {t('retryEvidence')}
      </button>
    </div>
  ) : connections.cleanupPending ? (
    <div className="connection-problem" role="status">
      {disconnected && t('disconnected')} {t('cleanupPending')}
    </div>
  ) : null
  const action = importing ? (
    <div className="progress">
      <span role="status">
        {progress.stage === 'parsing'
          ? t('parsing', { processed: progress.processed, total: progress.total })
          : progress.stage === 'scanning'
            ? t('scanning')
            : t('checking')}
      </span>
      <Button onClick={cancel} disabled={canceling}>
        {canceling ? t('canceling') : t('cancel')}
      </Button>
    </div>
  ) : view ? null : (
    <Button
      className="open"
      ref={openButton}
      onClick={() => open()}
      disabled={busy || !!unsaved}
      aria-label={t('open')}
      title={t('open')}
    >
      <span className="launch-icon" aria-hidden>
        <span className="icon i-lucide-folder-open" />
      </span>
      {t('open')}
      <span aria-hidden="true" className="icon i-lucide-arrow-right" />
    </Button>
  )

  const failure = error && (
    <div role="alert" className="problem">
      {error.code === 'IMPORT_FAILED' ? (
        <>
          <strong>
            {t('failed')} · {error.report.root}
          </strong>
          <Diagnostics report={error.report} />
        </>
      ) : error.code === 'SAVE_FAILED' ? (
        t('saveFailed')
      ) : error.code === 'BINDING_CHANGED' ? (
        t('bindingChanged')
      ) : error.code === 'ACCESS_DENIED' ? (
        t('accessDenied')
      ) : (
        t(error.code === 'IMPORT_BUSY' ? 'busy' : 'reopen')
      )}
      {view && <p>{t('retained')}</p>}
    </div>
  )

  if (!view && signIn)
    return (
      <section className="launch gh-welcome">
        <Wave />
        <GitHubSignIn
          saving={setBusy}
          close={() => showSignIn(false)}
          done={(next) => {
            setAccount(next)
            showSignIn(false)
            inbox?.open('inbox')
          }}
        />
      </section>
    )
  if (!view)
    return (
      <section className="launch first">
        <Wave />
        {children}
        <div className="brand">
          <div className="mark" aria-hidden="true">
            <i />
            <i />
            <i />
          </div>
          <h1>{t('title')}</h1>
          <p>{t('intro')}</p>
        </div>
        {connections.firstUse && !unreadable && !account && (
          <div className="inlinePrefs">{firstUseControls}</div>
        )}
        <div className="slot">
          {connectionProblem}
          {menu}
          {action}
          {ready &&
            !importing &&
            (account ? (
              <>
                <GitHubWorkButton
                  launch
                  onVisit={() => {
                    touched.current = true
                  }}
                />
                <InboxButton
                  launch
                  onVisit={() => {
                    touched.current = true
                  }}
                />
                <GitHubShortcut />
              </>
            ) : (
              <button
                className="open gh-launch"
                disabled={busy}
                onClick={() => {
                  touched.current = true
                  showSignIn(true)
                }}
              >
                <span className="launch-icon" aria-hidden>
                  <span className="icon i-lucide-github" />
                </span>
                {t('gh.connect')}
                <span className="icon i-lucide-arrow-right" aria-hidden />
              </button>
            ))}
          {!importing && !unreadable && (
            <button
              className="example"
              disabled={busy || !!unsaved}
              onClick={() => open(undefined, false, 'open')}
            >
              <span aria-hidden="true" className="icon i-lucide-calendar-days" />
              <span>
                <strong>
                  {t('exampleOpen')}
                  <span aria-hidden="true" className="icon i-lucide-arrow-right" />
                </strong>
                <small>{t('exampleNote')}</small>
              </span>
            </button>
          )}
          {prompt && !importing && (
            <ExampleDialog
              prompt={prompt}
              busy={busy}
              close={() => setPrompt(undefined)}
              run={(action) => open(undefined, false, action)}
            />
          )}
          {failure}
        </div>
      </section>
    )

  const warnings = view.report.diagnostics.length > 0
  return (
    <>
      <header className="toolbar">
        <div className="reader-tools" ref={layout.setBeforeMenu} />
        {tutorial && view.connectionId && (
          <button
            className="gh-exit"
            disabled={busy}
            onClick={() => view.connectionId && disconnect(view.connectionId)}
          >
            {t('gh.exit')}
          </button>
        )}
        {menu}
        {action}
        <Dialog.Root key={session}>
          <Dialog.Trigger className="report">
            {warnings ? (
              <span
                role="img"
                aria-label={t('warnings')}
                className="icon i-lucide-triangle-alert"
              />
            ) : (
              <span aria-hidden="true" className="icon i-lucide-clipboard-list" />
            )}
            {t('importReport')}
          </Dialog.Trigger>
          <Dialog.Portal>
            <Dialog.Backdrop className="shade" />
            <Dialog.Popup className="popup">
              <Dialog.Title>{t('importReport')}</Dialog.Title>
              <Dialog.Close aria-label={t('close')} className="close">
                <span aria-hidden="true" className="icon i-lucide-x" />
              </Dialog.Close>
              <Report view={view} />
            </Dialog.Popup>
          </Dialog.Portal>
        </Dialog.Root>
        <div className="reader-tools" ref={layout.setBeforeRefresh} />
        {!unavailable && <InboxButton />}
        <GitHubWorkButton />
        {!unavailable && (
          <Sync
            key={session + '/' + (account?.version ?? '') + '/' + account?.state}
            view={view}
            disabled={busy || !!unsaved}
            navigate={(project, record) => {
              if (!view.connectionId) return
              setDestination({ connection: view.connectionId, project, record })
              setSession((s) => s + 1)
            }}
            refresh={() => void refreshView(true)}
          />
        )}
        <Refresh
          failure={revoked && warning?.code !== 'IMPORT_FAILED' ? { code: 'STALE_VIEW' } : warning}
          unavailable={unavailable}
          diagnostics={warning?.code === 'IMPORT_FAILED' && <Diagnostics report={warning.report} />}
          disabled={busy}
          pending={
            refreshing &&
            (!automatic || (visibleImport !== undefined && visibleImport === importId))
          }
          watchFailed={!unavailable && watch?.viewId === view.viewId && watch.failed === true}
          retryWatch={() => void refreshView(true, true)}
          refresh={refresh}
          cancel={cancel}
          reopen={() => open(view.connectionId, true)}
          success={success}
          canceling={canceling}
          progress={visibleImport === importId ? progress : undefined}
        />
        {children}
      </header>
      {connectionProblem}
      {failure}
      {summary && (
        <aside className="inbox-baseline" role="status">
          <span>
            <strong>{t('recordInbox.baseline', { count: summary.total })}</strong>
            {t('recordInbox.reasons', {
              pending: summary.decisionPending,
              holds: summary.reviewHold,
              conflicts: summary.conflict,
            })}
          </span>
          {view.connectionId && (
            <button
              onClick={() => {
                if (!view.connectionId) return
                inbox?.local?.dismissSummary?.()
                setDestination({ connection: view.connectionId, dashboard: 'home' })
                setSession((s) => s + 1)
              }}
            >
              {t('recordInbox.onHome')}
            </button>
          )}
          <button onClick={inbox?.local?.dismissSummary} aria-label={t('gh.dismiss')}>
            <span className="icon i-lucide-x" aria-hidden />
          </button>
        </aside>
      )}
      {tutorial && tip && (
        <aside className="gh-tip">
          <span>{t('gh.tutorial')}</span>
          <button
            onClick={() => {
              markTutorial(view.connectionId + '-dismissed')
              showTip(false)
            }}
          >
            {t('gh.dismiss')}
          </button>
        </aside>
      )}
      <LayoutContext.Provider value={layout}>
        <ProjectRoutes
          destination={destination}
          key={session}
          refresh={refresh}
          view={view}
          settings={
            <SettingsScope>
              <GitHubShortcut />
              {children}
            </SettingsScope>
          }
        />
      </LayoutContext.Provider>
    </>
  )
}
