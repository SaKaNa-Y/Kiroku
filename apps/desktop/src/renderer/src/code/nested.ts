import type { Nodes } from 'mdast'
import remarkParse from 'remark-parse'
import { unified } from 'unified'
import { languageFor } from './highlight'

const markdown = unified().use(remarkParse)

export function nestedLanguages(source: string) {
  const ids = new Set<string>()
  function visit(node: Nodes) {
    if (node.type === 'code' && node.lang) {
      const language = languageFor(node.lang)
      if (language) ids.add(language.id)
    }
    if ('children' in node) node.children.forEach(visit)
  }
  visit(markdown.parse(source))
  return ids
}
