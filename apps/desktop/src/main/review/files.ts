import { parsePatch } from 'diff'
import { createHash } from 'node:crypto'
import * as z from 'zod/mini'
import type { GitHubSession } from '../github-session'
import type {
  Interval,
  LineDraft,
  PatchHunk,
  ReviewFile,
  ReviewRemote,
  ReviewTarget,
} from '../../shared/review'

const natural = z.int().check(z.nonnegative())
const sha = z.string().check(z.regex(/^[a-f0-9]{40}$/))
const rawFile = z.object({
  filename: z.string().check(z.minLength(1)),
  previous_filename: z.optional(z.string()),
  status: z.string(),
  sha: z.nullable(sha),
  additions: natural,
  deletions: natural,
  patch: z.optional(z.nullable(z.string())),
})
type RawFile = z.infer<typeof rawFile>

// A missing or malformed hunk is never a safe place to start a review comment.
function hunks(file: RawFile): PatchHunk[] {
  const patch = file.patch
  if (!patch || !patch.startsWith('@@ ') || patch.length > 512_000) return []
  try {
    const parsed = parsePatch(patch)
    if (parsed.length !== 1) return []
    const headers = patch.match(/^@@ .*$/gm) ?? []
    let additions = 0,
      deletions = 0,
      oldEnd = 0,
      newEnd = 0
    const sections = parsed[0].hunks.map(
      ({ oldStart, newStart, lines, oldLines, newLines }, index) => {
        if (
          !Number.isSafeInteger(oldStart) ||
          !Number.isSafeInteger(newStart) ||
          oldStart <= oldEnd ||
          newStart <= newEnd
        )
          throw new Error('Invalid line coordinates')
        oldEnd = oldStart + oldLines - 1
        newEnd = newStart + newLines - 1
        for (const line of lines) {
          if (line.startsWith('+')) additions++
          if (line.startsWith('-')) deletions++
        }
        return { oldStart, newStart, lines, header: headers[index] }
      },
    )
    if (
      sections.length === headers.length &&
      additions === file.additions &&
      deletions === file.deletions
    )
      return sections
  } catch {
    /* Keep the file in the tree even when GitHub omits part of the patch. */
  }
  return []
}

function toFile(file: RawFile): ReviewFile {
  const { filename: path, previous_filename: previous, status, additions, deletions } = file
  const version = createHash('sha256')
    .update(JSON.stringify([path, previous, status, file.sha, file.patch]))
    .digest('hex')
  return { path, previous, status, additions, deletions, version, hunks: hunks(file) }
}

export async function loadFiles(session: GitHubSession, target: ReviewTarget, expected: number) {
  const files: ReviewFile[] = []
  const seen = new Set<string>()
  let size = 0
  for (let page = 1; page <= 30 && files.length < expected; page++) {
    const rows = z
      .array(rawFile)
      .check(z.maxLength(100))
      .parse(
        await session.read(
          '/repos/' + target.repo + '/pulls/' + target.number + '/files?per_page=100&page=' + page,
        ),
      )
    for (const row of rows) {
      size += row.patch?.length ?? 0
      if (seen.has(row.filename) || size > 8_000_000) return { files, partial: true }
      seen.add(row.filename)
      files.push(toFile(row))
    }
    if (rows.length < 100) break
  }
  return { files, partial: files.length !== expected }
}

const ancestry = z.object({ base_commit: z.object({ sha }), merge_base_commit: z.object({ sha }) })
const comparison = z.object({ status: z.string(), files: z.array(rawFile) })
export async function compare(
  session: GitHubSession,
  target: ReviewTarget,
  remote: ReviewRemote,
  from: string,
): Promise<Interval> {
  if (from === remote.head) return { kind: 'fallback', reason: 'unchanged' }
  if (remote.partial) return { kind: 'fallback', reason: 'incomplete' }
  async function read(base: string, head: string) {
    const data = await session.read(
      '/repos/' + target.repo + '/compare/' + base + '...' + head + '?per_page=1',
    )
    const facts = ancestry.parse(data)
    if (facts.base_commit.sha !== base) throw new Error('Unexpected comparison base')
    return { mergeBase: facts.merge_base_commit.sha, data }
  }
  try {
    const result = await read(from, remote.head)
    const { files, status } = comparison.parse(result.data)
    if (status !== 'ahead' || result.mergeBase !== from)
      return { kind: 'fallback', reason: 'history' }
    // GitHub only returns up to 300 changed paths, even when commits are paginated.
    if (files.length >= 300 || new Set(files.map((file) => file.filename)).size !== files.length)
      return { kind: 'fallback', reason: 'incomplete' }
    const before = await read(remote.base, from)
    const after = await read(remote.base, remote.head)
    if (before.mergeBase !== after.mergeBase) return { kind: 'fallback', reason: 'history' }
    const changes = files.map(toFile)
    if (changes.some((file) => !file.hunks.length && (file.additions || file.deletions)))
      return { kind: 'fallback', reason: 'incomplete' }
    return { kind: 'changes', from, files: changes }
  } catch {
    return { kind: 'fallback', reason: 'unavailable' }
  }
}

export function validAnchor(files: ReviewFile[], draft: LineDraft) {
  const file = files.find((item) => item.path === draft.path)
  if (!file || draft.start > draft.line) return false
  return file.hunks.some((hunk) => {
    let position = draft.side === 'RIGHT' ? hunk.newStart : hunk.oldStart
    let found = false
    for (const line of hunk.lines) {
      if (line.startsWith('\\') || line.startsWith(draft.side === 'RIGHT' ? '-' : '+')) continue
      // GitHub puts context lines on the right.
      const allowed = draft.side === 'RIGHT' || line.startsWith('-')
      if (position === draft.start) found = allowed
      if (position === draft.line) return found && allowed
      position++
    }
    return false
  })
}
