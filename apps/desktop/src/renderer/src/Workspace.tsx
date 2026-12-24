import type { ReactNode } from 'react'
import type { CollectionView, ImportProgress, ImportReport, OpenResult } from '../../shared/bridge'
import { isReferenceReason } from '../../shared/bridge'
import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import notebook from './notebook.svg'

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
        <p className="eyebrow">
          {t('importReport')} · Records v{report.version}
        </p>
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
  const openButton = useRef<HTMLButtonElement>(null)
  useEffect(() => window.kiroku.onImportProgress(setProgress), [])
  useEffect(() => {
    if (!busy && (view || error)) openButton.current?.focus()
  }, [busy, error, view])

  async function open() {
    setBusy(true)
    const result = await window.kiroku.openCollection()
    if (result.status === 'ok') {
      setView(result.data)
      setError(undefined)
    } else if (result.status === 'error' && result.error.code !== 'IMPORT_CANCELED') {
      setError(result.error)
      if (result.error.code === 'IPC_FAILURE') setView(undefined)
    }
    setBusy(false)
    setProgress(undefined)
    setCanceling(false)
  }

  function cancel() {
    if (!progress || canceling) return
    setCanceling(true)
    void window.kiroku.cancelImport({ importId: progress.importId })
  }

  return (
    <>
      {!view && (
        <div className="art grid place-items-center" aria-hidden="true">
          <img src={notebook} alt="" draggable={false} />
        </div>
      )}
      <section className="panel self-center">
        <h1>{t('title')}</h1>
        <p className="intro">{t('intro')}</p>
        <button type="button" className="open" ref={openButton} onClick={open} disabled={busy}>
          <span aria-hidden="true" className="i-lucide-folder-open" />
          {t('open')}
        </button>
        {progress && (
          <div className="progress">
            <span role="status">
              {progress.stage === 'parsing'
                ? t('parsing', { processed: progress.processed, total: progress.total })
                : progress.stage === 'scanning'
                  ? t('scanning')
                  : t('checking')}
            </span>
            <button type="button" onClick={cancel} disabled={canceling}>
              {canceling ? t('canceling') : t('cancel')}
            </button>
          </div>
        )}
        {error && (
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
        )}
        {children}
      </section>
      {view && <Report key={view.viewId} view={view} />}
    </>
  )
}
