import type { CSSProperties, ReactNode } from 'react'
import type { ExtraProps } from 'react-markdown'
import type { Highlight, Result } from './highlight'
import { Tooltip } from '@base-ui/react/tooltip'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { languageFor, tooLarge } from './highlight'
import { watchBlock } from './queue'
import './code.css'

export function CodeBlock({ node, children }: ExtraProps & { children?: ReactNode }) {
  const code = node?.children[0]
  if (code?.type !== 'element' || code.tagName !== 'code') return <pre>{children}</pre>
  const classes = code.properties.className
  const label = Array.isArray(classes) ? String(classes[0] ?? '').replace(/^language-/, '') : ''
  const text = code.children[0]
  // mdast-util-to-hast adds one LF after nonempty code.
  const source = text?.type === 'text' ? text.value.replace(/\n$/, '') : ''
  return (
    <Block
      key={JSON.stringify([label, source])}
      label={label}
      source={source}
      line={node?.position?.start.line}
    />
  )
}

function styled(source: string, { styles, ranges }: Highlight) {
  const children: ReactNode[] = []
  let offset = 0
  for (const [start, end, style] of ranges) {
    if (start > offset) children.push(source.slice(offset, start))
    children.push(
      <span key={start} style={styles[style] as CSSProperties}>
        {source.slice(start, end)}
      </span>,
    )
    offset = end
  }
  children.push(source.slice(offset))
  return children
}

function Block({ source, label, line }: { source: string; label: string; line?: number }) {
  const { t } = useTranslation()
  const code = useRef<HTMLElement>(null)
  const language = languageFor(label)
  const [result, setResult] = useState<Result | undefined>(() =>
    language && tooLarge(source) ? 'size' : undefined,
  )
  useLayoutEffect(() => {
    if (language && source && !result)
      return watchBlock(code.current!, source, language.id, setResult)
  }, [source, language, result])
  const [status, setStatus] = useState<'copied' | 'manual'>()
  useEffect(() => {
    if (!status) return
    const timer = setTimeout(() => setStatus(undefined), 1800)
    return () => clearTimeout(timer)
  }, [status])
  async function copy() {
    try {
      await navigator.clipboard.writeText(source)
      setStatus('copied')
    } catch {
      if (!code.current) return
      document.getSelection()?.selectAllChildren(code.current)
      setStatus('manual')
    }
  }
  return (
    <div className="code-block">
      <div className="code-header">
        <strong>{language?.name ?? (label === 'text' ? 'Text' : label)}</strong>
        {typeof result === 'string' && <Plain reason={result} />}
        <button type="button" onClick={copy} className="code-copy" aria-live="polite">
          <span
            aria-hidden
            className={status === 'copied' ? 'icon i-lucide-check' : 'icon i-lucide-copy'}
          />
          {status === 'copied'
            ? t('codeCopied')
            : status === 'manual'
              ? t('codeManual')
              : t('codeCopy')}
        </button>
      </div>
      <pre tabIndex={0} data-search-line={line}>
        <code ref={code}>{typeof result === 'object' ? styled(source, result) : source}</code>
      </pre>
    </div>
  )
}

function Plain({ reason }: { reason: 'size' | 'timeout' | 'failure' }) {
  const { t } = useTranslation()
  const [open, setOpen] = useState(false)
  useEffect(() => {
    if (!open) return
    function dismiss(event: KeyboardEvent) {
      if (event.key !== 'Escape') return
      event.preventDefault()
      event.stopPropagation()
      setOpen(false)
    }
    window.addEventListener('keydown', dismiss, true)
    return () => window.removeEventListener('keydown', dismiss, true)
  }, [open])
  return (
    <Tooltip.Root open={open} onOpenChange={setOpen}>
      <Tooltip.Trigger className="code-plain" delay={180} closeOnClick={false}>
        <span className="icon i-lucide-info" aria-hidden />
        {t('codePlain')}
      </Tooltip.Trigger>
      <Tooltip.Portal>
        <Tooltip.Positioner
          side="right"
          sideOffset={8}
          collisionPadding={10}
          style={{ zIndex: 80 }}
        >
          <Tooltip.Popup className="code-tip">
            {reason === 'size'
              ? t('codeSize')
              : reason === 'timeout'
                ? t('codeTimeout')
                : t('codeFailure')}
          </Tooltip.Popup>
        </Tooltip.Positioner>
      </Tooltip.Portal>
    </Tooltip.Root>
  )
}
