import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { maintainer, recommended } from '@kiroku/notification-rules'
import {
  defaults,
  enabledRules,
  ruleSettings,
  safeguards,
  sameSender,
  type Sender,
  supportsAutomatic,
  type CustomRule,
  type InboxOutput,
  type InboxSnapshot,
  type InboxThread,
  type RuleSettings,
} from '../../../shared/inbox'
import { decision, explainable } from './review'
import type { InboxProps } from './model'
import type { Send } from './useFeed'

type Category = (typeof maintainer)[number]
type Preview = NonNullable<InboxOutput['preview']>
interface RuleProps {
  feed: InboxSnapshot
  now: number
  hasDraft?: InboxProps['hasDraft']
  send: Send
  close: () => void
  suggested?: InboxThread
}

function useNames(settings: RuleSettings) {
  const { t } = useTranslation()
  const category = (id: Category) => t(`triage.rule_${id}`)
  const custom = (id: string) =>
    t('triage.customRule', { value: settings.custom.findIndex((r) => r.id === id) + 1 })
  const name = (id: string) =>
    maintainer.includes(id as Category) ? category(id as Category) : custom(id)
  return { category, name }
}

export function RuleStatus({ item }: { item: InboxThread }) {
  const { t } = useTranslation()
  const action = item.ruleAction
  if (!action) return null
  const labels = action.matches.map((id) => {
    const category = maintainer.find((key) => key === id)
    return category ? t(`triage.rule_${category}`) : t('triage.customRules')
  })
  return (
    <small>
      {action.outcome === 'ok'
        ? t('triage.autoHandled')
        : action.outcome === 'unknown'
          ? t('triage.unknown')
          : t('triage.failedItem')}
      {' · '}
      {labels.join(' · ')}
    </small>
  )
}

export function Explanation({
  match,
  settings,
}: {
  match: ReturnType<typeof decision>
  settings: RuleSettings
}) {
  const { t } = useTranslation()
  const { name } = useNames(settings)
  if (!explainable(match)) return null
  const labels = match.matches.map((item) => name(item.id))
  if (match.blocked) labels.push(...match.reasons.map((reason) => t(`triage.protect_${reason}`)))
  else if (match.winner) labels.push(t(`triage.effect_${match.winner.effect}`))
  if (match.caution) labels.push(t(`triage.${match.caution}`))
  return <small>{labels.join(' · ')}</small>
}

function suggestion(item?: InboxThread): CustomRule {
  const conclusion = item?.signals?.facts.conclusion
  return {
    id: crypto.randomUUID(),
    enabled: true,
    effect: 'fold',
    repo: item?.repo,
    type: item?.kind,
    reason: item?.reason,
    author: item?.signals?.facts.author,
    workflow: item?.signals?.facts.workflow,
    category: conclusion === 'cancelled' || conclusion === 'success' ? conclusion : undefined,
  }
}

function Conditions({
  rule,
  change,
  remove,
}: {
  rule: CustomRule
  change: (rule: CustomRule) => void
  remove: () => void
}) {
  const { t } = useTranslation()
  const { category } = useNames(defaults)
  return (
    <section className="triage-conditions">
      <label>
        {t('triage.condition')}
        <select
          aria-label={t('triage.condition')}
          value={rule.category ?? ''}
          onChange={(event) =>
            change({ ...rule, category: (event.target.value as Category) || undefined })
          }
        >
          <option value="">{t('triage.any')}</option>
          {maintainer.map((id) => (
            <option key={id} value={id}>
              {category(id)}
            </option>
          ))}
        </select>
      </label>
      <label>
        {t('triage.effect')}
        <select
          aria-label={t('triage.effect')}
          value={rule.effect}
          onChange={(event) =>
            change({ ...rule, effect: event.target.value as CustomRule['effect'] })
          }
        >
          {(['fold', 'label', 'review'] as const).map((id) => (
            <option key={id} value={id}>
              {t(`triage.effect_${id}`)}
            </option>
          ))}
        </select>
      </label>
      {(['repo', 'type', 'reason', 'author'] as const).map((field) => (
        <label key={field}>
          {t(`triage.${field}`)}
          <input
            placeholder={t('triage.any')}
            value={rule[field] ?? ''}
            maxLength={field === 'repo' ? 200 : 100}
            onChange={(event) => change({ ...rule, [field]: event.target.value || undefined })}
          />
        </label>
      ))}
      {(['workflow', 'olderThanDays'] as const).map((field) => (
        <label key={field}>
          {t(`triage.${field}`)}
          <input
            type="number"
            min={1}
            placeholder={t('triage.any')}
            value={rule[field] ?? ''}
            onChange={(event) =>
              change({
                ...rule,
                [field]: event.target.value ? Number(event.target.value) : undefined,
              })
            }
          />
        </label>
      ))}
      <button onClick={remove}>{t('triage.removeRule')}</button>
    </section>
  )
}

