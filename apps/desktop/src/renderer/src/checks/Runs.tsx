import { useEffect, useRef, useState } from 'react'
import type { Attempt, Job, RunRef, Step } from '../../../shared/checks'
import { onVisible } from '../inbox/visible'
import { useLabels } from './labels'
import { jobLabel, type Call } from './model'

export function RunPicker({
  runs,
  partial,
  displayed,
  original,
  attempts,
  load,
  open,
  call,
}: {
  runs: RunRef[]
  partial: boolean
  displayed?: () => void
  original?: number
  attempts: Record<string, Attempt>
  load: (run: RunRef, attempt: number) => Promise<Attempt | undefined>
  open: (run: RunRef, job: Job, step: Step) => void
  call: Call
}) {
  const { t, status } = useLabels()
  const [id, choose] = useState(runs.length === 1 ? runs[0].id : undefined)
  const [selected, select] = useState(original)
  const [failed, setFailed] = useState<number>()
  const [retry, refresh] = useState(0)
  const run = runs.find((item) => item.id === id)
  const loaded = run && selected && attempts[run.id + '/' + selected]
  const visible = useRef<HTMLSpanElement>(null)
  useEffect(() => {
    if (!run || !selected) return
    let current = true
    const timer = window.setTimeout(async () => {
      setFailed(undefined)
      const response = await load(run, selected)
      if (current && !response) setFailed(selected)
    }, 0)
    return () => {
      current = false
      window.clearTimeout(timer)
    }
  }, [run, selected, load, retry])

  useEffect(() => {
    if (
      displayed &&
      visible.current &&
      loaded &&
      loaded.run.attempt === original &&
      loaded.state !== 'unknown' &&
      loaded.run.id === run?.id &&
      loaded.run.sha === run.sha
    )
      return onVisible(visible.current, displayed)
  }, [displayed, loaded, original, run])
  return (
    <div className="ci-check">
      <div className="ci-tools">
        <strong>{t('ciReader.runs')}</strong>
        <select
          aria-label={t('ciReader.runs')}
          value={id ?? ''}
          disabled={!runs.length}
          onChange={(event) => {
            choose(Number(event.target.value))
            select(undefined)
          }}
        >
          {!run && (
            <option disabled value="">
              {runs.length ? t('ciReader.chooseRun') : t('ciReader.noRun')}
            </option>
          )}
          {runs.map((entry) => (
            <option key={entry.id} value={entry.id}>
              {entry.name} #{entry.number} · {entry.sha.slice(0, 7)} · {entry.id}
            </option>
          ))}
        </select>
        {run && (
          <select
            aria-label={t('ciReader.attempt')}
            value={selected ?? ''}
            onChange={(event) => select(Number(event.target.value))}
          >
            {!selected && (
              <option disabled value="">
                {t('ciReader.chooseAttempt')}
              </option>
            )}
            {Array.from({ length: Math.min(100, run.attempt) }, (_, i) => run.attempt - i).map(
              (n) => (
                <option value={n} key={n}>
                  {t('ciReader.attempt')} {n}
                </option>
              ),
            )}
          </select>
        )}
      </div>
      {displayed && !original && <p>{t('ciReader.unknownAttempt')}</p>}
      {displayed && !!original && failed === original && !loaded && (
        <p>{t('ciReader.unverifiedAttempt')}</p>
      )}
      {partial && <p>{t('ciReader.partialRuns')}</p>}
      {loaded ? (
        <>
          <div className="ci-tools">
            <button
              onClick={() =>
                void call({ kind: 'browser', run: loaded.run.id, attempt: loaded.run.attempt })
              }
            >
              {t('ciReader.run', {
                name: loaded.run.name,
                number: loaded.run.number,
                attempt: loaded.run.attempt,
              })}
              <span className="icon i-lucide-arrow-up-right" aria-hidden />
            </button>
            <code title={loaded.run.sha}>{loaded.run.sha.slice(0, 7)}</code>
            <span data-state={loaded.state} ref={visible}>
              {status[loaded.state]}
            </span>
          </div>
          {loaded.partial && <p>{t('ciReader.partial')}</p>}
          <Jobs
            key={loaded.run.id + '/' + loaded.run.attempt}
            result={loaded}
            initial={(loaded.jobs.find((job) => job.state === 'failed') ?? loaded.jobs[0])?.id}
            open={open}
          />
        </>
      ) : (
        !!selected &&
        (failed === selected ? (
          <button onClick={() => refresh((n) => n + 1)}>{t('triage.retry')}</button>
        ) : (
          <small role="status">{t('ciReader.checking')}</small>
        ))
      )}
    </div>
  )
}

export function Jobs({
  result,
  initial,
  open,
}: {
  result: Attempt
  initial?: number
  open: (run: RunRef, job: Job, step: Step) => void
}) {
  const { t, status } = useLabels()
  const [id, select] = useState<number>()
  const job = result.jobs.find((job) => job.id === (id ?? initial))
  if (!result.jobs.length) return <p>{t('ciReader.noSteps')}</p>
  return (
    <div className="ci-jobs">
      <select
        aria-label={t('ciReader.job')}
        value={job?.id ?? ''}
        onChange={(event) => select(Number(event.target.value))}
      >
        {!job && (
          <option disabled value="">
            {t('ciReader.chooseJob')}
          </option>
        )}
        {result.jobs.map((item) => (
          <option key={item.id} value={item.id}>
            {jobLabel(item)} · {status[item.state]}
          </option>
        ))}
      </select>
      {job && !job.steps.length && <small>{t('ciReader.noSteps')}</small>}
      {job?.steps.map((step) => (
        <div className="ci-tools" key={step.number}>
          <span>
            {step.number}. {step.name}
          </span>
          <span data-state={step.state}>{status[step.state]}</span>
          {step.completed && (
            <button onClick={() => open(result.run, job, step)}>{t('ciReader.log')}</button>
          )}
        </div>
      ))}
    </div>
  )
}
