import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import {
  sameRevision,
  validRange,
  type Discussion,
  type LineDraft,
  type PatchHunk,
  type ReviewFile,
  type Side,
} from '../../../shared/review'
import { useCodeLines } from '../code/lines'
import { useLineLabel } from './Discussion'
import { lineText, rows, suggestion, type CodeLine } from './lines'
import { range, revision, type Editor } from './useReview'

export type FocusLine = { path: string; line: number | null; side: Side; draft?: LineDraft }
export type Layout = 'auto' | 'unified' | 'split'

function HunkLines({
  file,
  hunk,
  split,
  children,
}: {
  file: ReviewFile
  hunk: PatchHunk
  split: boolean
  children: (
    row: ReturnType<typeof rows>[number],
    index: number,
    code: (cell?: CodeLine) => ReactNode,
  ) => ReactNode
}) {
  const { t } = useTranslation()
  const container = useRef<HTMLDivElement>(null)
  const lines = useMemo(() => rows(hunk, split), [hunk, split])
  const before = useCodeLines(
    container,
    file.previous ?? file.path,
    lines.flatMap((row) => (row.left ? [row.left.text] : [])),
  )
  const after = useCodeLines(
    container,
    file.path,
    lines.flatMap((row) => (row.right ? [row.right.text] : [])),
  )
  function code(cell?: CodeLine) {
    if (!cell) return <span />
    const old = cell.side === 'LEFT'
    const tokens = old ? before[cell.line - hunk.oldStart] : after[cell.line - hunk.newStart]
    return (
      <code data-op={cell.changed ? cell.side : undefined}>
        {cell.changed ? (old ? '−' : '+') : ' '} {cell.text ? (tokens ?? cell.text) : '\u00a0'}
        {cell.noNewline && <small className="rv-eof">{t('prReview.noNewline')}</small>}
      </code>
    )
  }
  return (
    <div className="rv-hunk" ref={container}>
      <div className="rv-header">
        <code>{hunk.header}</code>
      </div>
      {lines.length ? (
        lines.map((row, index) => children(row, index, code))
      ) : (
        <pre className="rv-excerpt">{hunk.lines.join('\n')}</pre>
      )}
    </div>
  )
}

function Composer({
  data,
  edit,
  draft,
  hunk,
  close,
  sync,
}: Editor & {
  draft: LineDraft
  hunk: PatchHunk
  close: () => void
  sync: (draft: LineDraft) => void
}) {
  const { t } = useTranslation()
  const field = useRef<HTMLTextAreaElement>(null)
  const [entry, setEntry] = useState<{ initial: number; value: string }>()
  const start = entry?.initial === draft.start ? entry.value : String(draft.start)
  const min = draft.side === 'RIGHT' ? hunk.newStart : hunk.oldStart
  const eligible = (value: string) =>
    validRange(hunk, { side: draft.side, line: draft.line, start: Number(value) })
  const valid = eligible(start)
  const update = (change: Partial<LineDraft>) => {
    const current = { ...draft, ...change }
    const lines = data.local.lines.filter((item) => item.id !== draft.id)
    if (current.body) lines.push(current)
    sync(current)
    if (current.body || data.local.lines.some((line) => line.id === draft.id)) edit({ lines })
  }
  useEffect(() => {
    field.current?.focus()
  }, [])
  const suggest = () => {
    const block = suggestion(lineText(hunk, draft))
    update({ body: (draft.body ? draft.body + '\n\n' : '') + block })
    field.current?.focus()
  }
  return (
    <div className="rv-compose">
      <div className="rv-row">
        <strong>{t('prReview.lineComment')}</strong>
        <label>
          {t('prReview.fromLine')}{' '}
          <input
            type="number"
            min={min}
            max={draft.line}
            value={start}
            aria-invalid={!valid}
            onChange={(event) => {
              const value = event.target.value
              setEntry({ initial: draft.start, value })
              if (eligible(value) && Number(value) !== draft.start) update({ start: Number(value) })
            }}
          />
        </label>
        <span>{t('prReview.toLine', { line: draft.line })}</span>
      </div>
      {!valid && (
        <small role="alert">
          {draft.side === 'LEFT' ? t('prReview.deletedRange') : t('prReview.invalidRange')}
        </small>
      )}
      <textarea
        readOnly={!valid}
        ref={field}
        rows={3}
        aria-label={t('prReview.lineComment')}
        maxLength={60000}
        value={draft.body}
        placeholder={t('prReview.lineHint')}
        onChange={(event) => update({ body: event.target.value })}
      />
      <div className="rv-row">
        {draft.side === 'RIGHT' && (
          <button
            onClick={suggest}
            disabled={!valid || draft.body.length + lineText(hunk, draft).length > 59975}
          >
            {t('prReview.suggest')}
          </button>
        )}
        <span className="rv-spacer" />
        <button onClick={close}>{t('prReview.close')}</button>
        <button className="rv-primary" disabled={!valid || !draft.body.trim()} onClick={close}>
          {t('prReview.saveDraft')}
        </button>
      </div>
    </div>
  )
}

interface Props extends Editor {
  file: ReviewFile
  layout: Layout
  interval: boolean
  focus?: FocusLine
  inspect: (thread: Discussion) => void
  fullFile: () => void
  locked: boolean
  move?: LineDraft
  moved: () => void
}

