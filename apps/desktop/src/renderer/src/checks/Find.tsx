import { useEffect, useState } from 'react'
import type { Progress } from '../../../shared/checks'
import type { Call } from './model'
import { useLabels } from './labels'

export function Find({
  view,
  call,
  data,
  jump,
  highlight,
}: {
  view: string
  call: Call
  data: Progress
  jump: (line: number) => void
  highlight: (value: string) => void
}) {
  const { t } = useLabels()
  const [text, setText] = useState('')
  const [query, setQuery] = useState('')
  const [results, setResults] = useState({
    next: 1,
    hits: [] as number[],
    partial: false,
    failed: false,
  })
  const [selected, setSelected] = useState(-1)
  const { next, hits } = results
  const scanning = !!query && next <= data.lines && hits.length < 500 && !results.failed

  useEffect(() => {
    if (!scanning) return
    let current = true
    void call({ kind: 'find', view, start: next, query }).then((result) => {
      if (!current) return
      if (result.kind !== 'find' || result.next <= next) {
        setResults((value) => ({ ...value, failed: true }))
        return
      }
      setResults({
        next: result.next,
        hits: [...hits, ...result.hits],
        partial: result.partial,
        failed: false,
      })
    })
    return () => {
      current = false
    }
  }, [view, call, next, hits, query, scanning])

  function move(delta: number) {
    const index =
      selected < 0
        ? delta > 0
          ? 0
          : hits.length - 1
        : (selected + delta + hits.length) % hits.length
    if (hits[index] !== undefined) {
      setSelected(index)
      jump(hits[index])
    }
  }

  function find(value: string) {
    setQuery(value)
    highlight(value)
    setResults({ next: 1, hits: [], partial: false, failed: false })
    setSelected(-1)
  }

  const partial =
    next <= data.lines ||
    data.phase !== 'complete' ||
    data.first > 1 ||
    data.truncated ||
    results.failed
  return (
    <form
      className="ci-tools ci-find"
      onSubmit={(event) => {
        event.preventDefault()
        if (text === query && hits.length) move(1)
        else find(text)
      }}
    >
      <input
        type="search"
        maxLength={256}
        value={text}
        onChange={(event) => {
          setText(event.target.value)
          if (query) find('')
        }}
        aria-label={t('ciReader.find')}
        placeholder={t('ciReader.find')}
        spellCheck={false}
        autoComplete="off"
      />
      <button disabled={!text}>{t('ciReader.search')}</button>
      {query && (
        <>
          <span role="status">
            {scanning ? t('ciReader.scanning') : t('ciReader.matches', { total: hits.length })}
            {partial && ' · ' + t('ciReader.partialSearch')}
          </span>
          {!!hits.length && (
            <>
              <button type="button" onClick={() => move(-1)}>
                {t('ciReader.previous')}
              </button>
              <button type="button" onClick={() => move(1)}>
                {t('ciReader.next')}
              </button>
            </>
          )}
        </>
      )}
    </form>
  )
}

export function Highlight({ text, query }: { text: string; query: string }) {
  if (!query || !text.includes(query)) return <>{text}</>
  const index = text.indexOf(query)
  return (
    <>
      {text.slice(0, index)}
      <mark>{query}</mark>
      {text.slice(index + query.length)}
    </>
  )
}
