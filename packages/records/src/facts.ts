export interface RecordInput {
  recordRef: string
  directory: 'findings' | 'improvements' | 'explorations' | 'archive'
  number: string
  text: string
}

// Lines start at 1. Use text.slice(start, end) on the exact original string.
export interface Location {
  line: number
  start: number
  end: number
  section?: string
}

export interface Citation {
  at: Location
  url: string
  label: string
}

export interface Diagnostic {
  at: Location
  field: string
  code: string
  value?: string
}

export interface Field {
  description?: string
  at: Location
  values: string[]
  links: Citation[]
}

// An omitted reference has no value. Null marks an explicit but invalid reference.
type OptionalReference = string | null

export interface Decision extends Field {
  effective?: boolean
  day?: string
  choice?: string
  id?: string
  scope?: OptionalReference
  by?: string
  replaces?: OptionalReference
  predecessor?: Location
  cases: (Field & { id?: string })[]
}

export interface Group extends Field {
  day: string
  phase?: string
  decisionId?: string
  commit?: Citation
}

interface Disposition extends Field {
  stage?: string
  action?: string
  reason?: string
  by?: string
  on?: string
  basis?: Citation
}

export interface Result extends Field {
  status?: string
  id?: string
  conditions?: string
  covers: string[]
  resolvedCases: Location[]
  tool?: string
  share?: string
  errors?: number
  dispositions: Disposition[]
}

interface Check extends Field {
  build?: string | null
  group?: Group
  results: Result[]
}

export interface Reuse extends Field {
  inline: boolean
  group: Group
  build: string
  decisionId: string
  caseId: string
  from: string
  phase: string
}

interface SharedResult extends Field {
  name?: string
  decisionId?: OptionalReference
  owner?: { recordRef: string; at: Location }
}

export type Assessment = 'confirmed' | 'suspected' | 'proposed' | 'disproved' | 'unknown'
export type RecordKind = 'finding' | 'improvement' | 'exploration'
export type ArchiveOutcome = 'resolved' | 'unresolved' | 'partial' | 'unknown'

export interface RecordFacts extends Omit<RecordInput, 'text'> {
  title?: string
  headings: { at: Location; depth: number; text: string }[]
  ids: Field[]
  uuid?: string
  assessment?: Field & { status?: Assessment; recommendation?: string; scope?: string }
  archive?: Field & { kind?: RecordKind; outcome?: ArchiveOutcome; on?: string }
  priority?: Field
  risk?: Field
  options?: Field
  work?: Field & { decisionId?: string }
  deliveries: (Field & { role?: string; ownership?: string; target?: Citation })[]
  nextActions: (Field & { when?: string; build?: string | null })[]
  reuses: Reuse[]
  /** Optional, inert Markdown evidence. Resolve only through a unique archive link. */
  evidenceSections?: string[]
  archiveEvidence?: string
  reuseEvidence?: string
  revisionComparison?: string
  decisionPending?: boolean
  decisions: Decision[]
  checks: Check[]
  sharedResults: SharedResult[]
  links: Citation[]
  diagnostics: Diagnostic[]
}