export function Diff({
  file,
  layout,
  focus,
  interval,
  inspect,
  fullFile,
  locked,
  move,
  moved,
  ...editor
}: Props) {
  const { data } = editor
  const lineLabel = useLineLabel()
  const { t } = useTranslation()
  const container = useRef<HTMLDivElement>(null)
  const [wide, setWide] = useState(false)
  const [composing, setComposing] = useState<{ line: LineDraft; hunk: PatchHunk }>()
  const split = layout === 'split' || (layout === 'auto' && wide)
  const drafts = data.local.lines.filter(
    (item) => item.path === file.path && sameRevision(item.revision, data),
  )
  const threads = data.threads.filter((item) => item.path === file.path && !item.isOutdated)
  const selected =
    drafts.find((draft) => draft.id === composing?.line.id) ??
    (composing?.line.body ? undefined : composing?.line)
  useLayoutEffect(() => {
    const observer = new ResizeObserver((entries) => setWide(entries[0].contentRect.width >= 760))
    if (container.current) observer.observe(container.current)
    return () => observer.disconnect()
  }, [])
  useLayoutEffect(() => {
    if (!focus || focus.path !== file.path || !focus.line || interval) return
    const line = container.current?.querySelector<HTMLElement>(
      '[data-pos="' + focus.side + focus.line + '"]',
    )
    line?.scrollIntoView({ block: 'center' })
    if (focus.draft && line) {
      const hunk = file.hunks[Number(line.dataset.hunk)]
      if (hunk) setComposing({ line: focus.draft, hunk })
    }
  }, [focus, file, interval])

  function compose(cell: CodeLine, hunk: PatchHunk, shift: boolean) {
    if (move) {
      const line = {
        ...move,
        path: file.path,
        line: cell.line,
        start: cell.line,
        side: cell.side,
        revision: revision(data),
      }
      editor.edit({ lines: data.local.lines.map((item) => (item.id === line.id ? line : item)) })
      setComposing({ line, hunk })
      moved()
      return
    }
    if (shift && selected && hunk === composing?.hunk && selected.side === cell.side) {
      const line = {
        ...selected,
        start: Math.min(selected.start, cell.line),
        line: Math.max(selected.line, cell.line),
      }
      if (line.body)
        editor.edit({ lines: data.local.lines.map((item) => (item.id === line.id ? line : item)) })
      setComposing({ line, hunk })
    } else
      setComposing({
        line: {
          revision: revision(data),
          id: crypto.randomUUID(),
          body: '',
          path: file.path,
          side: cell.side,
          line: cell.line,
          start: cell.line,
        },
        hunk,
      })
  }

  function number(cell: CodeLine | undefined, hunk: PatchHunk, index: number) {
    if (!cell) return <span />
    const label =
      cell.side === 'LEFT'
        ? t('prReview.oldLine', { line: cell.line })
        : t('prReview.newLine', { line: cell.line })
    const attrs = {
      'data-pos': cell.side + cell.line,
      'data-hunk': index,
      'data-target': !!targeted(cell),
    }
    return interval || locked || (cell.side === 'LEFT' && !cell.changed) ? (
      <span {...attrs}>{cell.line}</span>
    ) : (
      <button
        {...attrs}
        title={label}
        aria-label={label}
        onClick={(event) => compose(cell, hunk, event.shiftKey)}
      >
        {cell.line}
      </button>
    )
  }
  function targeted(cell?: CodeLine) {
    return (
      cell &&
      ((focus?.path === file.path && focus.line === cell.line && focus.side === cell.side) ||
        (selected?.side === cell.side && selected.start <= cell.line && cell.line <= selected.line))
    )
  }
  return (
    <div className="rv-diff" ref={container}>
      {interval && (
        <div className="rv-row rv-hint">
          <small>{t('prReview.intervalHint')}</small>
          <button onClick={fullFile}>{t('prReview.openCurrent')}</button>
        </div>
      )}
      {!file.hunks.length && <div className="rv-note">{t('prReview.noPatch')}</div>}
      {file.hunks.map((hunk, index) => (
        <HunkLines key={index} hunk={hunk} file={file} split={split}>
          {({ left, right }, rowIndex, code) => {
            const hit = (side: Side, line: number | null) =>
              line !== null && (side === 'RIGHT' ? right : left)?.line === line
            const notes = interval ? [] : drafts.filter((draft) => hit(draft.side, draft.line))
            const placed = interval
              ? []
              : threads.filter((thread) => hit(thread.diffSide, thread.line))
            const active = selected && hunk === composing?.hunk && hit(selected.side, selected.line)
            return (
              <div key={rowIndex}>
                <div className="rv-code" data-split={split}>
                  {number(left, hunk, index)}
                  {split && code(left)}
                  {number(right, hunk, index)}
                  {code(split ? right : (right ?? left))}
                </div>
                {notes
                  .filter((note) => note.id !== selected?.id)
                  .map((note) => (
                    <button
                      key={note.id}
                      className="rv-inline"
                      data-column={split ? note.side : undefined}
                      onClick={() => setComposing({ line: note, hunk })}
                    >
                      <strong>
                        {t('prReview.local')} ·{' '}
                        {note.side === 'LEFT' ? t('prReview.old') : t('prReview.new')}{' '}
                        {range(note.start, note.line)}
                      </strong>
                      <span>{note.body}</span>
                    </button>
                  ))}
                {placed.map((thread) => (
                  <button
                    key={thread.id}
                    className="rv-inline"
                    data-column={split ? thread.diffSide : undefined}
                    onClick={() => inspect(thread)}
                  >
                    <strong>
                      @{thread.comments[0].author} · {lineLabel(thread)} · {thread.comments.length}
                    </strong>
                    <span>{thread.comments[0].body}</span>
                  </button>
                ))}
                {active && selected && !locked && (
                  <Composer
                    key={selected.id}
                    {...editor}
                    draft={selected}
                    hunk={hunk}
                    sync={(line) => setComposing({ line, hunk })}
                    close={() => setComposing(undefined)}
                  />
                )}
              </div>
            )
          }}
        </HunkLines>
      ))}
    </div>
  )
}
