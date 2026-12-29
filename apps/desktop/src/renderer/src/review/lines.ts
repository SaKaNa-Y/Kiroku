import type { LineDraft, PatchHunk, Side } from '../../../shared/review'

export interface CodeLine {
  line: number
  text: string
  side: Side
  changed: boolean
}
type Row = { left?: CodeLine; right?: CodeLine }

// Align each run of removals with its additions. A context line has two
// coordinates but only its right-hand coordinate can receive a new comment.
export function rows(hunk: PatchHunk, split: boolean): Row[] {
  const rows: Row[] = []
  let old = hunk.oldStart,
    next = hunk.newStart
  let removed: CodeLine[] = []
  let added: CodeLine[] = []
  function flush() {
    for (let i = 0; i < Math.max(removed.length, added.length); i++)
      rows.push({ left: removed[i], right: added[i] })
    removed = []
    added = []
  }
  for (const raw of hunk.lines) {
    if (raw.startsWith('\\')) continue
    const text = raw.slice(1)
    if (raw.startsWith('-')) {
      if (added.length) flush()
      removed.push({ line: old++, side: 'LEFT', text, changed: true })
    } else if (raw.startsWith('+')) {
      added.push({ line: next++, side: 'RIGHT', text, changed: true })
    } else {
      flush()
      rows.push({
        left: { line: old++, side: 'LEFT', text, changed: false },
        right: { line: next++, side: 'RIGHT', text, changed: false },
      })
    }
    if (!split) flush()
  }
  flush()
  return rows
}

export function lineText(hunk: PatchHunk, draft: LineDraft) {
  const side = draft.side === 'LEFT' ? 'left' : 'right'
  return rows(hunk, true)
    .flatMap((row) => {
      const cell = row[side]
      return cell && cell.line >= draft.start && cell.line <= draft.line ? [cell.text] : []
    })
    .join('\n')
}

export function suggestion(text: string) {
  let width = 3
  for (const run of text.matchAll(/\x60+/g)) width = Math.max(width, run[0].length + 1)
  const fence = '\x60'.repeat(width)
  return fence + 'suggestion\n' + text + '\n' + fence
}
