import { unified } from 'unified'
import markdown from 'remark-parse'
import type { RootContent } from 'mdast'
import type { RelatedInput } from '../../shared/related'

const parser = unified().use(markdown)
const refs =
  /(?:^|[\s([>{])(?:(?:https:\/\/github\.com\/([\w-]+\/[\w.-]+)\/(?:pull|issues)\/)|(?:([\w-]+\/[\w.-]+))?#)([1-9]\d{0,9})(?=$|[\s.,:;!?\])}#>])/gi

export type Citation = { repo: string; number: number; comment?: string }
export function keyFor({ repo, number }: Citation) {
  return repo.toLowerCase() + '#' + number
}

export function references(
  target: RelatedInput['request'],
  body: string,
  comments: { id: string; body: string }[],
) {
  const found = new Map<string, Citation>()
  let partial = false
  function inspect(value: string, comment?: string) {
    for (const match of value.matchAll(refs)) {
      const repo = match[1] ?? match[2] ?? target.repo
      const number = Number(match[3])
      if (number > 2147483647 || repo.length > 256 || /\/\.{1,2}$/.test(repo)) continue
      const row = { repo, number, comment }
      const key = keyFor(row)
      if (key === keyFor(target) || found.has(key)) continue
      if (found.size >= 20) {
        partial = true
        return
      }
      found.set(key, row)
    }
  }
  function visit(nodes: RootContent[], comment?: string) {
    for (const node of nodes) {
      if (node.type === 'text') inspect(node.value, comment)
      else if (node.type === 'link') inspect(node.url, comment)
      else if ('children' in node) visit(node.children, comment)
    }
  }
  function read(value: string, comment?: string) {
    if (!value.includes('#') && !value.toLowerCase().includes('github.com/')) return
    if (value.length > 64 * 1024) {
      partial = true
      return
    }
    visit(parser.parse(value).children, comment)
  }
  for (const comment of comments) read(comment.body, comment.id)
  read(body)
  return { found, partial }
}
