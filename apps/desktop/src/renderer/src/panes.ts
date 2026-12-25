export const panes = {
  sidebar: { initial: 160, min: 150, max: 280 },
  results: { initial: 250, min: 200, max: 420 },
  files: { initial: 224, min: 180, max: 340 },
}

export function fitPanes(
  width: number,
  layout: { collapsed: boolean; sidebar: number; results: number },
  index: boolean,
  held?: { sidebar?: number; results?: number },
) {
  const wide = width >= 900
  const narrow = width < 680
  // A reset saves the actual default even if the other pane leaves less room today.
  const sidebar =
    wide && !layout.collapsed
      ? Math.min(
          held?.sidebar ?? layout.sidebar,
          width - (held?.results ?? panes.results.min) - 400,
        )
      : 0
  const maxResults = Math.min(panes.results.max, width - sidebar - 400)
  const results = index ? 64 : Math.min(maxResults, held?.results ?? layout.results)
  return {
    wide,
    narrow,
    sidebar,
    results: narrow ? width : results,
    maxResults,
    maxSidebar: Math.min(panes.sidebar.max, width - results - 400),
  }
}
