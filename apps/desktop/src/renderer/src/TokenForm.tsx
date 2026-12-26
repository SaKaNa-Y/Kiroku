import { useId, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import './token-form.css'

export function TokenForm({
  submit,
  busy,
  onHelp,
  remember,
  setRemember,
}: {
  submit: (token: string, remember: boolean) => void
  busy: boolean
  onHelp: (open: boolean) => void
  remember: boolean
  setRemember: (remember: boolean) => void
}) {
  const { t } = useTranslation()
  const input = useRef<HTMLInputElement>(null)
  const toggle = useRef<HTMLButtonElement>(null)
  const id = useId()
  const [filled, setFilled] = useState(false)
  const [visible, setVisible] = useState(false)
  const [help, setHelp] = useState(false)

  function showHelp(open: boolean) {
    setHelp(open)
    onHelp(open)
    if (!open) toggle.current?.focus()
  }

  return (
    <>
      <form
        className="token-form"
        onSubmit={(event) => {
          event.preventDefault()
          const field = input.current
          if (busy || !field) return
          const token = field.value.trim()
          field.value = ''
          setVisible(false)
          setFilled(false)
          if (token) submit(token, remember)
        }}
      >
        <div className="token-label">
          <label htmlFor={id}>{t('tokenForm.label')}</label>
          <span>GitHub.com</span>
        </div>
        <div className="token-field">
          <span aria-hidden="true" className="icon i-lucide-key-round" />
          <input
            ref={input}
            id={id}
            type={visible ? 'text' : 'password'}
            autoComplete="off"
            spellCheck={false}
            disabled={busy}
            placeholder={t('tokenForm.paste')}
            onChange={(event) => setFilled(Boolean(event.currentTarget.value.trim()))}
          />
          <button
            type="button"
            aria-label={visible ? t('tokenForm.hide') : t('tokenForm.show')}
            disabled={busy}
            onClick={() => setVisible(!visible)}
          >
            <span
              aria-hidden="true"
              className={visible ? 'icon i-lucide-eye-off' : 'icon i-lucide-eye'}
            />
          </button>
        </div>
        <div className="token-storage">
          <input
            id={id + '-remember'}
            aria-describedby={id + '-storage'}
            type="checkbox"
            checked={remember}
            disabled={busy}
            onChange={(event) => setRemember(event.currentTarget.checked)}
          />
          <label htmlFor={id + '-remember'}>{t('tokenForm.remember')}</label>
          <p id={id + '-storage'}>{remember ? t('tokenForm.encrypted') : t('tokenForm.session')}</p>
        </div>
        <button className="token-verify" type="submit" disabled={busy || !filled}>
          {busy ? t('tokenForm.verifying') : t('tokenForm.verify')}
          <span aria-hidden="true" className="icon i-lucide-arrow-right" />
        </button>
        <button
          type="button"
          className="token-help"
          ref={toggle}
          aria-expanded={help}
          aria-controls={id + '-guide'}
          onClick={() => showHelp(!help)}
        >
          <span aria-hidden="true" className="icon i-lucide-book-open" />
          {t('tokenForm.help')}
          <span aria-hidden="true" className="icon i-lucide-chevron-down" />
        </button>
      </form>
      <TokenGuide id={id + '-guide'} open={help} close={() => showHelp(false)} />
    </>
  )
}

function TokenGuide({ id, open, close }: { id: string; open: boolean; close: () => void }) {
  const { t } = useTranslation()
  const [classic, setClassic] = useState(false)
  const [opening, setOpening] = useState(false)
  const [failed, setFailed] = useState(false)

  async function create() {
    setOpening(true)
    setFailed(false)
    try {
      const result = await window.kiroku.openTokenForm({
        type: classic ? 'classic' : 'fine-grained',
      })
      setFailed(result.status === 'error')
    } catch {
      setFailed(true)
    } finally {
      setOpening(false)
    }
  }

  return (
    <aside className="token-guide" id={id} hidden={!open} aria-labelledby={id + '-heading'}>
      <div className="token-guide-title">
        <h2 id={id + '-heading'}>{t('tokenForm.heading')}</h2>
        <button type="button" onClick={close} aria-label={t('tokenForm.close')}>
          <span aria-hidden="true" className="icon i-lucide-x" />
        </button>
      </div>
      <div className="token-types">
        {[false, true].map((isClassic) => (
          <button
            key={String(isClassic)}
            type="button"
            aria-pressed={classic === isClassic}
            disabled={opening}
            onClick={() => {
              setClassic(isClassic)
              setFailed(false)
            }}
          >
            {isClassic ? t('tokenForm.classic') : t('tokenForm.fine')}
          </button>
        ))}
      </div>
      <ol>
        <li>
          <strong>{t('tokenForm.open')}</strong>
          {t('tokenForm.name')}
        </li>
        <li>
          <strong>{t('tokenForm.choose')}</strong>
          <div className="token-guidance">
            <span aria-hidden={classic}>{t('tokenForm.records')}</span>
            <span aria-hidden={!classic}>{t('tokenForm.scopes')}</span>
          </div>
        </li>
        <li>
          <strong>{t('tokenForm.return')}</strong>
          {t('tokenForm.generate')}
        </li>
      </ol>
      <button className="token-create" type="button" disabled={opening} onClick={create}>
        {t('tokenForm.create')}
        <span aria-hidden="true" className="icon i-lucide-arrow-up-right" />
      </button>
      {failed && <p role="alert">{t('tokenForm.failed')}</p>}
    </aside>
  )
}
