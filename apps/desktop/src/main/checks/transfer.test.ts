import { expect, it } from 'vitest'
import { LogPool } from './body'
import { Transfer } from './transfer'

const signal = new AbortController().signal

function chunks(...parts: (string | Buffer)[]) {
  return async () =>
    new ReadableStream<Uint8Array>({
      start(controller) {
        for (const part of parts) controller.enqueue(Buffer.from(part))
        controller.close()
      },
    })
}

function create(pool: LogPool, memoryOnly = false) {
  const storage = pool.allocate(memoryOnly)!
  return new Transfer(storage, pool.limits, memoryOnly)
}

it('separates source text from candidates, matches literals and waits for EOF across UTF-8 and CRLF splits', async () => {
  const pool = new LogPool()
  const log = create(pool)
  const code = '猫'
  const bytes = Buffer.from(code)
  await log.begin(
    chunks(
      '##[group]Routes\r',
      '\ninput is 7\r\n2026-12-08T10:01:00.000Z \u001b[31m##[error]AssertionError\u001b[0m\n',
      'Expected 5\nReceived 7\n  at transfer.test.ts:42\n##[endgroup]\n',
      bytes.subarray(0, 1),
      bytes.subarray(1),
      ' [a.*]\n##[error]Process completed with exit code 1.',
    ),
  )
  expect(await log.advance(false, signal)).toMatchObject({
    phase: 'complete',
    lines: 9,
    errors: [{ start: 3, end: 6 }],
    groups: [{ name: 'Routes', start: 1, end: 7 }],
    truncated: false,
  })
  expect((await log.index.rows(8, 1, signal)).rows).toEqual([
    { number: 8, text: '猫 [a.*]', truncated: false },
  ])
  expect((await log.index.rows(3, 1, signal)).rows[0].text).toContain('Z ##[error]AssertionError')
  expect(await log.index.find('[a.*]', 1, signal)).toMatchObject({ hits: [8], partial: false })
  expect(await log.index.find('input.*', 1, signal)).toMatchObject({ hits: [], partial: false })
  await log.close()
  expect(pool.memory).toBe(0)
})

it('confirms only a real EOF, charges each read, applies fresh approval and keeps an unverified prefix separate', async () => {
  const pool = new LogPool({ buffer: 8, pause: 12, stop: 24, batch: 24 })
  const log = create(pool)
  const data = 'abc\ndef\nghi\n'
  const source = chunks(data, 'jkl\nmno\npqr\n')
  await log.begin(source)
  expect(await log.advance(false, signal)).toMatchObject({
    phase: 'approval',
    bytes: 12,
    cumulative: 12,
    lines: 3,
  })
  expect(await log.index.find('absent', 1, signal)).toMatchObject({ partial: true })
  expect(await log.advance(false, signal)).toMatchObject({ phase: 'approval', bytes: 12 })
  expect(log.cancel()).toMatchObject({ phase: 'cancelled' })
  expect(await log.begin(source)).toMatchObject({ verifying: true, bytes: 0, lines: 3 })
  expect(await log.advance(false, signal)).toMatchObject({
    phase: 'approval',
    bytes: 12,
    cumulative: 24,
    lines: 3,
    verifying: false,
  })
  expect(await log.advance(true, signal)).toMatchObject({
    phase: 'complete',
    bytes: 24,
    cumulative: 36,
    lines: 6,
    storage: 'temporary',
  })
  expect(pool.temporary).toBe(24)
  expect((await log.index.rows(1, 6, signal)).rows.map((row) => row.text)).toEqual([
    'abc',
    'def',
    'ghi',
    'jkl',
    'mno',
    'pqr',
  ])
  await log.begin(chunks('abc\nXXX\nghi\n', 'jkl\nmno\npqr\n'))
  expect(await log.advance(false, signal)).toMatchObject({
    phase: 'approval',
    bytes: 12,
    verifying: true,
  })
  expect(await log.advance(true, signal)).toMatchObject({
    phase: 'changed',
    bytes: 24,
    cumulative: 60,
  })
  expect((await log.index.rows(2, 1, signal)).rows[0].text).toBe('def')
  await log.begin(chunks('new\n'), true)
  expect(await log.advance(false, signal)).toMatchObject({
    phase: 'complete',
    lines: 1,
    cumulative: 64,
  })
  expect(pool.temporary).toBe(0)
  await log.close()
})

