import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Button } from '@base-ui/react/button'
import type { RecordSummary } from '../../shared/bridge'
import { searchTerms, type PassageLocation } from './search'
import { findRanges, revealRange } from './findRanges'
import './find.css'

type Props = { record?: RecordSummary; initialPassage?: PassageLocation & { query: string } }
export function Find({ record, initialPassage }: Props) {
  return (
    <>
      <FindBar record={record} />
      {initialPassage && <FindBar record={record} initialPassage={initialPassage} />}
    </>
  )
}

function FindBar({ record, initialPassage }: Props) {
  const project = !!initialPassage
  const currentKey = project ? 'kiroku-project-current' : 'kiroku-current'
  const matchKey = project ? 'kiroku-project-match' : 'kiroku-match'
  const { t } = useTranslation()
  const [open, setOpen] = useState(false)
  const [text, setText] = useState('')
  const [count, setCount] = useState(0)
  const [index, setIndex] = useState(-1)
  const [dismissed, dismiss] = useState<PassageLocation>()
  const active = useRef(-1)
  const ranges = useRef<Range[]>([])
  const mark = useCallback(
    (position: number) => {
      active.current = position
      setIndex(position)
      const match = ranges.current[position]
      if (match) CSS.highlights.set(currentKey, new Highlight(match))
      else CSS.highlights.delete(currentKey)
    },
    [currentKey],
  )
  const host = useRef<HTMLDivElement>(null)
  const input = useRef<HTMLInputElement>(null)
  const jump = useRef(false)
  const id = record?.recordRef
  const visible = Boolean(id && (project ? initialPassage !== dismissed : open))
  function close() {
    dismiss(initialPassage)
    setOpen(false)
    host.current?.parentElement
      ?.querySelector<HTMLElement>('article')
      ?.focus({ preventScroll: true })
  }
  useEffect(() => {
    if (!id || project) return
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
  }, [id, project])
  useLayoutEffect(() => {
    if (open) input.current?.select()
  }, [open])

  const phrase = initialPassage?.query ?? text
  useLayoutEffect(() => {
    const container = host.current?.parentElement
    if (!container || !id || !visible) return
    active.current = -1
    let pending = project
    function refresh() {
      const article = container!.querySelector<HTMLElement>('article[data-find-record]')
      const terms = project ? searchTerms(phrase) : [phrase]
      const results =
        article && article.dataset.findRecord === id && !article.hidden
          ? findRanges(article, terms, project)
          : []
      ranges.current = results
      const highlights = new Highlight()
      for (const match of results) highlights.add(match)
      CSS.highlights.set(matchKey, highlights)
      setCount(results.length)
      // The excerpt can start near the end of a long block with several matches.
      let selected = -1
      if (initialPassage) {
        for (const [i, range] of results.entries()) {
          if (!range.startContainer.parentElement?.closest('[data-passage]')) continue
          if (selected < 0) selected = i
          if (range.toString().toLowerCase().includes(initialPassage.term)) {
            selected = i
            break
          }
        }
      }
      const previous = active.current
      mark(
        previous >= 0 && previous < results.length
          ? previous
          : selected < 0 && results.length
            ? 0
            : selected,
      )
      if (jump.current && results.length) revealRange(results[0])
      if (pending && selected >= 0) {
        revealRange(results[selected])
        pending = false
      }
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
      attributeFilter: project ? ['hidden', 'data-passage'] : ['hidden'],
    })
    return () => {
      observer.disconnect()
      ranges.current = []
      CSS.highlights.delete(matchKey)
      CSS.highlights.delete(currentKey)
    }
  }, [phrase, project, visible, id, initialPassage, currentKey, matchKey, mark])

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
      aria-label={project ? t('projectQuery.matches') : t('recordFind.label')}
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
      <Button
        aria-label={project ? t('projectQuery.close') : t('recordFind.close')}
        onClick={close}
      >
        <span className="icon i-lucide-x" aria-hidden="true" />
      </Button>
    </div>
  )
}
