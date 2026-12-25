import { expect, it } from 'vitest'
import { fitPanes, panes } from './panes'

it('keeps preferred widths independent of temporary constraints', () => {
  const saved = { collapsed: false, sidebar: 280, results: 420 }
  expect(
    [1200, 900, 899, 680, 679, 1200].map((w) => {
      const { sidebar, results } = fitPanes(w, saved, false)
      return [sidebar, results]
    }),
  ).toEqual([
    [280, 420],
    [280, 220],
    [0, 420],
    [0, 280],
    [0, 679],
    [280, 420],
  ])
  expect(fitPanes(1000, { ...saved, collapsed: true }, false)).toMatchObject({
    sidebar: 0,
    results: 420,
  })
})
it('keeps the index fixed while titles leave room for reading', () => {
  const saved = { collapsed: false, sidebar: 160, results: 250 }
  const index = fitPanes(1000, saved, true)
  expect(1000 - index.sidebar - index.results).toBe(776)
  expect(fitPanes(1000, saved, false)).toMatchObject({
    results: 250,
    maxSidebar: 280,
    maxResults: 420,
  })
  expect(fitPanes(900, { ...saved, results: 320 }, false).maxSidebar).toBe(180)
})

it('holds the visible list during sidebar adjustments without replacing the preferred width', () => {
  const saved = { collapsed: false, sidebar: 280, results: 420 }
  const held = fitPanes(900, saved, false).results
  const moved = { ...saved, sidebar: 272 }
  expect(fitPanes(900, moved, false, { results: held })).toMatchObject({
    sidebar: 272,
    results: 220,
  })
  expect(fitPanes(1200, moved, false).results).toBe(420)
})

it('shows constrained defaults until a reset pane fits again', () => {
  const layout = { sidebar: 280, results: panes.results.initial, collapsed: false }
  expect(fitPanes(900, layout, false).results).toBe(220)
  expect(fitPanes(1200, layout, false).results).toBe(250)
  const reset = { ...layout, sidebar: panes.sidebar.initial, results: 420 }
  expect(fitPanes(900, reset, false, { results: 350 })).toMatchObject({
    sidebar: 150,
    results: 350,
  })
  expect(fitPanes(1200, reset, false).sidebar).toBe(160)
})

it('holds the opposite visible pane when alternating resets and arrow presses', () => {
  const layout = { sidebar: 160, results: 420, collapsed: false }
  const first = fitPanes(900, layout, false, { results: 350 })
  const held = { sidebar: first.sidebar }
  expect(fitPanes(900, { ...layout, results: 342 }, false, held)).toMatchObject({
    sidebar: 150,
    results: 342,
  })
  expect(fitPanes(900, { ...layout, results: 250 }, false, held)).toMatchObject({
    sidebar: 150,
    results: 250,
  })
  const reverse = fitPanes(900, { ...layout, sidebar: 280, results: 250 }, false, { sidebar: 280 })
  expect(fitPanes(900, layout, false, { results: reverse.results })).toMatchObject({
    sidebar: 160,
    results: 220,
  })
})
