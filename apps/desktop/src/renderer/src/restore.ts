import type { Attempt, EvidenceCitation } from '../../shared/bridge'

// IDs and offsets belong to one import. Only a unique match on both sides
// can carry an interaction across the replacement.
export function restoreItem<T>(
  before: T[],
  after: T[],
  selected: T,
  same: (a: T, b: T) => boolean,
) {
  const matches = (item: T) => same(item, selected)
  if (before.filter(matches).length !== 1) return
  const next = after.filter(matches)
  return next.length === 1 ? next[0] : undefined
}

export function sameCitation(a: EvidenceCitation, b: EvidenceCitation) {
  return (
    (a.path === b.path || (a.localPath !== undefined && a.localPath === b.localPath)) &&
    a.fragment === b.fragment &&
    a.label === b.label
  )
}

export function sameAttempt(a: Attempt, b: Attempt) {
  return (
    a.name === b.name &&
    a.checkTarget === b.checkTarget &&
    a.day === b.day &&
    a.phase === b.phase &&
    a.status === b.status &&
    a.build === b.build &&
    a.conditions === b.conditions &&
    a.resultId === b.resultId &&
    a.text === b.text
  )
}
