import { crc32 } from 'node:zlib'

interface Size {
  width: number
  height: number
}

type Header = Size | 'animated' | undefined

// Limit work on hostile files containing millions of tiny chunks. The renderer
// still has to handle decode failures in the compressed pixel data.
const maxChunks = 8192

function png(bytes: Buffer): Header {
  if (bytes.subarray(0, 8).toString('hex') !== '89504e470d0a1a0a') return
  let size: Size | undefined
  let data = false
  let offset = 8
  for (let i = 0; i < maxChunks && offset + 12 <= bytes.length; i++) {
    const length = bytes.readUInt32BE(offset)
    const type = bytes.toString('latin1', offset + 4, offset + 8)
    const end = offset + 8 + length
    if (
      end + 4 > bytes.length ||
      crc32(bytes.subarray(offset + 4, end)) !== bytes.readUInt32BE(end)
    )
      return
    if (i === 0) {
      if (type !== 'IHDR' || length !== 13) return
      size = { width: bytes.readUInt32BE(offset + 8), height: bytes.readUInt32BE(offset + 12) }
    } else if (type === 'IHDR') return
    if (type === 'acTL' || type === 'fcTL' || type === 'fdAT') return 'animated'
    if (type === 'IDAT' && length) data = true
    if (type === 'IEND') return data && length === 0 && end + 4 === bytes.length ? size : undefined
    offset = end + 4
  }
}

function jpeg(bytes: Buffer): Header {
  if (
    bytes.length < 4 ||
    bytes.readUInt16BE(0) !== 0xffd8 ||
    bytes.readUInt16BE(bytes.length - 2) !== 0xffd9
  )
    return
  let size: Size | undefined
  let offset = 2
  for (let i = 0; i < maxChunks && offset + 4 <= bytes.length; i++) {
    if (bytes[offset++] !== 0xff) return
    const marker = bytes[offset++]
    if (marker === 0xff) {
      offset--
      continue
    }
    const length = bytes.readUInt16BE(offset)
    if (length < 2 || offset + length >= bytes.length - 2) return
    // Baseline, extended sequential and progressive frames.
    if (marker >= 0xc0 && marker <= 0xc2) {
      if (size || length < 11 || length !== 8 + 3 * bytes[offset + 7]) return
      size = { width: bytes.readUInt16BE(offset + 5), height: bytes.readUInt16BE(offset + 3) }
    } else if (marker === 0xda) {
      return length >= 8 && length === 6 + 2 * bytes[offset + 2] ? size : undefined
    } else if (!(marker >= 0xe0 && marker <= 0xef) && ![0xc4, 0xdb, 0xdd, 0xfe].includes(marker))
      return
    offset += length
  }
}

function webp(bytes: Buffer): Header {
  if (
    bytes.toString('latin1', 0, 4) !== 'RIFF' ||
    bytes.toString('latin1', 8, 12) !== 'WEBP' ||
    bytes.readUInt32LE(4) + 8 !== bytes.length
  )
    return
  let canvas: Size | undefined
  let frame: Size | undefined
  let offset = 12
  for (let i = 0; i < maxChunks && offset + 8 <= bytes.length; i++) {
    const type = bytes.toString('latin1', offset, offset + 4)
    const length = bytes.readUInt32LE(offset + 4)
    const start = offset + 8
    offset = start + length + (length % 2)
    if (offset > bytes.length) return
    if (type === 'ANIM' || type === 'ANMF') return 'animated'
    if (type === 'VP8X') {
      if (i !== 0 || length !== 10) return
      if (bytes[start] & 2) return 'animated'
      canvas = {
        width: bytes.readUIntLE(start + 4, 3) + 1,
        height: bytes.readUIntLE(start + 7, 3) + 1,
      }
    } else if (type === 'VP8 ') {
      if (frame || length <= 10 || bytes[start] & 1 || bytes.readUIntBE(start + 3, 3) !== 0x9d012a)
        return
      frame = {
        width: bytes.readUInt16LE(start + 6) & 0x3fff,
        height: bytes.readUInt16LE(start + 8) & 0x3fff,
      }
    } else if (type === 'VP8L') {
      if (frame || length <= 5 || bytes[start] !== 0x2f) return
      const bits = bytes.readUInt32LE(start + 1)
      if (bits >>> 29) return
      frame = { width: (bits & 0x3fff) + 1, height: ((bits >>> 14) & 0x3fff) + 1 }
    } else if (i === 0) return
  }
  if (
    offset !== bytes.length ||
    (canvas && (canvas.width !== frame?.width || canvas.height !== frame?.height))
  )
    return
  return frame
}

export function inspectImage(name: string, bytes: Buffer) {
  const mime = /\.png$/i.test(name)
    ? 'image/png'
    : /\.webp$/i.test(name)
      ? 'image/webp'
      : 'image/jpeg'
  const size = mime === 'image/png' ? png(bytes) : mime === 'image/webp' ? webp(bytes) : jpeg(bytes)
  if (size === 'animated') return { kind: 'details', reason: 'animated' } as const
  if (!size?.width || !size.height) return { kind: 'details', reason: 'invalid-image' } as const
  const { width, height } = size
  if (width > 8192 || height > 8192 || width * height > 16777216)
    return { kind: 'details', reason: 'dimensions' } as const
  return { kind: 'image', mime, bytes, width, height } as const
}
