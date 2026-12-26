import type { CommonError, Result } from './bridge'

// These constants are the only event text eligible for a shared report.
export const events = {
  DAMAGED_PREFERENCES: ['preferences', 'reset'],
  PREFERENCES_DENIED: ['preferences', 'restore-access'],
  NEWER_PREFERENCES: ['preferences', 'update'],
  SAVE_FAILED: ['preferences', 'retry'],
  CONNECTION_FAILED: ['connections', 'retry'],
  IMPORT_FAILED: ['import', 'choose-folder'],
  IMPORT_WARNING: ['import', 'review'],
  REFRESH_FAILED: ['refresh', 'retry'],
  SOURCE_REVOKED: ['connections', 'locate'],
  WATCH_FAILED: ['watch', 'retry'],
  CACHE_REBUILT: ['cache', 'review'],
  RECORD_FAILED: ['record', 'refresh'],
  RECORD_WARNING: ['record', 'review'],
  EVIDENCE_MISSING: ['evidence', 'refresh'],
  PASSAGE_NOT_FOUND: ['evidence', 'review'],
  EVIDENCE_FAILED: ['evidence', 'retry'],
  LINK_FAILED: ['link', 'retry'],
} as const
export type SessionCode = keyof typeof events
export interface SessionHistory {
  revision: number
  groups: { code: SessionCode; repeats: number }[]
  version: string
  platform: string
  arch: string
}
export const historyChannel = 'kiroku:session-history'
export const historyChanged = 'kiroku:history-changed'
export interface DiagnosticsBridge {
  sessionHistory: (request: {
    action: 'read' | 'clear'
  }) => Promise<Result<SessionHistory, CommonError>>
  onHistory: (listener: (history: SessionHistory) => void) => () => void
}

export function formatHistory({ groups, version, platform, arch }: SessionHistory) {
  return [
    'Kiroku ' + version + ' · ' + platform + ' · ' + arch,
    '',
    ...groups.map(({ code, repeats }) => {
      const [stage, action] = events[code]
      return stage + ' / ' + code + ' ×' + repeats + '\n  action: ' + action
    }),
  ].join('\n')
}
