import { Popover } from '@base-ui/react/popover'
import { useLayoutEffect, useState } from 'react'
import type { RefObject } from 'react'
import { useTranslation } from 'react-i18next'
import { useWindowWidth } from './ReaderLayout'
import './focus.css'

function chapters(article: HTMLElement) {
  return Array.from(article.querySelectorAll<HTMLDetailsElement>('details.record-chapter'))
}

export function useFocusChapters(
  article: RefObject<HTMLElement | null>,
  focused: boolean,
  identity: string,
) {
  useLayoutEffect(() => {
    const root = article.current
    if (!focused || !root) return
    const items = chapters(root)
    const expanded = items.filter((item) => item.open)
    // Keep the first visible section in place as sections above it change height.
    function adjust(open: boolean) {
      const top = root!.getBoundingClientRect().top
      const anchor = items.find((item) => item.getBoundingClientRect().bottom > top + 100)
      const y = anchor?.getBoundingClientRect().top
      items.forEach((item) => {
        item.open =
          open ||
          expanded.includes(item) ||
          (item === anchor && y !== undefined && y <= top + 48 && !root!.hidden)
      })
      if (anchor && y !== undefined && root!.scrollTop > 0) {
        root!.scrollBy(0, anchor.getBoundingClientRect().top - y)
      }
    }
    adjust(true)
    return () => adjust(false)
  }, [focused, article, identity])
}

export function FocusOutline({ article }: { article: RefObject<HTMLElement | null> }) {
  const { t, i18n } = useTranslation()
  const width = useWindowWidth()
  const [items, setItems] = useState<HTMLDetailsElement[]>([])
  const [active, setActive] = useState(0)
  const [open, setOpen] = useState(false)
  useLayoutEffect(() => {
    const root = article.current
    if (!root) return
    const targets = chapters(root)
    const frame = requestAnimationFrame(() => {
      setItems(targets)
      setOpen(false)
      track()
    })
    function track() {
      const top = root!.getBoundingClientRect().top + 48
      setActive(targets.findLastIndex((item) => item.getBoundingClientRect().top <= top) + 1)
    }
    root.addEventListener('scroll', track)
    return () => {
      cancelAnimationFrame(frame)
      root.removeEventListener('scroll', track)
    }
  }, [article, width, i18n.language])
  const labels = [t('overview'), ...items.map((el) => el.querySelector('summary b')?.textContent)]
  const links = (
    <div
      className="outline"
      onKeyDown={(e) => {
        if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return
        e.preventDefault()
        const buttons = Array.from(e.currentTarget.querySelectorAll('button'))
        const i = buttons.findIndex((el) => el === e.target)
        buttons[(i + (e.key === 'ArrowDown' ? 1 : -1) + buttons.length) % buttons.length].focus()
      }}
    >
      <strong>{t('onPage')}</strong>
      {labels.map((label, i) => (
        <button
          key={i}
          aria-current={i === active ? 'location' : undefined}
          onClick={() => {
            const root = article.current
            if (!root) return
            if (i === 0) root.scrollTo(0, 0)
            else
              root.scrollBy(
                0,
                items[i - 1].getBoundingClientRect().top - root.getBoundingClientRect().top,
              )
            setOpen(false)
            root.focus({ preventScroll: true })
          }}
        >
          {label}
        </button>
      ))}
    </div>
  )
  if (width >= 900) return <aside aria-label={t('outline')}>{links}</aside>
  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger
        className="outline-trigger"
        aria-label={t('outline')}
        openOnHover={width >= 680}
        delay={110}
        closeDelay={240}
      >
        {width < 680 ? (
          <>
            <span className="icon i-lucide-list-tree" aria-hidden="true" />
            {t('outline')}
          </>
        ) : (
          labels.map((_, i) => <i key={i} data-current={active === i} />)
        )}
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Positioner
          side={width < 680 ? 'bottom' : 'left'}
          sideOffset={5}
          className="outline-position"
        >
          <Popover.Popup className="outline-popup" aria-label={t('outline')}>
            {links}
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  )
}
