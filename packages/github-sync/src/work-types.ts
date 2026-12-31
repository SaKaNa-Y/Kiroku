// Data only. Neither the desktop bridge nor the UI needs a provider or a credential.
export type WorkRole = 'authored' | 'reviews' | 'assigned'

export type WorkRequest =
  | { kind: 'overview' }
  | { kind: 'more'; role: WorkRole; cursor: string }
  | { kind: 'read'; target: string }
  | { kind: 'resume'; id: string }

export interface PullFacts {
  head: string | null
  draft: boolean | null
  queued: boolean | null
  review: 'APPROVED' | 'CHANGES_REQUESTED' | 'REVIEW_REQUIRED' | 'NONE' | 'UNKNOWN'
  requested: number | null
  mergeable: 'MERGEABLE' | 'CONFLICTING' | 'UNKNOWN'
  mergeState:
    | 'CLEAN'
    | 'DIRTY'
    | 'BLOCKED'
    | 'BEHIND'
    | 'DRAFT'
    | 'HAS_HOOKS'
    | 'UNSTABLE'
    | 'UNKNOWN'
  permission: 'write' | 'read' | 'unknown'
  checks: 'SUCCESS' | 'FAILURE' | 'ERROR' | 'PENDING' | 'EXPECTED' | 'NONE' | 'UNKNOWN'
}

export interface WorkItem {
  id: string
  url: string
  repo: string
  number: number
  title: string
  author: string | null
  mine: boolean
  updatedAt: string
  state: 'OPEN' | 'CLOSED' | 'MERGED'
  pull: PullFacts | null
}

export interface WorkPage {
  role: WorkRole
  items: WorkItem[]
  next: string | null
}

export interface WorkComment {
  id?: string
  url?: string
  author: string | null
  body: string
  createdAt: string
}

/** Facts shared by a conversation and the lightweight follow query. */
export interface WorkActivity extends Pick<WorkItem, 'id' | 'title' | 'updatedAt' | 'state'> {
  comments: number
  head?: string
  base?: string
  review?: 'APPROVED' | 'CHANGES_REQUESTED' | 'REVIEW_REQUIRED' | null
  reviews?: number
  threads?: number
}

export type WorkResult =
  | { kind: 'overview'; pages: WorkPage[]; partial: boolean }
  | {
      kind: 'thread'
      item: WorkItem
      body: string
      comments: WorkComment[]
      activity?: WorkActivity
      partial: boolean
    }
  | { kind: 'error'; reason: 'invalid' | 'unavailable' | 'limited' | 'account' }
  | { kind: 'error'; reason: 'inaccessible'; denied?: { repo: string; number?: number } }
