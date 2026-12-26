import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Button } from '@base-ui/react/button'
import type { RecordSummary } from '../../shared/bridge'
import { searchTerms } from './search'
import { findRanges, revealRange } from './findRanges'
import './find.css'

type Props = { record?: RecordSummary; initialPassage?: string; query?: string }
export function Find({ record, initialPassage, query = '' }: Props) {
  const { t } = useTranslation()
  const [open, setOpen] = useState(false)
  const [text, setText] = useState('')
  const [count, setCount] = useState(0)
  const [index, setIndex] = useState(-1)
  const [dismissed, dismiss] = useState<string>()
  const active = useRef(-1)
  function mark(position: number) {
    active.current = position
    setIndex(position)
    const match = ranges.current[position]
    if (match) CSS.highlights.set('kiroku-current', new Highlight(match))
    else CSS.highlights.delete('kiroku-current')
  }
  const ranges = useRef<Range[]>([])
  const host = useRef<HTMLDivElement>(null)
  const input = useRef<HTMLInputElement>(null)
  const jump = useRef(false)
  const id = record?.recordRef
  const passage = id && initialPassage?.startsWith('line:') ? id + ':' + initialPassage : undefined
  const fromProject = !open && Boolean(passage && passage !== dismissed && query)
  const visible = Boolean(id && (open || fromProject))
  function close() {
    dismiss(passage)
    setOpen(false)
    host.current?.parentElement
      ?.querySelector<HTMLElement>('article')
      ?.focus({ preventScroll: true })
  }
  useEffect(() => {
    if (!id) return
    function shortcut(event: KeyboardEvent) {
      if (
        !event.metaKey ||
        event.altKey ||
        event.ctrlKey ||
        event.key.toLowerCase() !== 'f' ||
        event.isComposing
      )
        return
      const article = host.current?.parentElement?.querySelector(
        'article[data-find-record]:not([hidden])',
      )
      if (!article?.getClientRects().length || document.querySelector('[role=dialog]')) return
      event.preventDefault()
      setOpen(true)
      input.current?.select()
    }
    window.addEventListener('keydown', shortcut)
    return () => window.removeEventListener('keydown', shortcut)
  }, [id])
  useLayoutEffect(() => {
    if (open) input.current?.select()
  }, [open])

  const phrase = open ? text : fromProject ? query : ''
  useLayoutEffect(() => {
    const container = host.current?.parentElement
    if (!container || !id || !visible) return
    active.current = -1
    function refresh() {
      const article = container!.querySelector<HTMLElement>('article[data-find-record]')
      const terms = open ? [phrase] : searchTerms(phrase)
      const results =
        article && article.dataset.findRecord === id && !article.hidden
          ? findRanges(article, terms, !open)
          : []
      ranges.current = results
      const highlights = new Highlight()
      for (const match of results) highlights.add(match)
      CSS.highlights.set('kiroku-match', highlights)
      setCount(results.length)
      const selected =
        jump.current && results.length
          ? 0
          : results.findIndex((range) =>
              range.startContainer.parentElement?.closest('[data-passage]'),
            )
      const previous = active.current
      mark(
        previous >= 0 && previous < results.length
          ? previous
          : selected < 0 && results.length
            ? 0
            : selected,
      )
      if (jump.current && results.length) revealRange(results[0])
      jump.current = false
    }
    refresh()
    // The detail loads asynchronously and code highlighting replaces text nodes.
    const observer = new MutationObserver((changes) => {
      if (changes.some((change) => change.attributeName === 'data-passage')) active.current = -1
      if (changes.some((change) => !host.current?.contains(change.target))) refresh()
    })
    observer.observe(container, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['hidden', 'data-passage'],
    })
    return () => {
      observer.disconnect()
      ranges.current = []
      CSS.highlights.delete('kiroku-match')
      CSS.highlights.delete('kiroku-current')
    }
  }, [phrase, open, visible, id, initialPassage])

  function move(delta: number) {
    const items = ranges.current
    if (!items.length) return
    const next = (index + delta + items.length) % items.length
    mark(next)
    revealRange(items[next])
  }
  return (
    <div
      ref={host}
      hidden={!visible}
      role="search"
      aria-label={t('recordFind.label')}
      className="record-find"
      onKeyDown={(e) => {
        if (e.nativeEvent.isComposing) return
        if (e.key === 'Escape') {
          e.preventDefault()
          e.stopPropagation()
          close()
        }
        if (e.key === 'Enter' && e.target === input.current) {
          e.preventDefault()
          move(e.shiftKey ? -1 : 1)
        }
      }}
    >
      {open ? (
        <input
          type="search"
          ref={input}
          aria-label={t('recordFind.label')}
          placeholder={t('recordFind.label')}
          value={text}
          onChange={(e) => {
            jump.current = true
            setText(e.target.value)
          }}
        />
      ) : (
        <span>{phrase}</span>
      )}
      <small aria-live="polite">
        {index + 1} / {count}
      </small>
      <Button aria-label={t('recordFind.previous')} disabled={!count} onClick={() => move(-1)}>
        <span className="icon i-lucide-arrow-up" aria-hidden="true" />
      </Button>
      <Button aria-label={t('recordFind.next')} disabled={!count} onClick={() => move(1)}>
        <span className="icon i-lucide-arrow-down" aria-hidden="true" />
      </Button>
      <Button aria-label={t('recordFind.close')} onClick={close}>
        <span className="icon i-lucide-x" aria-hidden="true" />
      </Button>
    </div>
  )
}
