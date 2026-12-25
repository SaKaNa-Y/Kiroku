import type { Job, Reply } from './highlight'
import { expect, it, vi } from 'vitest'
import { watchBlock } from './queue'

it('prioritizes visible blocks and recovers after a timeout without applying obsolete replies', () => {
  vi.useFakeTimers()
  const workers: TestWorker[] = []
  class TestWorker {
    constructor() {
      workers.push(this)
    }
    onmessage?: (event: { data: Reply }) => void
    postMessage = vi.fn<(job: Job) => void>()
    terminate = vi.fn()
  }
  class Observer {
    constructor(
      private notify: (entries: { isIntersecting: boolean }[]) => void,
      private options?: IntersectionObserverInit,
    ) {}
    observe(element: HTMLElement) {
      this.notify([{ isIntersecting: Boolean(this.options?.rootMargin) || element.id !== 'below' }])
    }
    disconnect() {}
  }
  vi.stubGlobal('Worker', TestWorker)
  vi.stubGlobal('IntersectionObserver', Observer)
  const show = vi.fn()
  const watch = (id: string) => watchBlock({ id } as HTMLElement, id, 'typescript', show)
  const dispose = [watch('below'), watch('visible'), watch('gone'), watch('below')]
  try {
    dispose[2]()
    vi.advanceTimersByTime(999)
    const first = workers[0]
    const job = first.postMessage.mock.calls[0][0]
    expect(job.source).toBe('visible')
    expect(first.postMessage).toHaveBeenCalledTimes(1)
    expect(show).not.toHaveBeenCalled()
    const lateReply = first.onmessage
    vi.advanceTimersByTime(1)
    expect(first.terminate).toHaveBeenCalled()
    expect(show).toHaveBeenCalledWith('timeout')
    vi.advanceTimersByTime(1)
    const next = workers[1]
    const second = next.postMessage.mock.calls[0][0]
    expect(second.source).toBe('below')
    lateReply?.({ data: { id: job.id, result: 'failure' } })
    next.onmessage?.({ data: { id: job.id, result: 'failure' } })
    expect(show).toHaveBeenCalledTimes(1)
    next.onmessage?.({ data: { id: second.id, result: 'failure', retire: true } })
    expect(next.terminate).toHaveBeenCalledOnce()
    expect(show).toHaveBeenLastCalledWith('failure')
    vi.advanceTimersByTime(1)
    const recovered = workers[2]
    const third = recovered.postMessage.mock.calls[0][0]
    dispose[3]()
    recovered.onmessage?.({ data: { id: third.id, result: 'failure' } })
    vi.runAllTimers()
    expect(show).toHaveBeenCalledTimes(2)
    expect(next.postMessage).toHaveBeenCalledTimes(1)
  } finally {
    for (const stop of dispose) stop()
    vi.unstubAllGlobals()
    vi.useRealTimers()
  }
})
