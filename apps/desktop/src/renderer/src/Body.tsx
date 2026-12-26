import { CodeBlock } from './code/CodeBlock'
import { WebLink } from './WebLink'
import type { EvidenceCitation, WebLink as Destination } from '../../shared/bridge'
import { Button } from '@base-ui/react/button'
import { memo } from 'react'
import Markdown from 'react-markdown'
import remarkGfm from 'remark-gfm'

// The source is untrusted. Evidence actions require a verified citation ID.
export default memo(function Body({
  text,
  citations,
  webLinks,
  choose,
  ranges,
}: {
  text: string
  webLinks?: Destination[]
  citations?: EvidenceCitation[]
  ranges?: { start: number; end?: number }[]
  choose?: (item: EvidenceCitation) => void
}) {
  const webByStart = new Map(webLinks?.map((link) => [link.start, link]))
  const byStart = new Map(citations?.map((c) => [c.start, c]))
  // Keep document-wide reference definitions and original node positions.
  function excerpt() {
    return (tree: import('mdast').Root) => {
      if (!ranges) return
      function included(node: import('mdast').Nodes) {
        if (node.type === 'definition') return true
        const from = node.position?.start.offset
        const to = node.position?.end.offset
        return (
          from !== undefined &&
          to !== undefined &&
          ranges!.some(({ start, end }) => from >= start && to <= (end ?? text.length))
        )
      }
      tree.children = tree.children.filter((node) => {
        if (included(node)) return true
        if (node.type !== 'list') return false
        node.children = node.children.filter(included)
        return node.children.length > 0
      })
    }
  }
  return (
    <div className={ranges === undefined ? 'prose' : 'record-excerpt'}>
      <Markdown
        remarkPlugins={[remarkGfm, excerpt]}
        components={{
          pre: CodeBlock,
          h1: ({ node, ...props }) => (
            <h1
              {...props}
              data-search-line={node?.position?.start.line}
              data-heading={node?.position?.start.offset}
            />
          ),
          h2: ({ node, ...props }) => (
            <h2
              {...props}
              data-search-line={node?.position?.start.line}
              data-heading={node?.position?.start.offset}
            />
          ),
          h3: ({ node, ...props }) => (
            <h3
              {...props}
              data-search-line={node?.position?.start.line}
              data-heading={node?.position?.start.offset}
            />
          ),
          h4: ({ node, ...props }) => (
            <h4
              {...props}
              data-search-line={node?.position?.start.line}
              data-heading={node?.position?.start.offset}
            />
          ),
          h5: ({ node, ...props }) => (
            <h5
              {...props}
              data-search-line={node?.position?.start.line}
              data-heading={node?.position?.start.offset}
            />
          ),
          h6: ({ node, ...props }) => (
            <h6
              {...props}
              data-search-line={node?.position?.start.line}
              data-heading={node?.position?.start.offset}
            />
          ),
          p: ({ node, ...props }) => (
            <p
              {...props}
              data-search-column={node?.position?.start.column}
              data-search-line={node?.position?.start.line}
            />
          ),
          td: ({ node, ...props }) => (
            <td
              {...props}
              data-search-column={node?.position?.start.column}
              data-search-line={node?.position?.start.line}
            />
          ),
          th: ({ node, ...props }) => (
            <th
              {...props}
              data-search-column={node?.position?.start.column}
              data-search-line={node?.position?.start.line}
            />
          ),
          li: ({ node, ...props }) => <li {...props} data-line={node?.position?.start.line} />,
          a: ({ node, children }) => {
            const web = webByStart.get(node?.position?.start.offset ?? -1)
            if (web && web.end === node?.position?.end.offset)
              return (
                <WebLink key={web.request.linkId} link={web}>
                  {children}
                </WebLink>
              )
            const item = byStart.get(node?.position?.start.offset ?? -1)
            return item && choose && item.end === (node?.position?.end.offset ?? -1) ? (
              <Button
                data-citation={item.citationId}
                className="open-citation"
                onClick={() => choose(item)}
              >
                {children}
              </Button>
            ) : (
              <span className="citation">{children}</span>
            )
          },
          img: ({ node, alt }) => {
            const item = byStart.get(node?.position?.start.offset ?? -1)
            return item && choose && item.end === node?.position?.end.offset ? (
              <Button
                data-citation={item.citationId}
                className="open-citation"
                onClick={() => choose(item)}
              >
                {alt || item.name}
              </Button>
            ) : (
              <span>{alt}</span>
            )
          },
        }}
      >
        {text}
      </Markdown>
    </div>
  )
})
