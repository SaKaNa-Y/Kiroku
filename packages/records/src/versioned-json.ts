import { visit } from 'jsonc-parser'

export function parseVersionedJson(
  text: string,
  issue: (reason: 'duplicate-key' | 'version', line: number) => Error = () =>
    new SyntaxError('Invalid versioned JSON.'),
): unknown {
  // JSON.parse enforces strict syntax. Its result alone loses repeated keys.
  const data: unknown = JSON.parse(text)
  const objects: Set<string>[] = []
  visit(text, {
    onObjectBegin() {
      objects.push(new Set())
    },
    onObjectProperty(name, _offset, _length, line) {
      const keys = objects.at(-1)!
      if (keys.has(name)) throw issue('duplicate-key', line + 1)
      keys.add(name)
    },
    onLiteralValue(value, offset, length, line, _column, location) {
      // JSON.parse rounds some fractional values to the integer 1.
      if (typeof value !== 'number') return
      const path = location()
      if (
        path.length === 1 &&
        path[0] === 'schemaVersion' &&
        !/^-?\d+$/.test(text.slice(offset, offset + length))
      ) {
        throw issue('version', line + 1)
      }
    },
    onObjectEnd() {
      objects.pop()
    },
  })
  return data
}
