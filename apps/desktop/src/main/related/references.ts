import { targetResolver } from '@kiroku/github-sync'
import { unified } from 'unified'
import markdown from 'remark-parse'
import type { RootContent } from 'mdast'
import type { RelatedInput } from '../../shared/related'

const parser = unified().use(markdown)
const resolve = targetResolver()
const refs =
  /(?:^|[\s([>{])(?:(https:\/\/github\.com\/[^\s<>\])}]+)|(?:([\w-]+\/[\w.-]+))?#([1-9]\d{0,9})(?=$|[\s.,:;!?\])}#>]))/gi

export type Citation = { repo: string; number: number; comment?: string }
export function keyFor({ repo, number }: Citation) {
  return repo.toLowerCase() + '#' + number
}

// remark normalizes identifiers. A reference can precede its definition, and
// CommonMark uses the first definition within the same Markdown document.
function definitions(nodes: RootContent[], urls = new Map<string, string>()) {
  for (const node of nodes) {
    if (node.type === 'definition' && !urls.has(node.identifier))
      urls.set(node.identifier, node.url)
    else if ('children' in node) definitions(node.children, urls)
  }
  return urls
}

export function references(
  target: RelatedInput['request'],
  body: string,
  comments: { id: string; body: string }[],
) {
  const found = new Map<string, Citation>()
  let partial = false
  function add(repo: string, number: number, comment?: string) {
    if (number > 2147483647 || repo.length > 256 || /\/\.{1,2}$/.test(repo)) return
    const row = { repo, number, comment }
    const key = keyFor(row)
    if (key === keyFor(target) || found.has(key)) return
    if (found.size >= 20) partial = true
    else found.set(key, row)
  }
  function link(url: string | undefined, comment?: string) {
    if (!url) return
    const short = /^(?:([\w-]+\/[\w.-]+))?#([1-9]\d{0,9})$/.exec(url)
    if (short) return add(short[1] ?? target.repo, Number(short[2]), comment)
    const ref = resolve(url)
    if (ref) add(ref.repo.owner + '/' + ref.repo.name, Number(ref.number), comment)
  }
  function read(value: string, comment?: string) {
    if (!value.includes('#') && !value.toLowerCase().includes('github.com/')) return
    if (value.length > 64 * 1024) {
      partial = true
      return
    }
    const nodes = parser.parse(value).children
    const urls = definitions(nodes)
    function visit(children: RootContent[]) {
      for (const node of children) {
        if (node.type === 'text') {
          for (const match of node.value.matchAll(refs)) {
            if (match[1]) link(match[1].replace(/[.,:;!?]+$/, ''), comment)
            else add(match[2] ?? target.repo, Number(match[3]), comment)
          }
        } else if (node.type === 'link') link(node.url, comment)
        else if (node.type === 'linkReference') link(urls.get(node.identifier), comment)
        else if ('children' in node) visit(node.children)
      }
    }
    visit(nodes)
  }
  for (const comment of comments) read(comment.body, comment.id)
  read(body)
  return { found, partial }
}
