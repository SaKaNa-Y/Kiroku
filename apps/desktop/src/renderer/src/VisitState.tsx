import { createContext, useContext, useLayoutEffect, useState } from 'react'
import type { Visit } from './visits'
import type { RefObject } from 'react'
export const VisitContext = createContext<Visit | undefined>(undefined)
// Persist committed values only. A visit can be remounted after a folder switch.
export function useVisitState<T>(key: string, initial: T | (() => T)) {
  const visit = useContext(VisitContext)
  const [value, setValue] = useState<T>(() =>
    visit?.slots.has(key)
      ? (visit.slots.get(key) as T)
      : typeof initial === 'function'
        ? (initial as () => T)()
        : initial,
  )
  useLayoutEffect(() => {
    visit?.slots.set(key, value)
  }, [key, visit, value])
  return [value, setValue] as const
}

export function useVisitPosition(
  ref: RefObject<HTMLElement | null>,
  key: 'article' | 'document',
  ready = true,
  navigation = 0,
) {
  const visit = useContext(VisitContext)
  useLayoutEffect(() => {
    const el = ref.current
    if (!el || !visit || !ready) return
    let position = visit.slots.get(key) as
      | { top: number; open: string[]; navigation: number }
      | undefined
    function chapters() {
      return Array.from(el!.querySelectorAll<HTMLDetailsElement>('details.record-chapter'))
    }
    if (position?.navigation === navigation) {
      for (const node of chapters()) node.open = position.open.includes(node.className)
      el.scrollTop = position.top
    }
    function save() {
      if (!el?.clientHeight || !visit) return
      position = {
        navigation,
        top: el.scrollTop,
        // Focus temporarily expands all sections. Keep the reader's own choices.
        open: el.closest('.reader[data-focus="true"]')
          ? (position?.open ?? [])
          : chapters()
              .filter((n) => n.open)
              .map((n) => n.className),
      }
      visit.slots.set(key, position)
      if (key === 'article') {
        const top = el.getBoundingClientRect().top
        const current = chapters().find((n) => {
          const rect = n.getBoundingClientRect()
          return n.open && rect.top <= top + 80 && rect.bottom > top + 45
        })
        const heading = current
          ? current.querySelector('summary b')
          : Array.from(el.querySelectorAll<HTMLElement>('[data-original] [data-heading]')).findLast(
              (node) => node.getBoundingClientRect().top <= top + 80,
            )
        visit.location = heading?.textContent.trim().slice(0, 70) ?? ''
      }
    }
    el.addEventListener('scroll', save)
    el.addEventListener('toggle', save, true)
    return () => {
      save()
      el.removeEventListener('scroll', save)
      el.removeEventListener('toggle', save, true)
    }
  }, [visit, ref, key, ready, navigation])
}
