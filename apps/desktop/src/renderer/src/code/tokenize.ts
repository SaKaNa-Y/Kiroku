import type { Highlight, Result } from './highlight'
import { createHighlighterCore } from 'shiki/core'
import { createOnigurumaEngine } from 'shiki/engine/oniguruma'
import { bundledLanguagesBase } from 'shiki/langs'
import light from 'shiki/themes/github-light-default.mjs'
import dark from 'shiki/themes/github-dark-default.mjs'

export async function createTokenizer() {
  const core = await createHighlighterCore({
    engine: createOnigurumaEngine(import('shiki/wasm')),
    themes: [light, dark],
    langs: [],
  })
  const foreground = {
    light: core.getTheme('github-light-default').fg.toLowerCase(),
    dark: core.getTheme('github-dark-default').fg.toLowerCase(),
  }
  const loading = new Map<string, Promise<void>>()
  function load(id: string) {
    if (core.getLoadedLanguages().includes(id)) return
    if (!loading.has(id)) loading.set(id, core.loadLanguage(bundledLanguagesBase[id]))
    return loading.get(id)
  }

  return async (source: string, language: string): Promise<Result> => {
    await load(language)
    if (language === 'markdown') {
      // Embedded grammars are optional. A missing chunk must not hide the outer Markdown.
      const { nestedLanguages } = await import('./nested')
      const ids = nestedLanguages(source)
      await Promise.allSettled(Array.from(ids, load))
    }
    const { tokens } = core.codeToTokens(source, {
      lang: language,
      themes: { light: 'github-light-default', dark: 'github-dark-default' },
      defaultColor: false,
      // The renderer enforces one deadline for the whole block. Never color a partial line.
      tokenizeTimeLimit: 0,
    })
    const styles: Highlight['styles'] = []
    const ranges: Highlight['ranges'] = []
    const indices = new Map<string, number>()
    let offset = 0
    for (const [index, line] of tokens.entries()) {
      // Shiki omits the separators. Keep the original LF or CRLF at each boundary.
      if (index) {
        if (source[offset] === '\r') offset++
        if (source[offset++] !== '\n') return 'failure'
      }
      for (const { content, htmlStyle } of line) {
        if (!source.startsWith(content, offset)) return 'failure'
        const start = offset
        offset += content.length
        if (!content || !htmlStyle || typeof htmlStyle === 'string') continue
        if (
          Object.keys(htmlStyle).length === 2 &&
          htmlStyle['--shiki-light']?.toLowerCase() === foreground.light &&
          htmlStyle['--shiki-dark']?.toLowerCase() === foreground.dark
        )
          continue
        const key = JSON.stringify(htmlStyle)
        let style = indices.get(key)
        if (style === undefined) {
          style = styles.length
          indices.set(key, style)
          styles.push(htmlStyle)
        }
        const last = ranges.at(-1)
        if (last && last[1] === start && last[2] === style) last[1] = offset
        else if (ranges.length >= 2500) return 'size'
        else ranges.push([start, offset, style])
      }
    }
    return offset === source.length ? { styles, ranges } : 'failure'
  }
}
