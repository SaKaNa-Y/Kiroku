import { targetResolver } from '#src/targets'
import type { WorkRequest, WorkRole } from '#src/work-types'

const resolve = targetResolver()
const roles: WorkRole[] = ['authored', 'reviews', 'assigned']
const searches: Record<WorkRole, string> = {
  authored: 'is:pr author:@me',
  reviews: 'is:pr review-requested:@me',
  assigned: 'is:issue assignee:@me',
}

const account = 'viewer { databaseId } rateLimit { cost remaining resetAt }'
const common =
  'id number title url updatedAt viewerDidAuthor author { login } repository { nameWithOwner viewerPermission }'
const pull = `isDraft isInMergeQueue mergeable mergeStateStatus reviewDecision
  reviewRequests(first: 1) { totalCount }
  headRefOid commits(last: 1) { nodes { commit { oid statusCheckRollup { state } } } }`

function fields(detail = '') {
  return `__typename
    ... on Issue { ${common} issueState: state ${detail} }
    ... on PullRequest { ${common} pullState: state ${pull} ${detail} ${detail && activity} }`
}

// Only detail reads need counts. Match the published reviews in a follow check.
const activity = `baseRefOid
  reviewCount: reviews(first: 1, states: [APPROVED, CHANGES_REQUESTED, COMMENTED, DISMISSED]) { totalCount }
  threadCount: reviewThreads(first: 1) { totalCount }`

const detail = `bodyText comments(last: 10) {
  totalCount
  nodes { id url author { login } createdAt bodyText }
  pageInfo { hasPreviousPage }
}`

function thread(target: string) {
  const short = /^([\w-]+)\/([\w.-]+)#([1-9]\d*)$/.exec(target)
  const ref = resolve(
    short ? `https://github.com/${short[1]}/${short[2]}/issues/${short[3]}` : target,
  )
  if (!ref) return
  const { owner, name } = ref.repo
  return {
    kind: 'thread' as const,
    ref,
    either: !!short,
    body: {
      query: `query WorkThread($owner: String!, $name: String!, $number: Int!) {
        ${account}
        repository(owner: $owner, name: $name) {
          issueOrPullRequest(number: $number) { ${fields(detail)} }
        }
      }`,
      variables: { owner, name, number: Number(ref.number) },
    },
  }
}

// Only fixed searches cross the provider boundary. A cursor never becomes query text.
export function workQuery(input: WorkRequest) {
  if (input.kind === 'read') return thread(input.target.trim())
  if (input.kind === 'resume') {
    if (!/^[\w+/=-]{1,256}$/.test(input.id)) return
    return {
      kind: 'thread' as const,
      id: input.id,
      body: {
        query: `query ResumeThread($id: ID!) {
          ${account}
          node(id: $id) { ${fields(detail)} }
        }`,
        variables: { id: input.id },
      },
    }
  }
  const more = input.kind === 'more'
  if (more && (!roles.includes(input.role) || !input.cursor || input.cursor.length > 1024)) return
  const selected = more ? [input.role] : roles
  const variables: Record<string, string> = more ? { cursor: input.cursor } : {}
  const params = selected.map((role) => `$${role}: String!`)
  if (more) params.push('$cursor: String!')
  const groups = selected.map((role) => {
    variables[role] = `is:open ${searches[role]} sort:updated-desc`
    return `${role}: search(query: $${role}, type: ISSUE, first: 20${more ? ', after: $cursor' : ''}) {
      issueCount
      nodes { ${fields()} }
      pageInfo { hasNextPage endCursor }
    }`
  })
  return {
    kind: 'overview' as const,
    roles: selected,
    body: {
      query: `query WorkOverview(${params.join(', ')}) { ${account} ${groups.join('\n')} }`,
      variables,
    },
  }
}
