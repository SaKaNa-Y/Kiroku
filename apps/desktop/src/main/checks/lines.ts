import { stripVTControlCharacters } from 'node:util'
import { setImmediate } from 'node:timers/promises'
import type { Block, LogRow, Progress } from '../../shared/checks'
import type { LogBody } from './body'

const lineLimit = 16 * 1024
const readSize = 64 * 1024
const maxLocations = 500
const timestamp = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?Z\s+/
const error =
  /^(?:##\[error\]|::error(?: |::)|(?:FAIL(?:ED)?|FATAL|ERROR|panic|AssertionError|TypeError|SyntaxError|ReferenceError|Error|Traceback)\b|✗ |× |❯ )/i
const detail =
  /^(?:at\s|expected\b|received\b|actual\b|assert(?:ion)?\b|difference\b|[+>|^-]\s|❯ |[./\w-]+:\d+)/i
const exit =
  /^(?:##\[error\])?(?:Process completed with exit code|The process .* failed with exit code|exit (?:code|status))\b/i
// Do not render terminal escapes (including hyperlinks) or directional overrides.
function visible(bytes: Buffer) {
  return stripVTControlCharacters(bytes.toString('utf8'))
    .replace(/\r$/, '')
    .replace(/[\p{Cc}\u202a-\u202e\u2066-\u2069]/gu, (char) => (char === '\t' ? char : '\uFFFD'))
}

type Position = { line: number; offset: number }
type Visit = (row: LogRow, offset: number) => boolean

// Split on the original bytes so a multibyte code point and CRLF can span
// packets. Only a confirmed end commits an unterminated line.
class Lines {
  private readonly prefix = Buffer.alloc(lineLimit)
  private length = 0
  private offset: number
  count: number
  constructor(start: Position) {
    this.offset = start.offset
    this.count = start.line - 1
  }

  private emit(bytes: Buffer, newline: boolean, visit: Visit) {
    const size = this.length + bytes.length
    if (this.length < lineLimit && this.length) bytes.copy(this.prefix, this.length)
    const content = this.length ? this.prefix.subarray(0, size) : bytes.subarray(0, lineLimit)
    this.offset += size + Number(newline)
    this.length = 0
    return visit(
      {
        number: ++this.count,
        text: content.length ? visible(content) : '',
        truncated: size > lineLimit,
      },
      this.offset,
    )
  }

  push(chunk: Buffer, end: boolean, visit: Visit) {
    let cursor = 0
    while (cursor < chunk.length) {
      const newline = chunk.indexOf(10, cursor)
      if (newline < 0) break
      if (!this.emit(chunk.subarray(cursor, newline), true, visit)) return false
      cursor = newline + 1
    }
    if (end && (this.length || cursor < chunk.length))
      return this.emit(chunk.subarray(cursor), false, visit)
    if (this.length < lineLimit) chunk.copy(this.prefix, this.length, cursor)
    this.length += chunk.length - cursor
    return true
  }
}

export class LogIndex {
  private readonly positions: Position[] = [{ line: 1, offset: 0 }]
  private readonly parser = new Lines(this.positions[0])
  private readonly stack: { name: string; start: number }[] = []
  private readonly stride: number
  private readonly body: LogBody
  private groupsValid = true
  private groups: Progress['groups'] = []
  private errors: Block[] = []
  private truncated = false
  private complete = false
  private heading?: number

  constructor(body: LogBody, stride = 32768) {
    this.body = body
    this.stride = stride
  }

  get lines() {
    return this.parser.count
  }
  get first() {
    return this.positions.find((item) => item.offset >= this.body.start)?.line ?? this.lines + 1
  }

  summary() {
    return {
      lines: this.lines,
      first: this.first,
      errors: this.errors.map((item) => ({ ...item })),
      groups: this.groupsValid ? this.groups.slice() : [],
      truncated: this.truncated,
    }
  }

  private scan = (row: LogRow, offset: number) => {
    const line = row.number
    if (offset - this.positions[this.positions.length - 1].offset >= this.stride) {
      this.positions.push({ line: line + 1, offset })
    }
    if (row.truncated) this.truncated = true
    if (!row.text) return true
    const value = row.text.replace(timestamp, '').trim()
    if (this.groupsValid && /^(?:##\[group\]|::group::)/i.test(value)) {
      const name = value
        .replace(/^(?:##\[group\]|::group::)/i, '')
        .trim()
        .slice(0, 120)
      if (!name || this.stack.length >= 16) this.groupsValid = false
      else this.stack.push({ name, start: line })
    } else if (this.groupsValid && /^(?:##\[endgroup\]|::endgroup::)$/i.test(value)) {
      const start = this.stack.pop()
      if (!start) this.groupsValid = false
      else if (this.groups.length < maxLocations) this.groups.push({ ...start, end: line })
      else this.truncated = true
    }
    if (exit.test(value)) return true
    const previous = this.errors.at(-1)
    const adjacent = previous && previous.end === line - 1
    const assertion = this.heading === line - 1 && /^AssertionError\b/i.test(value)
    if (adjacent && (assertion || detail.test(value)) && line - previous.start < 100)
      previous.end = line
    else if (error.test(value)) {
      this.heading = /^FAIL(?:ED)?\b/i.test(value) ? line : undefined
      if (this.errors.length < maxLocations) this.errors.push({ start: line, end: line })
      else this.truncated = true
    }
    return true
  }

  async append(bytes: Buffer) {
    await this.body.append(bytes)
    this.parser.push(bytes, false, this.scan)
  }

  finish() {
    this.parser.push(Buffer.alloc(0), true, this.scan)
    this.complete = true
    if (this.stack.length) this.groupsValid = false
  }

  private async visit(start: number, visit: Visit, signal: AbortSignal) {
    if (start < this.first || start > this.lines) return
    const position = this.positions.findLast((point) => point.line <= start)!
    const reader = new Lines(position)
    for (let offset = position.offset; offset < this.body.size;) {
      signal.throwIfAborted()
      const bytes = await this.body.read(offset, Math.min(this.body.size - offset, readSize))
      offset += bytes.length
      if (
        !reader.push(
          bytes,
          this.complete && offset === this.body.size,
          (row, end) => row.number < start || visit(row, end),
        )
      )
        return
      await setImmediate()
    }
  }

  async rows(start: number, count: number, signal: AbortSignal, focus = start) {
    const rows: LogRow[] = []
    const pivot = Math.min(start + count - 1, Math.max(start, focus))
    let length = 0
    await this.visit(
      start,
      (row) => {
        // Keep a contiguous passage containing the requested line, even
        // when long lines exhaust the byte budget before the row limit.
        const bytes = Buffer.byteLength(row.text)
        while (rows.length && length + bytes > 96 * 1024) {
          if (pivot - rows[0].number <= row.number - pivot) return false
          length -= Buffer.byteLength(rows.shift()!.text)
        }
        rows.push(row)
        length += bytes
        return row.number - start + 1 < count
      },
      signal,
    )
    return { kind: 'rows' as const, rows, first: this.first }
  }

  async find(query: string, start: number, signal: AbortSignal) {
    const hits: number[] = []
    let next = Math.max(start, this.first)
    let from: number | undefined
    await this.visit(
      next,
      (row, offset) => {
        from ??= offset
        if (row.text.includes(query)) hits.push(row.number)
        next = row.number + 1
        return hits.length < 100 && offset - from < 512 * 1024
      },
      signal,
    )
    return {
      kind: 'find' as const,
      hits,
      next,
      partial: !this.complete || this.first !== 1 || this.truncated || next <= this.lines,
    }
  }
}
