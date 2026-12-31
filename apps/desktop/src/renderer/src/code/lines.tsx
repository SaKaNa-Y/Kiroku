import {
  useLayoutEffect,
  useState,
  type CSSProperties,
  type ReactNode,
  type RefObject,
} from 'react'
import { getFiletypeFromFileName } from '@pierre/diffs'
import { languageFor, tooLarge, type Highlight } from './highlight'
import { watchBlock } from './queue'
import './code.css'

export function styled(source: string, { styles, ranges }: Highlight) {
  const children: ReactNode[] = []
  let offset = 0
  for (const [start, end, style] of ranges) {
    if (start > offset) children.push(source.slice(offset, start))
    children.push(
      <span className="shiki-token" key={start} style={styles[style] as CSSProperties}>
        {source.slice(start, end)}
      </span>,
    )
    offset = end
  }
  children.push(source.slice(offset))
  return children
}

// A worker result only contributes styles. Preserve the caller's exact row
// boundaries, line numbers and text even for whitespace and empty lines.
export function styledLines(lines: string[], highlight: Highlight) {
  let offset = 0
  let index = 0
  const { styles, ranges } = highlight
  return lines.map((line) => {
    const end = offset + line.length
    const spans: Highlight['ranges'] = []
    while (index < ranges.length && ranges[index][0] < end) {
      const [from, to, style] = ranges[index]
      if (to > offset) spans.push([Math.max(0, from - offset), Math.min(end, to) - offset, style])
      if (to > end) break
      index++
    }
    offset = end + 1
    return spans.length ? styled(line, { styles, ranges: spans }) : line
  })
}

export function useCodeLines(
  container: RefObject<HTMLElement | null>,
  path: string,
  lines: string[],
) {
  const name = path.split('/').at(-1) ?? ''
  const format = getFiletypeFromFileName(name)
  const language = (
    typeof format === 'string' && format !== 'text'
      ? languageFor(format)
      : languageFor(name.split('.').at(-1) ?? '')
  )?.id
  const source = lines.join('\n')
  const [highlight, setHighlight] = useState<{
    language: string
    source: string
    value: Highlight
  }>()
  useLayoutEffect(() => {
    const element = container.current
    if (!language || !element || !source || tooLarge(source)) return
    return watchBlock(element, source, language, (value) => {
      if (typeof value === 'object') setHighlight({ language, source, value })
    })
  }, [container, source, language])
  return highlight && highlight.source === source && highlight.language === language
    ? styledLines(lines, highlight.value)
    : lines
}
