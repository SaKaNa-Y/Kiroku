import type { EvidenceCitation } from '../../shared/bridge'
import { Button } from '@base-ui/react/button'
import { memo } from 'react'
import Markdown from 'react-markdown'
import remarkGfm from 'remark-gfm'

// The source is untrusted. Evidence actions require a verified citation ID.
export default memo(function Body({
  text,
  citations,
  choose,
  ranges,
}: {
  text: string
  citations?: EvidenceCitation[]
  ranges?: { start: number; end?: number }[]
  choose?: (item: EvidenceCitation) => void
}) {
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
          h1: ({ node, ...props }) => <h1 {...props} data-heading={node?.position?.start.offset} />,
          h2: ({ node, ...props }) => <h2 {...props} data-heading={node?.position?.start.offset} />,
          h3: ({ node, ...props }) => <h3 {...props} data-heading={node?.position?.start.offset} />,
          h4: ({ node, ...props }) => <h4 {...props} data-heading={node?.position?.start.offset} />,
          h5: ({ node, ...props }) => <h5 {...props} data-heading={node?.position?.start.offset} />,
          h6: ({ node, ...props }) => <h6 {...props} data-heading={node?.position?.start.offset} />,
          li: ({ node, ...props }) => <li {...props} data-line={node?.position?.start.line} />,
          a: ({ node, children }) => {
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
          img: ({ alt }) => <span>{alt}</span>,
        }}
      >
        {text}
      </Markdown>
    </div>
  )
})