it('does not call a stopped scan complete, even at a line boundary', async () => {
  const pool = new LogPool({ pause: 8, stop: 12, batch: 16 })
  const log = create(pool)
  await log.begin(chunks('test\nabc', 'def\n', 'more'))
  expect(await log.advance(false, signal)).toMatchObject({ phase: 'approval', lines: 1 })
  expect(await log.advance(true, signal)).toMatchObject({ phase: 'limit', lines: 2, bytes: 12 })
  expect(await log.index.find('more', 1, signal)).toMatchObject({ hits: [], partial: true })
  await log.close()
})

it('keeps earlier files intact on exhaustion, rolls the buffer, and frees both budgets on close', async () => {
  const pool = new LogPool({ memory: 24, buffer: 8, temporary: 12 })
  const first = create(pool)
  const second = create(pool)
  const third = create(pool, true)
  expect(pool.allocate(false)).toBeUndefined()
  const source = chunks('aaa\n', 'bbb\n', 'ccc\n')
  for (const log of [first, second, third]) {
    await log.begin(source)
    await log.advance(false, signal)
  }
  expect(first.progress()).toMatchObject({ storage: 'temporary', first: 1 })
  expect(second.progress()).toMatchObject({ storage: 'fallback', first: 2 })
  expect(third.progress()).toMatchObject({ storage: 'memory', first: 2 })
  expect((await first.index.rows(1, 1, signal)).rows[0].text).toBe('aaa')
  expect((await third.index.rows(1, 1, signal)).rows).toEqual([])
  expect((await third.index.rows(2, 2, signal)).rows.map((row) => row.text)).toEqual(['bbb', 'ccc'])
  expect(await third.index.find('aaa', 1, signal)).toMatchObject({ hits: [], partial: true })
  await Promise.all([first.close(), second.close(), third.close()])
  expect([pool.temporary, pool.memory]).toEqual([0, 0])
})

it('bounds giant lines, marks incomplete indexes, and treats an exit code as an unknown location', async () => {
  const log = create(new LogPool())
  await log.begin(
    chunks(
      '##[group]broken\n',
      'x'.repeat(30_000),
      'y'.repeat(20_000),
      '\n##[error]Process completed with exit code 1.\n',
    ),
  )
  expect(await log.advance(false, signal)).toMatchObject({
    lines: 3,
    errors: [],
    groups: [],
    truncated: true,
  })
  const [row] = (await log.index.rows(2, 1, signal)).rows
  expect(row.truncated).toBe(true)
  expect(row.text).toHaveLength(16384)
  expect(await log.index.find('y', 1, signal)).toMatchObject({ partial: true })
  await log.close()
})

it('interrupts an outstanding read and never treats a cancelled read as EOF', async () => {
  const log = create(new LogPool())
  let cancelled = false
  await log.begin(
    async () =>
      new ReadableStream({
        cancel() {
          cancelled = true
        },
      }),
  )
  const pending = log.advance(false, signal)
  log.cancel()
  expect(await pending).toMatchObject({ phase: 'cancelled' })
  expect(cancelled).toBe(true)
  await log.close()
})

it('returns complete lines while the next packet is still pending, without finishing a partial UTF-8 sequence', async () => {
  const log = create(new LogPool())
  let source!: ReadableStreamDefaultController<Uint8Array>
  const split = Buffer.from('猫')
  await log.begin(
    async () =>
      new ReadableStream({
        start(controller) {
          source = controller
          controller.enqueue(Buffer.concat([Buffer.from('first\n'), split.subarray(0, 2)]))
        },
      }),
  )
  try {
    const snapshot = await Promise.race([
      log.advance(false, signal),
      new Promise((resolve) => setTimeout(() => resolve('blocked'), 500)),
    ])
    expect(snapshot).toMatchObject({ phase: 'reading', lines: 1 })
    source.enqueue(split.subarray(2))
    source.close()
    expect(await log.advance(false, signal)).toMatchObject({ phase: 'complete', lines: 2 })
    expect((await log.index.rows(2, 1, signal)).rows[0].text).toBe('猫')
  } finally {
    await log.close()
  }
})

