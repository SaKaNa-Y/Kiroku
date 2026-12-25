import type { Job, Reply, Result } from './highlight'

type Pending = {
  job: Job
  visible: boolean
  accept: (result: Result) => void
}

let worker: Worker | undefined
let active: Pending | undefined
let nextId = 0
const waiting = new Set<Pending>()

// Let all intersection callbacks in the same frame update priorities first.
let scheduled = false
function schedule() {
  if (scheduled || active || !waiting.size) return
  scheduled = true
  setTimeout(dispatch, 0)
}

function dispatch() {
  scheduled = false
  if (active || !waiting.size) return
  const request = Array.from(waiting).find((item) => item.visible) ?? waiting.values().next().value!
  active = request
  waiting.delete(request)
  const timer = setTimeout(() => finish('timeout', true), 1000)
  function finish(result: Result, retire = false) {
    if (active !== request) return
    clearTimeout(timer)
    // Release the source and component callback even when the worker stays idle.
    if (worker) worker.onmessage = worker.onerror = worker.onmessageerror = null
    if (retire) {
      worker?.terminate()
      worker = undefined
    }
    active = undefined
    request.accept(result)
    schedule()
  }
  try {
    worker ??= new Worker(new URL('./highlight.worker.ts', import.meta.url), { type: 'module' })
    worker.onerror = worker.onmessageerror = () => finish('failure', true)
    worker.onmessage = ({ data }: MessageEvent<Reply>) => {
      if (data.id === request.job.id) finish(data.result, data.retire)
    }
    worker.postMessage(request.job)
  } catch {
    finish('failure', true)
  }
}

export function watchBlock(
  element: HTMLElement,
  source: string,
  language: string,
  show: (result: Result) => void,
) {
  let disposed = false
  const request: Pending = {
    job: { id: ++nextId, source, language },
    visible: false,
    accept(result) {
      if (disposed) return
      nearby.disconnect()
      visible.disconnect()
      if (typeof result === 'string') {
        show(result)
        return
      }
      function apply() {
        const selection = document.getSelection()
        if (
          selection &&
          !selection.isCollapsed &&
          selection.rangeCount &&
          selection.getRangeAt(0).intersectsNode(element)
        )
          return
        document.removeEventListener('selectionchange', apply)
        show(result)
      }
      document.addEventListener('selectionchange', apply)
      cancelSelection = () => document.removeEventListener('selectionchange', apply)
      apply()
    },
  }
  let cancelSelection: (() => void) | undefined
  const visible = new IntersectionObserver((entries) => {
    request.visible = entries.at(-1)!.isIntersecting
  })
  const nearby = new IntersectionObserver(
    (entries) => {
      if (disposed || active === request) return
      if (entries.at(-1)!.isIntersecting) waiting.add(request)
      else waiting.delete(request)
      schedule()
    },
    { rootMargin: '400px', scrollMargin: '400px' },
  )
  visible.observe(element)
  nearby.observe(element)
  return () => {
    disposed = true
    waiting.delete(request)
    visible.disconnect()
    nearby.disconnect()
    cancelSelection?.()
  }
}
