import { cleanLastNewline, processFile } from '@pierre/diffs'
import type { LineDraft, PatchHunk, Side } from '../../../shared/review'

export interface CodeLine {
  line: number
  text: string
  side: Side
  changed: boolean
  noNewline: boolean
}
type Row = { left?: CodeLine; right?: CodeLine }

// The main process validates the GitHub patch and every proposed comment.
// Project only that hunk into Pierre's two sides. Never parse a user-provided
// filename as a patch header or invent the missing context between hunks.
export function rows(hunk: PatchHunk, split: boolean): Row[] {
  const patch = [
    'diff --git a/file b/file',
    '--- a/file',
    '+++ b/file',
    hunk.header,
    ...hunk.lines,
    '',
  ].join('\n')
  let diff
  try {
    diff = processFile(patch, { throwOnError: true })
  } catch {
    return []
  }
  if (!diff || diff.hunks.length !== 1) return []
  const { additionLines, deletionLines } = diff
  const metadata = diff.hunks[0]
  if (
    (deletionLines.length && metadata.deletionStart !== hunk.oldStart) ||
    (additionLines.length && metadata.additionStart !== hunk.newStart)
  )
    return []
  const output: Row[] = []
  for (const part of metadata.hunkContent) {
    const changed = part.type === 'change'
    const removed = changed ? part.deletions : part.lines
    const added = changed ? part.additions : part.lines
    const separate = !split && changed
    const count = separate ? removed + added : Math.max(removed, added)
    for (let i = 0; i < count; i++) {
      const oldIndex = part.deletionLineIndex + i
      const j = separate ? i - removed : i
      const newIndex = part.additionLineIndex + j
      const row: Row = {}
      if (i < removed)
        row.left = {
          line: hunk.oldStart + oldIndex,
          text: cleanLastNewline(deletionLines[oldIndex]),
          side: 'LEFT',
          changed,
          noNewline: metadata.noEOFCRDeletions && oldIndex === deletionLines.length - 1,
        }
      if (j >= 0 && j < added)
        row.right = {
          line: hunk.newStart + newIndex,
          text: cleanLastNewline(additionLines[newIndex]),
          side: 'RIGHT',
          changed,
          noNewline: metadata.noEOFCRAdditions && newIndex === additionLines.length - 1,
        }
      output.push(row)
    }
  }
  return output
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
