import { createContext, useContext, useLayoutEffect, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { Button } from '@base-ui/react/button'
import { Popover } from '@base-ui/react/popover'
import type { DuplicateRecord, ImportDiagnostic, RecordDetail } from '../../shared/bridge'
import { isReferenceReason } from '../../shared/bridge'
import { restoreItem } from './restore'
import './warnings.css'

const sections = ['summary', 'decisions', 'delivery', 'verification'] as const
type Section = (typeof sections)[number]

function sectionOf({ field }: ImportDiagnostic): Section {
  if (field === 'Decision' || field === 'Case') return 'decisions'
  if (field === 'Delivery' || field === 'Work') return 'delivery'
  if (['Group', 'Check', 'Result', 'Disposition', 'Shared result', 'Reuse'].includes(field ?? ''))
    return 'verification'
  return 'summary'
}

export function FieldMessage({ issue }: { issue: ImportDiagnostic }) {
  const { t } = useTranslation()
  const { field, reason, reference } = issue
  if (reference && isReferenceReason(reason)) return t(`reference.${reason}`, { reference })
  if (reason === 'missing-field' && field === 'ID') return t('missingId')
  return t(`fieldIssue.${reason}`, { field, defaultValue: t('fieldIssue.other', { field }) })
}

interface Warnings {
  detail: RecordDetail
  issues: ImportDiagnostic[]
  open: (item: ImportDiagnostic | null) => void
  onDuplicate: (item: DuplicateRecord) => void
}
const Context = createContext<Warnings | null>(null)
function SectionName({ section }: { section: Section }) {
  const { t } = useTranslation()
  return {
    summary: t('currentSummary'),
    decisions: t('decisions'),
    delivery: t('implementation'),
    verification: t('verification'),
  }[section]
}

function Index({
  current,
  select,
}: {
  current?: ImportDiagnostic
  select: (item: ImportDiagnostic) => void
}) {
  const { issues } = useContext(Context)!
  return (
    <div className="warning-index">
      {sections.map((section) => {
        const group = issues.filter((i) => sectionOf(i) === section)
        if (!group.length) return null
        return (
          <div key={section}>
            {issues.length > 1 && (
              <strong>
                <SectionName section={section} />
              </strong>
            )}
            {group.map((item, i) => (
              <Button key={i} aria-current={current === item} onClick={() => select(item)}>
                <span>
                  <FieldMessage issue={item} />
                  {issues.length === 1 && (
                    <small>
                      <SectionName section={section} />
                    </small>
                  )}
                </span>
                {item.line && item.reason !== 'missing-field' && <small>L{item.line}</small>}
              </Button>
            ))}
          </div>
        )
      })}
    </div>
  )
}

export function WarningMenu() {
  const { issues, open } = useContext(Context)!
  const { t } = useTranslation()
  const [visible, setVisible] = useState(false)
  return (
    <>
      <Button onClick={() => open(null)}>
        <span aria-hidden="true" className="icon i-lucide-code" />
        {t('sourceFile')}
      </Button>
      {issues.length > 0 && (
        <Popover.Root open={visible} onOpenChange={setVisible}>
          <Popover.Trigger className="warning-count">
            <span aria-hidden="true" className="icon i-lucide-triangle-alert" />
            {t('fieldCount', { total: issues.length })}
          </Popover.Trigger>
          <Popover.Portal>
            <Popover.Positioner sideOffset={5} align="end">
              <Popover.Popup className="warning-popup" finalFocus={false}>
                <Popover.Title>{t('fieldCount', { total: issues.length })}</Popover.Title>
                <Index
                  select={(item) => {
                    setVisible(false)
                    const target = document.getElementById('field-warning-' + issues.indexOf(item))
                    if (!target) return
                    for (let parent = target.parentElement; parent; parent = parent.parentElement) {
                      if (parent instanceof HTMLDetailsElement) parent.open = true
                    }
                    target.focus({ preventScroll: true })
                    target.scrollIntoView({ block: 'center' })
                  }}
                />
              </Popover.Popup>
            </Popover.Positioner>
          </Popover.Portal>
        </Popover.Root>
      )}
    </>
  )
}

export function WarningBadge({ section }: { section: Section }) {
  const { issues } = useContext(Context)!
  const { t } = useTranslation()
  const total = issues.filter((i) => sectionOf(i) === section).length
  return total ? <small className="hold">{t('fieldCount', { total })}</small> : null
}

export function WarningSection({ section }: { section: Section }) {
  const { detail, issues, open, onDuplicate } = useContext(Context)!
  const { t } = useTranslation()
  const count = issues.filter((item) => sectionOf(item) === section).length
  if (!count) return null
  return (
    <details className={'warning-group ' + section} open={section === 'summary'}>
      <summary>
        <SectionName section={section} />{' '}
        <span className="icon i-lucide-triangle-alert" aria-hidden="true" />
        {t('fieldCount', { total: count })}
      </summary>
      {issues.map(
        (item, i) =>
          sectionOf(item) === section && (
            <div className="field-warning" tabIndex={-1} key={i} id={'field-warning-' + i}>
              <strong>
                <span className="icon i-lucide-triangle-alert" aria-hidden="true" />
                {item.field}
              </strong>
              <p>
                <FieldMessage issue={item} />
              </p>
              {item.reason === 'duplicate-id' && detail.duplicates ? (
                <>
                  <code>{detail.duplicates[0]?.record.duplicateUuid}</code>
                  {detail.duplicates.map((entry) => {
                    const here = entry.record.recordRef === detail.recordRef
                    return (
                      <Button
                        key={entry.record.recordRef}
                        onClick={() => (here ? open(item) : onDuplicate(entry))}
                      >
                        {entry.record.number} · {entry.record.title || t('untitled')}{' '}
                        {here && t('thisRecord')}
                        <small>{entry.path}</small>
                      </Button>
                    )
                  })}
                </>
              ) : (
                <Button onClick={() => open(item)}>
                  {item.reason === 'missing-field'
                    ? 'record.md · ' +
                      t(
                        item.field === 'Current summary' || item.field === 'Title'
                          ? 'sourceFile'
                          : 'currentSummary',
                      )
                    : 'record.md · L' + item.line}
                </Button>
              )}
            </div>
          ),
      )}
    </details>
  )
}

function Source({ active, close }: { active: ImportDiagnostic | null; close: () => void }) {
  const { t } = useTranslation()
  const { detail, issues, open } = useContext(Context)!
  const dialog = useRef<HTMLDialogElement>(null)
  const mark = useRef<HTMLElement>(null)
  const [list, setList] = useState(false)
  const index = active ? issues.indexOf(active) : -1
  const lines = detail.text.split(/\r?\n/)
  const row = (active?.line ?? 1) - 1
  useLayoutEffect(() => {
    const el = dialog.current!
    el.showModal()
    return () => el.close()
  }, [])
  useLayoutEffect(() => {
    mark.current?.scrollIntoView({ block: 'center' })
  }, [index, list])
  return (
    <dialog ref={dialog} className="warning-source" aria-label={t('sourceFile')} onCancel={close}>
      <div className="source-toolbar">
        <Button onClick={close}>
          <span className="icon i-lucide-arrow-left" aria-hidden="true" />
          {t('backRecord')}
        </Button>
        <span>{issues[0]?.file ?? 'record.md'}</span>
        {active && issues.length > 1 && (
          <>
            <Button
              disabled={index === 0}
              aria-label={t('previousIssue')}
              onClick={() => open(issues[index - 1])}
            >
              ↑
            </Button>
            <Button aria-expanded={list} onClick={() => setList(!list)}>
              {index + 1} / {issues.length}
            </Button>
            <Button
              disabled={index === issues.length - 1}
              aria-label={t('nextIssue')}
              onClick={() => open(issues[index + 1])}
            >
              ↓
            </Button>
          </>
        )}
      </div>
      {list && (
        <Index
          current={active ?? undefined}
          select={(item) => {
            setList(false)
            open(item)
          }}
        />
      )}
      <pre
        onCopy={(event) => {
          if (!active) return
          const selection = window.getSelection()
          if (selection?.rangeCount !== 1) return
          const range = selection.getRangeAt(0)
          if (!event.currentTarget.contains(range.commonAncestorContainer)) return
          const copy = range.cloneContents()
          copy.querySelector('.inline-issue')?.remove()
          event.clipboardData.setData('text/plain', copy.textContent ?? '')
          event.preventDefault()
        }}
      >
        {!active ? (
          detail.text
        ) : (
          <>
            {row > 0 && lines.slice(0, row).join('\n') + '\n'}
            <mark ref={mark}>{lines[row]}</mark>
            <span className="inline-issue">
              <FieldMessage issue={active} />
            </span>
            {row < lines.length - 1 && '\n'}
            {lines.slice(row + 1).join('\n')}
          </>
        )}
      </pre>
    </dialog>
  )
}

export function FieldWarnings({
  detail,
  children,
  onDuplicate,
}: {
  detail: RecordDetail
  children: ReactNode
  onDuplicate: Warnings['onDuplicate']
}) {
  const [selection, setSelection] = useState<{
    detail: RecordDetail
    active: ImportDiagnostic | null
  }>()
  const issues = detail.diagnostics.toSorted(
    (a, b) =>
      sections.indexOf(sectionOf(a)) - sections.indexOf(sectionOf(b)) ||
      (a.line ?? 0) - (b.line ?? 0),
  )
  // A refresh creates new diagnostic objects even when the source is unchanged.
  if (selection && selection.detail !== detail) {
    const { active } = selection
    const match = active
      ? restoreItem(
          selection.detail.diagnostics,
          issues,
          active,
          (a, b) =>
            a.line === b.line &&
            a.field === b.field &&
            a.code === b.code &&
            a.reason === b.reason &&
            a.reference === b.reference,
        )
      : null
    setSelection(
      selection.detail.text === detail.text && match !== undefined
        ? { detail, active: match }
        : undefined,
    )
  }
  return (
    <Context.Provider
      value={{ detail, issues, onDuplicate, open: (active) => setSelection({ detail, active }) }}
    >
      {children}
      {selection?.detail === detail && (
        <Source active={selection.active} close={() => setSelection(undefined)} />
      )}
    </Context.Provider>
  )
}
