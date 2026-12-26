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

export function useVisitPosition(ref: RefObject<HTMLElement | null>, key: string, ready = true) {
  const visit = useContext(VisitContext)
  useLayoutEffect(() => {
    const el = ref.current
    if (!el || !visit || !ready) return
    const position = visit.slots.get(key) as { top: number; open: string[] } | undefined
    function chapters() {
      return Array.from(el!.querySelectorAll<HTMLDetailsElement>('details.record-chapter'))
    }
    if (position) {
      for (const node of chapters()) node.open = position.open.includes(node.className)
      el.scrollTop = position.top
    }
    function save() {
      if (!el?.clientHeight || !visit) return
      visit.slots.set(key, {
        top: el.scrollTop,
        open: chapters()
          .filter((n) => n.open)
          .map((n) => n.className),
      })
      if (key === 'article') {
        const top = el.getBoundingClientRect().top
        const current = chapters().filter(
          (n) => n.open && n.getBoundingClientRect().bottom > top + 45,
        )[0]
        visit.location = current?.querySelector('summary')?.textContent.trim().slice(0, 70) ?? ''
      }
    }
    el.addEventListener('scroll', save)
    el.addEventListener('toggle', save, true)
    return () => {
      save()
      el.removeEventListener('scroll', save)
      el.removeEventListener('toggle', save, true)
    }
  }, [visit, ref, key, ready])
}
