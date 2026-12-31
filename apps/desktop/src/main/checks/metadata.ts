import type {
  Annotation,
  Attempt,
  CheckRow,
  ChecksOverview,
  CheckState,
  CommitHistory,
  Job,
  RunRef,
  Step,
} from '../../shared/checks'
import { AccessDenied, checkAccess } from '../work-access'
import { GitHubFailure, type GitHubSession } from '../github-session'

type Fields = Record<string, unknown>
export type Target = { repo: string; number?: number }

function fields(value: unknown): Fields {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Fields) : {}
}
function positive(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0
}
function isCommit(value: unknown): value is string {
  return typeof value === 'string' && /^[a-f0-9]{40}$/.test(value)
}
function sameRepo(value: unknown, target: Target) {
  return typeof value === 'string' && value.toLowerCase() === target.repo.toLowerCase()
}
function text(value: unknown, length = 256) {
  return typeof value === 'string' ? value.slice(0, length) : ''
}
function state(conclusion: unknown, status?: unknown): CheckState {
  switch (String(conclusion ?? status).toUpperCase()) {
    case 'FAILURE':
    case 'ERROR':
    case 'TIMED_OUT':
    case 'ACTION_REQUIRED':
    case 'STARTUP_FAILURE':
      return 'failed'
    case 'CANCELLED':
    case 'STALE':
      return 'cancelled'
    case 'QUEUED':
    case 'REQUESTED':
    case 'IN_PROGRESS':
    case 'PENDING':
    case 'WAITING':
    case 'EXPECTED':
      return 'running'
    case 'SUCCESS':
      return 'passed'
    case 'SKIPPED':
    case 'NEUTRAL':
      return 'skipped'
    default:
      return 'unknown'
  }
}

// A check annotation names a line in a file. Nothing in the public annotation
// response ties that line to a step or to a byte offset in a log.
export function validPath(path: string) {
  return (
    path.length <= 1024 &&
    !/\p{Cs}/u.test(path) &&
    !/[\\:\p{Cc}\u202a-\u202e\u2066-\u2069]/u.test(path) &&
    path.split('/').every((part) => !!part && part !== '.' && part !== '..')
  )
}

function annotationTarget(target: Target, sha: string, path: string, line: number, end: number) {
  const encoded = path.split('/').map(encodeURIComponent).join('/')
  const file = 'https://github.com/' + target.repo + '/blob/' + sha + '/' + encoded
  const range = '#L' + line + (end > line ? '-L' + end : '')
  return { file, url: file + range }
}

function annotation(raw: unknown, target: Target, sha: string): Annotation {
  const value = fields(raw)
  const location = fields(value.location)
  const start = fields(location.start).line
  const last = fields(location.end).line
  const path = text(value.path, 1025)
  const line = positive(start) ? start : 0
  const end = positive(last) ? last : line
  // A PR job may have checked out a merge commit. Only offer the source
  // GitHub pins on this annotation, independently of the job's working tree.
  let source = false
  if (validPath(path) && line > 0 && positive(last) && end >= line && end <= 2147483647) {
    const pinned = annotationTarget(target, sha, path, line, end)
    source = value.blobUrl === pinned.file || value.blobUrl === pinned.url
  }
  return {
    path,
    line,
    end,
    message: text(value.message || value.title, 1200),
    level:
      value.annotationLevel === 'FAILURE'
        ? 'failure'
        : value.annotationLevel === 'WARNING'
          ? 'warning'
          : 'notice',
    source,
  }
}

function linkedRun(raw: unknown, target: Target, sha: string): RunRef | undefined {
  const record = fields(raw)
  const match = /^\/([^/]+\/[^/]+)\/actions\/runs\/([1-9]\d*)(?:\/attempts\/[1-9]\d*)?$/.exec(
    text(record.resourcePath),
  )
  if (
    !match ||
    !sameRepo(match[1], target) ||
    !positive(Number(match[2])) ||
    !positive(record.runAttempt) ||
    !positive(record.runNumber)
  )
    return
  return {
    id: Number(match[2]),
    number: record.runNumber,
    attempt: record.runAttempt,
    name: text(fields(record.workflow).name),
    sha,
  }
}

