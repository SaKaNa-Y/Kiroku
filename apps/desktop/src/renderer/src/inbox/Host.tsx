import { Dialog } from '@base-ui/react/dialog'
import { useEffect, useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import type { CollectionView } from '../../../shared/bridge'
import { useGitHub } from '../GitHubProvider'
import { NotificationChecks } from '../checks'
import { useSettingsDialog } from '../GitHubSettings'
import { InboxNavigation, type Mode } from './button'
import { Inbox } from './index'
import { counts, entries } from './model'
import { Conversation, RecordPassage, type Passage } from './Read'
import { useRecordInbox } from './records'
import { useFeed } from './useFeed'
import './host.css'

const resumeKey = 'kiroku.inbox-page.v1'
function rememberedPage() {
  try {
    return localStorage.getItem(resumeKey)
  } catch {
    return null
  }
}

export function InboxScope({
  collection,
  children,
}: {
  collection?: CollectionView
  children: ReactNode
}) {
  const { account, offline } = useGitHub()
  const owner = account?.state === 'connected' ? account : undefined
  const [requested, open] = useState<Mode>()
  const [resume, remember] = useState(rememberedPage)
  const accountPage = owner && !owner.sessionOnly ? 'github/' + owner.version : undefined
  const localPage = collection?.inboxScope ? 'records/' + collection.inboxScope : undefined
  const mode =
    requested ?? (resume && (resume === accountPage || resume === localPage) ? 'inbox' : undefined)
  useEffect(() => {
    if (mode !== 'inbox') return
    const page = accountPage ?? localPage
    if (!page) return
    try {
      localStorage.setItem(resumeKey, page)
    } catch {
      /* Navigation is still available in this session. */
    }
  }, [mode, accountPage, localPage])
  const [paused, pause] = useState(false)
  const [passage, read] = useState<Passage>()
  const [now, tick] = useState(Date.now)
  const [, showSettings] = useSettingsDialog()
  const { t } = useTranslation()
  const client = useFeed(offline ? undefined : owner, paused)
  const { feed, asleep, revision } = client
  const records = useRecordInbox(collection, (recordRef, line, displayed, evidence, correction) => {
    if (collection)
      read({ viewId: collection.viewId, recordRef, line, displayed, evidence, correction })
  })
  useEffect(() => {
    const check = () => tick(Date.now())
    const timer = window.setInterval(check, 15000)
    window.addEventListener('focus', check)
    return () => {
      clearInterval(timer)
      window.removeEventListener('focus', check)
    }
  }, [])
  const scope = JSON.stringify([
    collection?.viewId,
    mode,
    owner?.version,
    revision,
    asleep,
    offline,
  ])
  const [previous, setPrevious] = useState(scope)
  if (previous !== scope) {
    setPrevious(scope)
    read(undefined)
  }
  const total = counts(
    entries(feed, records),
    Math.max(now, feed?.receivedAt ?? 0),
    feed?.unavailableReminders,
  )
  const partial = !!feed?.permissions.read && feed.partial
  const github = !feed?.permissions.read
    ? undefined
    : partial
      ? (feed.lastComplete?.count ?? (total.github || undefined))
      : total.github
  const enabled = !!(records || owner)
  return (
    <InboxNavigation.Provider
      value={{
        enabled,
        local: records,
        open(next) {
          if (next === 'rules') showSettings(false)
          open(next)
        },
        github,
        reviewGrants: !!feed?.reviewGrants?.length,
        partial,
        asOf: partial ? feed?.lastComplete?.at : undefined,
        records: records && total.records,
        due: total.due,
      }}
    >
      {children}
      <Dialog.Root
        open={enabled && !!mode}
        onOpenChange={(next) => {
          if (!next) {
            open(undefined)
            remember(null)
            try {
              localStorage.removeItem(resumeKey)
            } catch {
              /* No persisted navigation. */
            }
          }
        }}
      >
        <Dialog.Portal>
          <Dialog.Popup className="inbox-window">
            <header className="work-toolbar">
              <Dialog.Close className="work-back" aria-label={t('work.exit')}>
                <span className="icon i-lucide-arrow-left" aria-hidden /> Kiroku
              </Dialog.Close>
              <Dialog.Title>
                <span className="icon i-lucide-inbox" aria-hidden />
                {t('triage.title')}
                {owner && <small>@{owner.login}</small>}
              </Dialog.Title>
              {offline && owner && <small>{t('gh.offline')}</small>}
            </header>
            {mode && !asleep && (
              <Inbox
                key={JSON.stringify([owner?.version, offline])}
                account={offline ? undefined : owner}
                client={client}
                pausePolling={pause}
                records={records}
                initialView={mode === 'inbox' ? undefined : mode}
                initialSource={mode === 'rules' ? 'github' : undefined}
                renderReader={
                  owner && !offline
                    ? (item, displayed, unavailable) =>
                        !item.target ? (
                          <NotificationChecks account={owner} item={item} displayed={displayed} />
                        ) : (
                          <Conversation
                            account={owner}
                            item={item}
                            collection={collection}
                            displayed={displayed}
                            unavailable={unavailable}
                          />
                        )
                    : undefined
                }
              />
            )}
            {passage && collection?.viewId === passage.viewId && (
              <RecordPassage passage={passage} close={() => read(undefined)} />
            )}
          </Dialog.Popup>
        </Dialog.Portal>
      </Dialog.Root>
    </InboxNavigation.Provider>
  )
}
