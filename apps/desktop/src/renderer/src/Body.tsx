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
}: {
  text: string
  citations?: EvidenceCitation[]
  choose?: (item: EvidenceCitation) => void
}) {
  const byStart = new Map(citations?.map((c) => [c.start, c]))
  return (
    <div className="prose">
      <Markdown
        remarkPlugins={[remarkGfm]}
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
            return item && choose && item.end === node?.position?.end.offset ? (
              <Button className="open-citation" onClick={() => choose(item)}>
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
