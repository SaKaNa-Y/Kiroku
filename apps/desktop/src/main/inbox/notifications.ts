import { createHash } from 'node:crypto'
import * as z from 'zod/mini'
import type { InboxThread } from '../../shared/inbox'
import type { GitHubSession } from '../github-session'
import type { Local } from './store'

// Validate only the fields the Inbox uses. In particular, retain unfamiliar
// subject types even when GitHub has no URL for their conversation.
const notification = z.object({
  id: z.string().check(z.regex(/^[1-9]\d{0,29}$/)),
  unread: z.boolean(),
  last_read_at: z.nullish(z.iso.datetime({ offset: true })),
  updated_at: z.iso.datetime({ offset: true }),
  reason: z.string().check(z.maxLength(100)),
  repository: z.object({
    full_name: z.string().check(z.regex(/^[\w-]+\/[\w.-]+$/), z.maxLength(200)),
  }),
  subject: z.object({
    title: z.string().check(z.maxLength(16_384)),
    type: z.string().check(z.maxLength(100)),
    url: z.nullish(z.string()),
    latest_comment_url: z.nullish(z.string()),
  }),
})

export function parseThread(input: unknown, done: boolean): InboxThread | undefined {
  const parsed = notification.safeParse(input)
  if (!parsed.success) return
  const { id, unread, updated_at, reason, repository, subject } = parsed.data
  const repo = repository.full_name
  if (['.', '..'].includes(repo.split('/')[1])) return
  const thread: InboxThread = {
    id,
    unread,
    updatedAt: updated_at,
    lastReadAt: parsed.data.last_read_at ?? undefined,
    reason,
    repo,
    title: subject.title,
    kind: subject.type,
    done,
  }
  const api = 'https://api.github.com/repos/' + repo + '/'
  const relative = subject.url?.startsWith(api) && subject.url.slice(api.length)
  const resource = relative && /^(actions\/runs|check-suites|releases)\/([1-9]\d*)$/.exec(relative)
  if (resource && Number.isSafeInteger(Number(resource[2]))) {
    const id = Number(resource[2])
    if (resource[1] === 'releases' && thread.kind === 'Release')
      thread.subject = { kind: 'releases', id }
    if (
      thread.kind === 'CheckSuite' &&
      (resource[1] === 'actions/runs' || resource[1] === 'check-suites')
    )
      thread.subject = { kind: resource[1], id }
  }
  // Navigation can use an explicit attempt. A rule has its own evidence
  // requirements and cannot act on a new kind of URL by implication.
  if (thread.kind === 'CheckSuite' || reason === 'ci_activity') {
    const run = relative && /^actions\/runs\/([1-9]\d*)(?:\/attempts\/([1-9]\d*))?$/.exec(relative)
    if (
      run &&
      Number.isSafeInteger(Number(run[1])) &&
      (!run[2] || Number.isSafeInteger(Number(run[2])))
    )
      thread.ciDestination = {
        kind: 'actions/runs',
        id: Number(run[1]),
        attempt: run[2] ? Number(run[2]) : undefined,
      }
    if (resource && resource[1] === 'check-suites' && Number.isSafeInteger(Number(resource[2])))
      thread.ciDestination = { kind: 'check-suites', id: Number(resource[2]) }
  }
  const match = relative && /^(issues|pulls)\/([1-9]\d*)$/.exec(relative)
  if (
    match &&
    Number.isSafeInteger(Number(match[2])) &&
    (match[1] === 'issues' ? thread.kind === 'Issue' : thread.kind === 'PullRequest')
  ) {
    thread.number = Number(match[2])
    thread.target =
      'https://github.com/' +
      repo +
      '/' +
      (match[1] === 'issues' ? 'issues' : 'pull') +
      '/' +
      match[2]
    const comment = subject.latest_comment_url
    if (
      comment?.startsWith(api) &&
      /^(issues|pulls)\/comments\/[1-9]\d*$/.test(comment.slice(api.length))
    )
      thread.commentUrl = comment
    else if (comment != null)
      thread.otherComment = createHash('sha256').update(comment).digest('hex')
  }
  return thread
}

const size = 50

export interface Page {
  next?: number
  partial: boolean
  ids: Set<string>
  cached?: Set<string>
  etag?: string
  pollAt?: number
}

export function emptyPage(): Page {
  return { partial: true, ids: new Set() }
}

export async function page(
  session: GitHubSession,
  previous: Page,
  done: boolean,
  more: boolean,
  automatic: boolean,
) {
  const number = more ? previous.next : 1
  if (!number) return
  const path = '/notifications?all=true&is_done=' + done + '&per_page=' + size + '&page=' + number
  const result =
    session.poll && !more
      ? await session.poll(
          path,
          automatic ? previous.etag : undefined,
          automatic ? session.foreground : undefined,
        )
      : { data: await session.read(path) }
  const pollAt = more ? previous.pollAt : Date.now() + Math.max(60, result.interval || 60) * 1000
  if (result.unchanged && previous.etag && automatic)
    return { next: { ...previous, pollAt }, items: [] }
  const data = result.data
  if (!Array.isArray(data) || data.length > size) throw new Error('Invalid Inbox response')
  const next: Page = more
    ? { ...previous, ids: new Set(previous.ids) }
    : {
        ids: new Set(),
        partial: false,
        etag: result.etag,
        pollAt,
      }
  const items: InboxThread[] = []
  for (const raw of data) {
    const item = parseThread(raw, done)
    if (!item || next.ids.has(item.id)) {
      next.partial = true
      continue
    }
    items.push(item)
    next.ids.add(item.id)
  }
  next.next = data.length === size && items.length ? number + 1 : undefined
  // Keep older pages visible until their replacements arrive. Cached IDs
  // can be read but cannot authorize a write in the new refresh.
  if (next.next || next.partial) {
    next.cached = new Set(more ? previous.cached : [...previous.ids, ...(previous.cached ?? [])])
    for (const id of next.ids) next.cached.delete(id)
  } else delete next.cached
  return { next, items }
}

// GitHub may drop a notification long before a local bookmark expires. Only a
// fresh destination response can restore it. It proves no notification state.
export async function restoreBookmark(
  session: GitHubSession,
  bookmark: Local['bookmarks'][number],
) {
  const { repo, kind, number, id } = bookmark
  if (['.', '..'].includes(repo.split('/')[1])) return
  if (!number || (kind !== 'PullRequest' && kind !== 'Issue')) {
    const thread = parseThread(await session.read('/notifications/threads/' + id), false)
    if (thread && thread.id === id && thread.kind === kind && thread.repo === repo)
      return { ...thread, unread: false, detached: true }
    return
  }
  const pull = kind === 'PullRequest'
  const target = 'https://github.com/' + repo + '/' + (pull ? 'pull' : 'issues') + '/' + number
  const path = '/repos/' + repo + '/' + (pull ? 'pulls' : 'issues') + '/' + number
  const response = await session.read(path)
  const parsed = z
    .object({
      number: z.literal(number),
      html_url: z.literal(target),
      title: z.string().check(z.maxLength(16_384)),
      updated_at: z.iso.datetime({ offset: true }),
    })
    .safeParse(response)
  if (!parsed.success) return
  return {
    id,
    kind,
    number,
    repo,
    target,
    reason: '',
    title: parsed.data.title,
    updatedAt: parsed.data.updated_at,
    unread: false,
    done: false,
    detached: true,
  } satisfies InboxThread
}