it('matches a byte prefix including an unfinished line before reusing received text', async () => {
  const pool = new LogPool({ batch: 6 })
  const log = create(pool)
  await log.begin(chunks('one\ntw', 'o\n'))
  expect(await log.advance(false, signal)).toMatchObject({ lines: 1, phase: 'reading' })
  log.cancel()
  await log.begin(chunks('one\ntwo\n'))
  await log.advance(false, signal)
  expect(await log.advance(false, signal)).toMatchObject({
    phase: 'complete',
    lines: 2,
    cumulative: 14,
  })
  expect((await log.index.rows(1, 2, signal)).rows.map((row) => row.text)).toEqual(['one', 'two'])
  await log.close()
})

it('splits a byte stream exactly at the approval and stop boundaries', async () => {
  const log = create(new LogPool({ batch: 16, pause: 8, stop: 12 }))
  const stream = new ReadableStream({
    type: 'bytes',
    start(controller) {
      controller.enqueue(new TextEncoder().encode('one\ntwo\ntri\nmore'))
      controller.close()
    },
  })
  await log.begin(async () => stream)
  expect(await log.advance(false, signal)).toMatchObject({
    phase: 'approval',
    bytes: 8,
    cumulative: 8,
    lines: 2,
  })
  expect(await log.advance(true, signal)).toMatchObject({
    phase: 'limit',
    bytes: 12,
    cumulative: 12,
    lines: 3,
  })
  await log.close()
})

it('groups the assertion immediately after a failure heading without merging separate diagnostics', async () => {
  const log = create(new LogPool())
  await log.begin(
    chunks(
      'FAIL transfer.test.ts\nAssertionError: 5 != 7\nExpected: 5\nReceived: 7\nError: different\n',
    ),
  )
  expect(await log.advance(false, signal)).toMatchObject({
    errors: [
      { start: 1, end: 4 },
      { start: 5, end: 5 },
    ],
  })
  await log.close()
})

it('retains the chosen line and consecutive earlier and later pages within the UTF-8 text budget', async () => {
  const log = create(new LogPool())
  const rows = Array.from({ length: 500 }, (_, i) => {
    const line = i + 1
    if (line === 1) return '##[group]Tests'
    if (line === 451) return '##[endgroup]'
    return (line === 299 ? '##[error]' : '') + '猫'.repeat(3000)
  })
  await log.begin(chunks(...rows.map((row) => row + '\n')))
  let data = await log.advance(false, signal)
  while (data.phase === 'reading') data = await log.advance(false, signal)
  expect(data.groups).toEqual([{ name: 'Tests', start: 1, end: 451 }])
  expect(data.errors).toEqual([{ start: 299, end: 299 }])
  const center = (await log.index.rows(200, 200, signal, 299)).rows
  expect(center.some((row) => row.number === 299)).toBe(true)
  const first = center[0].number
  const last = center.at(-1)!.number
  const earlier = (await log.index.rows(first - 200, 200, signal, first - 1)).rows
  const later = (await log.index.rows(last + 1, 451 - last, signal, last + 1)).rows
  expect(earlier.at(-1)!.number).toBe(first - 1)
  expect(later[0].number).toBe(last + 1)
  for (const page of [earlier, center, later]) {
    expect(page.reduce((sum, row) => sum + Buffer.byteLength(row.text), 0)).toBeLessThanOrEqual(
      96 * 1024,
    )
    expect(page.map((row) => row.number)).toEqual(page.map((_, i) => page[0].number + i))
  }
  await log.close()
})