// Provider targets are untrusted text. Show the canonical host separately
// and never turn one into an action or pass a credential URL to the renderer.
function providerAddress(value: unknown) {
  if (
    typeof value !== 'string' ||
    value.length > 2048 ||
    !/^https:\/\/[^/?#]+/i.test(value) ||
    /[\\\s\p{Cc}\p{Cs}\u202a-\u202e\u2066-\u2069]/u.test(value) ||
    /%(?![a-f\d]{2})/i.test(value) ||
    /^https:\/\/[^/?#]*@/i.test(value)
  )
    return
  try {
    const url = new URL(value)
    if (
      url.protocol !== 'https:' ||
      !url.host ||
      url.username ||
      url.password ||
      url.href.length > 2048
    )
      return
    if (
      !url.hostname.startsWith('[') &&
      (url.hostname.length > 253 ||
        url.hostname.split('.').some((part) => !/^[a-z\d](?:[a-z\d-]{0,61}[a-z\d])?$/i.test(part)))
    )
      return
    if (url.hash && !/^#[\w.-]+$/.test(url.hash)) return
    // Provider URLs may carry credentials under arbitrary parameter names.
    // Preserve only numeric selectors, never a signed query or an auth token.
    for (const [key, selector] of url.searchParams) {
      if (!/^(?:job|run|build|attempt|id|page|step)$/i.test(key) || !/^\d{1,20}$/.test(selector))
        return
    }
    return { host: url.host, url: url.href }
  } catch {
    return
  }
}

function check(raw: unknown, target: Target, sha: string): CheckRow | undefined {
  const node = fields(raw)
  if (typeof node.id !== 'string' || !node.id || node.id.length > 256) return
  if (node.__typename === 'StatusContext') {
    if (fields(node.commit).oid !== sha || typeof node.context !== 'string') return
    return {
      id: node.id,
      name: text(node.context),
      provider: text(fields(node.creator).login),
      external: { address: providerAddress(node.targetUrl) },
      description: text(node.description, 2048),
      state: state(node.state),
      annotations: [],
      partial: false,
    }
  }
  const suite = fields(node.checkSuite)
  if (
    node.__typename !== 'CheckRun' ||
    typeof node.name !== 'string' ||
    !sameRepo(fields(node.repository).nameWithOwner, target) ||
    fields(suite.commit).oid !== sha
  )
    return
  const run = linkedRun(suite.workflowRun, target, sha)
  const job =
    /^https:\/\/github\.com\/([^/]+\/[^/]+)\/actions\/runs\/(\d+)\/job\/(\d+)(?:\?[^#]*)?$/.exec(
      text(node.detailsUrl, 2048),
    )
  const annotations = fields(node.annotations)
  const values = Array.isArray(annotations.nodes) ? annotations.nodes : []
  return {
    id: node.id,
    name: text(node.name),
    provider: text(fields(suite.app).name),
    external: suite.workflowRun == null ? { address: providerAddress(node.detailsUrl) } : undefined,
    description: text(node.title || node.summary, 2048),
    state: state(node.conclusion, node.status),
    annotations: values
      .slice(0, 5)
      .filter(Boolean)
      .map((note) => annotation(note, target, sha)),
    partial:
      !Array.isArray(annotations.nodes) ||
      fields(annotations.pageInfo).hasNextPage !== false ||
      values.includes(null),
    run,
    job:
      run &&
      job &&
      sameRepo(job[1], target) &&
      Number(job[2]) === run.id &&
      positive(Number(job[3]))
        ? Number(job[3])
        : undefined,
  }
}

const commitFields = `
  oid statusCheckRollup {
    state contexts(first: 25, after: $after) {
      pageInfo { hasNextPage endCursor }
      nodes {
        __typename
        ... on CheckRun {
          id name status conclusion title summary detailsUrl repository { nameWithOwner }
          checkSuite { app { name } commit { oid } workflowRun { resourcePath runAttempt runNumber workflow { name } } }
          annotations(first: 5) { pageInfo { hasNextPage } nodes {
            annotationLevel blobUrl path title message location { start { line } end { line } }
          } }
        }
        ... on StatusContext { id context state creator { login } description targetUrl commit { oid } }
      }
    }
  }`

const currentQuery = `query PullChecks($owner: String!, $repo: String!, $number: Int!, $after: String) {
  viewer { databaseId }
  repository(owner: $owner, name: $repo) {
    nameWithOwner pullRequest(number: $number) {
      number headRefOid commits(last: 1) { nodes { commit { ${commitFields} } } }
    }
  }
}`
const revisionQuery = `query RevisionChecks($owner: String!, $repo: String!, $sha: GitObjectID!, $after: String) {
  viewer { databaseId }
  repository(owner: $owner, name: $repo) {
    nameWithOwner object(oid: $sha) { ... on Commit { ${commitFields} } }
  }
}`
const historyQuery = `query CheckHistory($owner: String!, $repo: String!, $number: Int!, $before: String) {
  viewer { databaseId }
  repository(owner: $owner, name: $repo) {
    nameWithOwner pullRequest(number: $number) {
      number baseRefOid headRefOid commits(last: 50, before: $before) {
        totalCount nodes { commit { oid } } pageInfo { hasPreviousPage startCursor }
      }
    }
  }
}`

async function query(session: GitHubSession, target: Target, document: string, variables: Fields) {
  const [owner, repo] = target.repo.split('/')
  const result = fields(
    await session.graphql(document, { owner, repo, ...variables }).catch((error) => {
      // An HTTP denial provides no repository confirmation. Field-level
      // errors in a successful response still use their own narrower scope.
      if (error instanceof GitHubFailure && (error.status === 403 || error.status === 404))
        throw new AccessDenied({ repo: target.repo.toLowerCase() })
      throw error
    }),
  )
  const data = fields(result.data)
  const repository = fields(data.repository)
  const errors = Array.isArray(result.errors) ? result.errors : []
  if (!target.number) throw new GitHubFailure(409)
  checkAccess(result, { repo: target.repo, number: target.number }, session.account.id)
  if (!session.current() || fields(data.viewer).databaseId !== session.account.id)
    throw new GitHubFailure(401)
  if (!sameRepo(repository.nameWithOwner, target)) throw new GitHubFailure(403)
  if (
    (result.errors !== undefined && !Array.isArray(result.errors)) ||
    errors.some((item) => {
      const { path } = fields(item)
      return !Array.isArray(path) || path[0] !== 'repository' || path.length < 2 || path.length > 16
    })
  )
    throw new GitHubFailure(502)
  return { repository, partial: errors.length > 0 }
}

export type HistoryState = {
  base: string
  cursor?: string
  seen: Set<string>
  data: CommitHistory
}

export async function history(
  session: GitHubSession,
  target: Target,
  previous?: HistoryState,
): Promise<HistoryState> {
  const { repository, partial } = await query(session, target, historyQuery, {
    number: target.number,
    before: previous?.cursor ?? null,
  })
  const pr = fields(repository.pullRequest)
  const list = fields(pr.commits)
  const { baseRefOid: base, headRefOid: head } = pr
  if (pr.number !== target.number || !isCommit(base) || !isCommit(head))
    throw new GitHubFailure(502)
  if (previous && (previous.base !== base || previous.data.head !== head)) {
    return {
      ...previous,
      cursor: undefined,
      data: { ...previous.data, earlier: false, changed: true, partial: true },
    }
  }
  if (!Array.isArray(list.nodes) || list.nodes.length > 50 || !list.nodes.length)
    throw new GitHubFailure(502)
  const info = fields(list.pageInfo)
  const seen = new Set(previous?.seen)
  const commits = new Set(previous?.data.commits)
  const current = list.nodes.map((node) => fields(fields(node).commit).oid).reverse()
  let incomplete = !!previous?.data.partial || partial || (!previous && current[0] !== head)
  for (const sha of current) {
    if (!isCommit(sha) || commits.has(sha)) incomplete = true
    else commits.add(sha)
  }
  const cursor =
    info.hasPreviousPage === true &&
    typeof info.startCursor === 'string' &&
    info.startCursor &&
    !seen.has(info.startCursor)
      ? info.startCursor
      : undefined
  if (cursor) seen.add(cursor)
  // The count covers commits in this PR comparison only. It says nothing
  // about how many checks, workflows or attempts GitHub still retains.
  const total =
    positive(list.totalCount) &&
    list.totalCount >= commits.size &&
    (!previous || previous.data.total === list.totalCount)
      ? list.totalCount
      : undefined
  const earlier = !!cursor && (total === undefined || commits.size < total)
  incomplete ||=
    !total ||
    (earlier ? list.nodes.length !== 50 : info.hasPreviousPage !== false || commits.size !== total)
  return {
    base,
    cursor: earlier ? cursor : undefined,
    seen,
    data: { kind: 'history', head, commits: [...commits], total, earlier, partial: incomplete },
  }
}

// A later page may be missing even when earlier results are usable.
// Permission and rate failures must still reach the account coordinator.
function incompletePage(error: unknown) {
  if (error instanceof GitHubFailure && error.status > 0 && error.status < 500) throw error
  return undefined
}

// Each page confirms the same head. Never attach page two of a new head to
// page one of the previous head. Keep a failed or incomplete page visible.
export async function overview(
  session: GitHubSession,
  target: Target,
  revision?: string,
): Promise<ChecksOverview> {
  let output: ChecksOverview | undefined
  let after: string | null = null
  const seen = new Set<string>()
  for (let page = 0; page < 10; page++) {
    const response = await query(
      session,
      target,
      revision ? revisionQuery : currentQuery,
      revision ? { sha: revision, after } : { number: target.number, after },
    ).catch((error) => {
      if (!output) throw error
      return incompletePage(error)
    })
    if (!response) break
    const { repository, partial } = response
    const pr = fields(repository.pullRequest)
    const nodes = fields(pr.commits).nodes
    const head = revision ?? pr.headRefOid
    const commit = revision
      ? fields(repository.object)
      : fields(fields(Array.isArray(nodes) && nodes[0]).commit)
    if ((!revision && pr.number !== target.number) || !isCommit(head)) {
      throw new GitHubFailure(409)
    }
    if (revision && head !== commit.oid) throw new GitHubFailure(409)
    if (head !== commit.oid || (output && output.sha !== head)) {
      // The PR confirms its head, but the rollup or cursor belongs to another
      // commit. Withdraw the old verdict in the reader and work overview.
      return { kind: 'overview', sha: head, checks: [], state: 'unknown', partial: true }
    }
    const rollup = fields(commit.statusCheckRollup)
    const contexts = fields(rollup.contexts)
    const info = fields(contexts.pageInfo)
    const observed = commit.statusCheckRollup === null && !partial ? 'none' : state(rollup.state)
    if (output && output.state !== observed) {
      // A check concluded or restarted during pagination on this commit.
      // Keep any evidence but never combine those pages into a clean pass.
      output.partial = true
      output.state = observed === 'failed' ? 'failed' : 'unknown'
    }
    output ??= {
      kind: 'overview',
      sha: head,
      checks: [],
      partial: false,
      state: observed,
    }
    if (commit.statusCheckRollup === null && !partial && page === 0) return output
    output.partial ||= partial || !Array.isArray(contexts.nodes)
    for (const node of Array.isArray(contexts.nodes) ? contexts.nodes : []) {
      const row = check(node, target, head)
      if (!row || seen.has(row.id)) {
        output.partial = true
        continue
      }
      seen.add(row.id)
      output.checks.push(row)
    }
    if (output.partial && output.state === 'passed') output.state = 'unknown'
    if (info.hasNextPage === false) return output
    if (typeof info.endCursor !== 'string' || info.endCursor === after) break
    after = info.endCursor
  }
  if (!output) throw new GitHubFailure(502)
  output.partial = true
  if (output.state === 'passed') output.state = 'unknown'
  return output
}

function parseJob(raw: unknown, run: RunRef, target: Target): Job | undefined {
  const job = fields(raw)
  if (
    !positive(job.id) ||
    typeof job.name !== 'string' ||
    job.run_id !== run.id ||
    job.head_sha !== run.sha ||
    (job.run_attempt !== undefined && job.run_attempt !== run.attempt) ||
    text(job.run_url).toLowerCase() !==
      `https://api.github.com/repos/${target.repo}/actions/runs/${run.id}`.toLowerCase()
  )
    return
  const steps: Step[] = []
  const numbers = new Set<number>()
  for (const item of Array.isArray(job.steps) ? job.steps : []) {
    const step = fields(item)
    if (!positive(step.number) || typeof step.name !== 'string' || numbers.has(step.number)) return
    numbers.add(step.number)
    steps.push({
      name: text(step.name),
      number: step.number,
      completed: step.status === 'completed',
      state: state(step.conclusion, step.status),
    })
  }
  return {
    id: job.id,
    name: text(job.name),
    labels: Array.isArray(job.labels)
      ? job.labels
          .map((label) => text(label))
          .filter(Boolean)
          .sort()
      : [],
    state: state(job.conclusion, job.status),
    steps,
  }
}

export async function attempt(
  session: GitHubSession,
  target: Target,
  run: RunRef,
): Promise<Attempt> {
  const base = `/repos/${target.repo}/actions/runs/${run.id}/attempts/${run.attempt}`
  const meta = fields(await session.read(base))
  if (
    meta.id !== run.id ||
    meta.head_sha !== run.sha ||
    meta.run_attempt !== run.attempt ||
    meta.run_number !== run.number ||
    !sameRepo(fields(meta.repository).full_name, target)
  )
    throw new GitHubFailure(409)
  const output: Attempt = {
    kind: 'attempt',
    run,
    jobs: [],
    state: state(meta.conclusion, meta.status),
    partial: false,
  }
  const seen = new Set<number>()
  let total: number | undefined
  for (let page = 1; page <= 10; page++) {
    const result = fields(
      await session.read(`${base}/jobs?per_page=100&page=${page}`).catch((error) => {
        if (page === 1) throw error
        return incompletePage(error)
      }),
    )
    if (!Array.isArray(result.jobs) || !Number.isSafeInteger(result.total_count)) break
    if (typeof result.total_count !== 'number' || result.total_count < 0) break
    total ??= result.total_count
    if (result.total_count !== total) output.partial = true
    for (const item of result.jobs) {
      const job = parseJob(item, run, target)
      if (!job || seen.has(job.id)) {
        output.partial = true
        continue
      }
      seen.add(job.id)
      output.jobs.push(job)
    }
    if (seen.size === total && result.total_count === total) return output
    if (result.jobs.length < 100) break
  }
  output.partial = true
  return output
}

export class JobDenied extends GitHubFailure {
  constructor(
    readonly run: RunRef,
    readonly job: number,
  ) {
    super(403)
  }
}

export async function verifiedStepPath(
  session: GitHubSession,
  target: Target,
  run: RunRef,
  jobId: number,
  step: number,
) {
  const path = `/repos/${target.repo}/actions/jobs/${jobId}`
  const job = parseJob(
    await session.read(path).catch((error) => {
      if (error instanceof GitHubFailure && (error.status === 403 || error.status === 404))
        throw new JobDenied(run, jobId)
      throw error
    }),
    run,
    target,
  )
  if (job?.id !== jobId || !job.steps.some((entry) => entry.number === step && entry.completed))
    throw new GitHubFailure(409)
  if (!session.current() || session.lifetime.aborted) throw new GitHubFailure(401)
  return `${path}/steps/${step}/logs`
}

export async function stepStream(
  session: GitHubSession,
  target: Target,
  run: RunRef,
  jobId: number,
  step: number,
  signal: AbortSignal,
) {
  const path = await verifiedStepPath(session, target, run, jobId, step)
  signal.throwIfAborted()
  return session.stream(path, signal)
}

const sourceQuery = `query CheckSource($owner: String!, $repo: String!, $sha: GitObjectID!, $path: String!) {
  viewer { databaseId }
  repository(owner:$owner, name:$repo) {
    nameWithOwner object(oid:$sha) { ... on Commit {
      oid file(path:$path) { path mode object { __typename ... on Blob { isBinary isTruncated text } } }
    } }
  }
}`

// An annotation refers to a file on the check commit. Resolve that exact
// tree entry before offering source. Symlinks, submodules and shortened
// blobs cannot confirm that the reported line exists.
export async function sourceFile(
  session: GitHubSession,
  target: Target,
  sha: string,
  note: Annotation,
) {
  if (!note.source || !isCommit(sha) || !validPath(note.path)) return
  const { repository, partial } = await query(session, target, sourceQuery, {
    sha,
    path: note.path,
  })
  const commit = fields(repository.object)
  const entry = fields(commit.file)
  const file = fields(entry.object)
  if (
    partial ||
    commit.oid !== sha ||
    entry.path !== note.path ||
    (entry.mode !== 0o100644 && entry.mode !== 0o100755) ||
    file.__typename !== 'Blob' ||
    file.isBinary !== false ||
    file.isTruncated !== false ||
    typeof file.text !== 'string' ||
    file.text.length > 1048576
  )
    return
  const rows = []
  let start = 0
  let number = 0
  while (start < file.text.length && number < Math.max(note.line + 5, note.end)) {
    number++
    const newline = file.text.indexOf('\n', start)
    if (number >= note.line - 5 && number <= note.line + 5) {
      const text = file.text
        .slice(start, newline < 0 ? undefined : newline)
        .replace(/\r$/, '')
        .replace(/[\u202a-\u202e\u2066-\u2069]/gu, '\uFFFD')
      rows.push({ number, text: text.slice(0, 4096), truncated: text.length > 4096 })
    }
    if (newline < 0) break
    start = newline + 1
  }
  if (number < note.end) return
  return {
    url: annotationTarget(target, sha, note.path, note.line, note.end).url,
    preview: {
      kind: 'source' as const,
      path: note.path,
      sha,
      line: note.line,
      end: note.end,
      rows,
    },
  }
}
