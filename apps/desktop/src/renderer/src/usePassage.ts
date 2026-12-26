import { useLayoutEffect } from 'react'
import type { RefObject } from 'react'

// Keep a visible paragraph or control below the sticky header as the text reflows.
// Pixel offsets alone drift when earlier paragraphs wrap to a different line count.
function readingTop(root: HTMLElement) {
  const status = root.querySelector<HTMLElement>(':scope > .record-status')
  return status && getComputedStyle(status).position === 'sticky'
    ? status.getBoundingClientRect().bottom
    : root.getBoundingClientRect().top
}

function capture(root: HTMLElement) {
  if (!root.scrollTop) return
  const top = readingTop(root)
  let block: Element = root
  while (block.children.length) {
    const child = Array.from(block.children).find(
      (el) =>
        !el.classList.contains('record-status') && el.getBoundingClientRect().bottom > top + 12,
    )
    if (!child || child.getBoundingClientRect().top > top + 64) break
    block = child
  }
  if (block !== root) return { block, offset: block.getBoundingClientRect().top - top }
}

export function usePassage(ref: RefObject<HTMLElement | null>, kind?: string) {
  useLayoutEffect(() => {
    const root = ref.current
    if (!root) return
    let width = root.clientWidth
    let anchor = capture(root)
    function remember() {
      if (root && root.clientWidth && root.clientWidth === width) anchor = capture(root)
    }
    // Focus can alter wrapping without changing the article width in a narrow window.
    const restore = () => {
      if (!root.clientWidth) return
      width = root.clientWidth
      if (anchor && root.contains(anchor.block) && anchor.block.getClientRects().length) {
        const y = anchor.block.getBoundingClientRect().top - readingTop(root)
        root.scrollBy(0, y - anchor.offset)
      }
      remember()
    }
    const observer = new ResizeObserver(() => {
      if (width !== root.clientWidth) restore()
    })
    const focus = new MutationObserver(restore)
    const reader = root.closest('.reader')
    if (reader) focus.observe(reader, { attributes: true, attributeFilter: ['data-focus'] })
    observer.observe(root)
    root.addEventListener('scroll', remember)
    return () => {
      root.removeEventListener('scroll', remember)
      observer.disconnect()
      focus.disconnect()
    }
  }, [ref, kind])
}
