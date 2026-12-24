import type { ReactNode } from 'react'
import type { CollectionView, ImportProgress, ImportReport, OpenResult } from '../../shared/bridge'
import { isReferenceReason } from '../../shared/bridge'
import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Button } from '@base-ui/react/button'
import { Dialog } from '@base-ui/react/dialog'
import { Projects } from './Projects'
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

export function Workspace({ children }: { children: ReactNode }) {
  const { t } = useTranslation()
  const [view, setView] = useState<CollectionView>()
  const [error, setError] = useState<Extract<OpenResult, { status: 'error' }>['error']>()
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

  async function open() {
    setBusy(true)
    setError(undefined)
    const result = await window.kiroku.openCollection()
    if (result.status === 'ok') {
      setView(result.data)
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
    if (!progress || canceling) return
    setCanceling(true)
    void window.kiroku.cancelImport({ importId: progress.importId })
  }

  const importing = progress && visibleImport === progress.importId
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
  ) : (
    <Button
      className="open"
      ref={openButton}
      onClick={open}
      disabled={busy}
      aria-label={t('open')}
      title={t('open')}
    >
      {view ? (
        <span aria-hidden="true" className="icon i-lucide-folder-open" />
      ) : (
        <>
          {t('open')}
          <span aria-hidden="true" className="icon i-lucide-arrow-right" />
        </>
      )}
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
      ) : (
        t(error.code === 'IMPORT_BUSY' ? 'busy' : 'reopen')
      )}
      {view && <p>{t('retained')}</p>}
    </div>
  )

  if (!view)
    return (
      <section className="launch">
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
        <div className="slot">
          {action}
          {failure}
        </div>
      </section>
    )

  const warnings = view.report.diagnostics.length > 0
  return (
    <>
      <header className="toolbar">
        <strong>{view.collection.label}</strong>
        {action}
        <Dialog.Root key={view.viewId}>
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
        {children}
      </header>
      {failure}
      <Projects key={view.viewId} view={view} settings={children} />
    </>
  )
}
