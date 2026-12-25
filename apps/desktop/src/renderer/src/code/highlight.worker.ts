import type { Job, Reply } from './highlight'
import { createTokenizer } from './tokenize'

let tokenize: Awaited<ReturnType<typeof createTokenizer>> | undefined
self.onmessage = async ({ data: { id, source, language } }: MessageEvent<Job>) => {
  // A failed module import can stay cached for this worker's lifetime.
  if (!tokenize) {
    try {
      tokenize = await createTokenizer()
    } catch {
      self.postMessage({ id, result: 'failure', retire: true } satisfies Reply)
      return
    }
  }
  try {
    const result = await tokenize(source, language)
    self.postMessage({ id, result } satisfies Reply)
  } catch {
    self.postMessage({ id, result: 'failure' } satisfies Reply)
  }
}
