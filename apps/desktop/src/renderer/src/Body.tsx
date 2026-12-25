import { memo } from 'react'
import Markdown from 'react-markdown'
import remarkGfm from 'remark-gfm'

// The source is untrusted. Evidence actions require a verified citation ID.
export default memo(function Body({ text }: { text: string }) {
  return (
    <div className="prose">
      <Markdown
        remarkPlugins={[remarkGfm]}
        components={{
          li: ({ node, ...props }) => <li {...props} data-line={node?.position?.start.line} />,
          a: ({ children }) => <span className="citation">{children}</span>,
          img: ({ alt }) => <span>{alt}</span>,
        }}
      >
        {text}
      </Markdown>
    </div>
  )
})
