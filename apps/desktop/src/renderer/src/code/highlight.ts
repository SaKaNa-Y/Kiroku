declare const __CODE_LANGUAGES__: { id: string; name: string; aliases?: string[] }[]

const languages = new Map<string, { id: string; name: string }>()
for (const { id, name, aliases } of __CODE_LANGUAGES__) {
  for (const label of [id, ...(aliases ?? [])]) languages.set(label.toLowerCase(), { id, name })
}
languages.set('patch', languages.get('diff')!)
languages.set('record-relation', { id: 'json', name: 'record-relation' })

export function languageFor(label: string) {
  return languages.get(label.trim().toLowerCase())
}

export function tooLarge(source: string) {
  if (source.length > 32768) return true
  const lines = source.split(/\r\n?|\n/)
  return lines.length > 1000 || lines.some((line) => line.length >= 2048)
}

export type Job = { id: number; source: string; language: string }
export type Highlight = {
  styles: Record<string, string>[]
  ranges: [start: number, end: number, style: number][]
}
export type Result = Highlight | 'size' | 'timeout' | 'failure'
export type Reply = { id: number; result: Result; retire?: boolean }