export function Rules({ feed, now, hasDraft, close, send, suggested }: RuleProps) {
  const { t } = useTranslation()
  const original = feed.settings ?? defaults
  const [settings, set] = useState<RuleSettings>(() =>
    suggested
      ? {
          ...original,
          enabled: true,
          custom: [...original.custom, suggestion(suggested)],
        }
      : original,
  )
  const [preview, setPreview] = useState<Preview>()
  const [remember, setRemember] = useState(false)
  const [away, setAway] = useState(false)
  const [proposed, setProposed] = useState<InboxOutput['senderPreview']>()
  const [problem, setProblem] = useState(false)
  const [working, setWorking] = useState(false)
  const parsed = ruleSettings.safeParse(settings)
  const valid = parsed.success
  const changed = !parsed.success || JSON.stringify(parsed.data) !== JSON.stringify(original)
  const { name, category } = useNames(settings)
  const rules = enabledRules(settings)
  const reviewing = rules.find((rule) => rule.id === preview?.id)
  const preset = settings.preset === 'recommended' ? recommended : maintainer
  const active = feed.threads.filter((item) => !item.done && !item.detached)
  const source = active.find((item) => item.id === suggested?.id)
  const senders = settings.senders ?? []
  const identities = active.flatMap((item) => item.signals?.identities ?? [])
  const results = active.map((item) => {
    const candidate = item === source && proposed ? { ...item, signals: proposed } : item
    return { item: candidate, match: decision(candidate, settings, now, hasDraft) }
  })
  const matches = results.filter(({ match }) => match.winner)
  const blocked = matches.filter(({ match }) => match.blocked).length
  const insufficient = results.filter(({ match }) => !match.winner && match.incomplete).length
  async function apply(request: Parameters<Send>[0]) {
    setWorking(true)
    setRemember(false)
    setAway(false)
    setPreview(undefined)
    try {
      let reply = await send(request)
      if (request.kind === 'rules' && request.settings.enabled && reply.outcome === 'ok')
        reply = await send({ kind: 'inspect' })
      if (request.kind === 'inspect' && request.id && reply.outcome === 'ok') {
        const author = reply.snapshot?.threads.find((row) => row.id === request.id)?.signals?.facts
          .author
        const selected = settings.custom.find(
          (rule) => !original.custom.some((old) => old.id === rule.id),
        )
        if (author && selected && !selected.author) custom({ ...selected, author })
      }
      setProposed(reply.senderPreview)
      setPreview(reply.preview)
      setProblem(reply.outcome !== 'ok')
    } catch {
      setProblem(true)
    } finally {
      setWorking(false)
    }
  }
  function amend(change: Partial<RuleSettings>) {
    setPreview(undefined)
    setProposed(undefined)
    set({ ...settings, ...change })
  }
  function custom(rule: CustomRule) {
    amend({ custom: settings.custom.map((entry) => (entry.id === rule.id ? rule : entry)) })
  }
  function addSender(entry: Sender) {
    const selected = settings.custom.find(
      (rule) => !original.custom.some((saved) => saved.id === rule.id),
    )
    const category: CustomRule['category'] = entry.role === 'updater' ? 'dependency' : 'report'
    amend({
      senders: [...senders, entry],
      custom: settings.custom.map((rule) =>
        rule === selected && !rule.category ? { ...rule, category } : rule,
      ),
    })
    if (source)
      void apply({
        kind: 'previewSender',
        sender: entry,
        id: source.id,
        activity: source.activity,
        updatedAt: source.updatedAt,
      })
  }
  function senderLabel(entry: Sender) {
    const current = identities.find((candidate) => sameSender(candidate, entry)) ?? entry
    return [
      current.repo,
      current.login,
      t(`triage.actor_${current.type}`),
      t(`triage.role_${current.role}`),
    ].join(' · ')
  }
  function toggle<T>(array: T[], id: T) {
    return array.includes(id) ? array.filter((value) => value !== id) : [...array, id]
  }

  return (
    <section className="triage-reader" aria-label={t('triage.noise')}>
      <div className="triage-reader-bar">
        <button onClick={close}>{t('triage.back')}</button>
        {changed && (
          <button
            disabled={!valid || working}
            className="triage-primary"
            onClick={() => void apply({ kind: 'rules', settings })}
          >
            {t('triage.apply')}
          </button>
        )}
      </div>
      <div className="triage-detail triage-rules">
        <h2>{t('triage.noise')}</h2>
        <p>{t('triage.noiseInfo')}</p>
        <fieldset disabled={working}>
          <label>
            <input
              type="checkbox"
              checked={settings.enabled}
              onChange={() => amend({ enabled: !settings.enabled })}
            />
            {t('triage.enableNoise')}
          </label>
          {settings.enabled && (
            <>
              <label>
                {t('triage.preset')}
                <select
                  aria-label={t('triage.preset')}
                  value={settings.preset}
                  onChange={(e) =>
                    amend({ preset: e.target.value as RuleSettings['preset'], disabled: [] })
                  }
                >
                  <option value="recommended">{t('triage.recommended')}</option>
                  <option value="maintainer">{t('triage.maintainer')}</option>
                </select>
              </label>
              {preset.map((id) => (
                <label key={id}>
                  <input
                    type="checkbox"
                    checked={!settings.disabled.includes(id)}
                    onChange={() => amend({ disabled: toggle(settings.disabled, id) })}
                  />
                  {category(id)}
                </label>
              ))}
              <details>
                <summary>{t('triage.protections')}</summary>
                <p>{t('triage.alwaysProtected')}</p>
                {safeguards.map((id) => (
                  <label key={id}>
                    <input
                      type="checkbox"
                      checked={settings.protect.includes(id)}
                      onChange={() => amend({ protect: toggle(settings.protect, id) })}
                    />
                    {t(`triage.protect_${id}`)}
                  </label>
                ))}
              </details>
              <details open={source?.kind === 'PullRequest'}>
                <summary>{t('triage.senders')}</summary>
                <p>{t('triage.senderInfo')}</p>
                {senders.map((entry) => (
                  <label key={entry.repositoryId + entry.role + entry.actorId}>
                    <input
                      type="checkbox"
                      checked
                      onChange={() =>
                        amend({ senders: senders.filter((saved) => saved !== entry) })
                      }
                    />
                    {senderLabel(entry)}
                  </label>
                ))}
                {source?.kind === 'PullRequest' && !source.signals?.identities && (
                  <button
                    className="triage-link"
                    onClick={() => void apply({ kind: 'inspect', id: source.id })}
                  >
                    {t('triage.getSenders')}
                  </button>
                )}
                {source?.signals?.identities
                  ?.filter((entry) => !senders.some((saved) => sameSender(saved, entry)))
                  .map((entry) => (
                    <label key={entry.role}>
                      <input type="checkbox" checked={false} onChange={() => addSender(entry)} />
                      {senderLabel(entry)}
                    </label>
                  ))}
              </details>
              <label>
                <input
                  type="checkbox"
                  checked={settings.inspectReports ?? false}
                  onChange={() => amend({ inspectReports: !settings.inspectReports })}
                />
                {t('triage.inspectReports')}
              </label>
              <p>{t('triage.reportInfo')}</p>
              <h3>{t('triage.customRules')}</h3>
              {settings.custom.map((rule) => (
                <details
                  key={rule.id}
                  open={!!suggested && !original.custom.some((r) => r.id === rule.id)}
                >
                  <summary>
                    {name(rule.id)} · {rule.repo || t('triage.any')} ·{' '}
                    {t(`triage.effect_${rule.effect}`)}
                  </summary>
                  <label>
                    <input
                      type="checkbox"
                      checked={rule.enabled}
                      onChange={() => custom({ ...rule, enabled: !rule.enabled })}
                    />
                    {t('triage.ruleEnabled')}
                  </label>
                  <Conditions
                    rule={rule}
                    change={custom}
                    remove={() => amend({ custom: settings.custom.filter((r) => r !== rule) })}
                  />
                </details>
              ))}
              <button
                className="triage-link"
                disabled={settings.custom.length >= 100}
                onClick={() => amend({ custom: [...settings.custom, suggestion()] })}
              >
                {t('triage.addRule')}
              </button>
              {!valid && <p role="alert">{t('triage.badRule')}</p>}
              <h3>{t('triage.preview')}</h3>
              <p role="status">
                {t('triage.matches', { eligible: matches.length - blocked, blocked, insufficient })}
              </p>
              {original.enabled && (
                <button
                  disabled={changed}
                  className="triage-link"
                  onClick={() => void apply({ kind: 'inspect' })}
                >
                  {t('triage.inspect')}
                </button>
              )}
              {results
                .filter(({ match }) => explainable(match))
                .map(({ item, match }) => (
                  <div key={item.id} className="triage-rule-result">
                    <strong>{item.title}</strong>
                    <Explanation match={match} settings={settings} />
                    <small>
                      {[
                        item.repo,
                        item.kind,
                        item.reason,
                        item.signals?.facts.author,
                        item.signals?.facts.workflow &&
                          t('triage.workflow') + ' ' + item.signals.facts.workflow,
                        item.signals?.facts.conclusion,
                      ]
                        .filter(Boolean)
                        .join(' · ')}
                    </small>
                  </div>
                ))}
              <h3>{t('triage.autoDone')}</h3>
              <p>{t('triage.grants')}</p>
              {!!feed.reviewGrants?.length && !changed && (
                <section className="triage-grant">
                  <h3>{t('triage.reviewGrants')}</h3>
                  <p>{t('triage.grantChanged')}</p>
                  {feed.reviewGrants.map(({ id, remember, away }) => (
                    <div key={id} className="triage-line">
                      <span>
                        {name(id)} ·{' '}
                        {away
                          ? t('triage.includeAway')
                          : remember
                            ? t('triage.savedGrant')
                            : t('triage.sessionGrant')}
                      </span>
                      <button
                        className="triage-link"
                        onClick={() => void apply({ kind: 'revoke', id })}
                      >
                        {t('triage.forgetChoice')}
                      </button>
                    </div>
                  ))}
                </section>
              )}
              <p>{t('triage.limits')}</p>
              {!feed.canAuthorize && <p>{t('triage.cannotAuthorize')}</p>}
              {!changed &&
                feed.canAuthorize &&
                rules.map((rule) => {
                  const granted = feed.grants?.includes(rule.id)
                  if (!supportsAutomatic(rule)) return null
                  const needsMatch =
                    !granted &&
                    ['push', 'report', 'dependency'].includes(rule.category ?? '') &&
                    !matches.some(({ match }) => !match.blocked && match.winner?.id === rule.id)
                  return (
                    <div key={rule.id} className="triage-line">
                      <span>
                        {name(rule.id)}
                        {granted &&
                          ' · ' +
                            (feed.handleAway?.includes(rule.id)
                              ? t('triage.includeAway')
                              : feed.remembered?.includes(rule.id)
                                ? t('triage.savedGrant')
                                : t('triage.sessionGrant'))}
                        {needsMatch && ' · ' + t('triage.needMatch')}
                      </span>
                      <button
                        className="triage-link"
                        disabled={needsMatch}
                        aria-label={
                          name(rule.id) +
                          ' · ' +
                          (granted ? t('triage.revoke') : t('triage.authorize'))
                        }
                        onClick={() =>
                          void apply({ kind: granted ? 'revoke' : 'preview', id: rule.id })
                        }
                      >
                        {granted ? t('triage.revoke') : t('triage.authorize')}
                      </button>
                    </div>
                  )
                })}
              {preview && reviewing && (
                <section className="triage-grant">
                  <h3>
                    {name(preview.id)} · {t('triage.autoDone')}
                  </h3>
                  {reviewing.custom && (
                    <p>
                      {[
                        reviewing.category && category(reviewing.category),
                        reviewing.repo,
                        reviewing.type,
                        reviewing.reason,
                        reviewing.workflow && t('triage.workflow') + ' ' + reviewing.workflow,
                        reviewing.author && t('triage.author') + ' ' + reviewing.author,
                        reviewing.olderThanDays &&
                          t('triage.olderThanDays') + ' ' + reviewing.olderThanDays,
                      ]
                        .filter(Boolean)
                        .join(' · ')}
                    </p>
                  )}
                  <p>{t('triage.grantNotice', { value: preview.count })}</p>
                  {feed.canRemember && (
                    <>
                      <label>
                        <input
                          type="checkbox"
                          checked={remember}
                          onChange={(event) => {
                            setRemember(event.target.checked)
                            setAway(false)
                          }}
                        />
                        {t('triage.rememberGrant')}
                      </label>
                      {remember && (
                        <>
                          <label>
                            <input
                              type="checkbox"
                              checked={away}
                              onChange={(event) => setAway(event.target.checked)}
                            />
                            {t('triage.handleAway')}
                          </label>
                          <p>{t('triage.returnPolicy')}</p>
                        </>
                      )}
                    </>
                  )}
                  <button
                    className="triage-primary"
                    onClick={() =>
                      void apply({
                        kind: 'authorize',
                        id: preview.id,
                        preview: preview.token,
                        confirmed: true,
                        remember,
                        away,
                      })
                    }
                  >
                    {t('triage.confirmGrant')}
                  </button>
                  <button onClick={() => setPreview(undefined)}>{t('triage.cancel')}</button>
                </section>
              )}
            </>
          )}
          {problem && <p role="alert">{t('triage.ruleProblem')}</p>}
        </fieldset>
      </div>
    </section>
  )
}
