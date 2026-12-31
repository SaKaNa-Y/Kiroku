import { useMemo, useRef, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import type { PatchHunk, ReviewFile } from '../../../shared/review'
import { useCodeLines } from '../code/lines'
import { rows, type CodeLine } from './lines'

export function HunkLines({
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
