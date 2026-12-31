// GitHub uses different state enums for issues and pull requests.
const fields = 'id title number repository { nameWithOwner }'
const issue = `__typename ${fields} issueState:state`
const pr = `__typename ${fields} pullState:state`
const brief = `__typename
  ...on Issue { ${fields} issueState:state }
  ...on PullRequest { ${fields} pullState:state }`
const page = 'pageInfo{hasNextPage}'
const checks = 'headRefOid commits(last:1){nodes{commit{oid statusCheckRollup{state}}}}'
const details = `body comments(last:10){nodes{id body} pageInfo{hasPreviousPage}}
timelineItems(last:50,itemTypes:[CROSS_REFERENCED_EVENT]){
  nodes{...on CrossReferencedEvent {source{${brief}} target{...on Node{id}}}}
  pageInfo{hasPreviousPage}
}`

export function query(pull: boolean) {
  const linked = pull
    ? `closingIssuesReferences(first:50){nodes{${issue}} ${page}}
    stack{size baseRefName entries(first:100){nodes{position pullRequest{${pr} ${checks}}} ${page}}}`
    : `closedByPullRequestsReferences(first:50,includeClosedPrs:true){nodes{${pr}} ${page}}`
  return `query KirokuRelated($owner:String!,$name:String!,$number:Int!){
 viewer{databaseId}
 repository(owner:$owner,name:$name){
 nameWithOwner
 ${pull ? 'pullRequest' : 'issue'}(number:$number){id number ${details} ${linked}}
 }
}`
}

// The aliases depend only on the bounded number of lookups. Repository names
// and numbers from a comment never become GraphQL syntax.
export function mentions(targets: { repo: string; number: number }[]) {
  const vars: Record<string, string | number> = {}
  const params: string[] = [],
    fields: string[] = []
  targets.forEach((target, i) => {
    const [owner, name] = target.repo.split('/')
    vars['o' + i] = owner
    vars['n' + i] = name
    vars['i' + i] = target.number
    params.push(`$o${i}:String!,$n${i}:String!,$i${i}:Int!`)
    fields.push(
      `r${i}:repository(owner:$o${i},name:$n${i}){issueOrPullRequest(number:$i${i}){${brief}}}`,
    )
  })
  return {
    query: `query KirokuMentions(${params.join(',')}){viewer{databaseId} ${fields.join(' ')}}`,
    vars,
  }
}
