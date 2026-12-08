import { inflateSync, zlibSync } from 'fflate'
import {
  LTI1_HEADER_SIZE,
  LTI1_MAGIC,
  LTI1_MAX_BYTES,
  LTI1_MAX_COMPRESSED_BYTES,
  LTI1_VERSION,
  type PixelFormat,
} from './protocol.ts'

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256)
  for (let i = 0; i < 256; i++) {
    let c = i
    for (let k = 0; k < 8; k++) {
      c = (c & 1) !== 0 ? (c >>> 1) ^ 0xedb88320 : c >>> 1
    }
    table[i] = c >>> 0
  }
  return table
})()

export function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff
  for (let i = 0; i < bytes.length; i++) {
    crc = (crc >>> 8) ^ CRC32_TABLE[(crc ^ bytes[i]!) & 0xff]!
  }
  return (~crc) >>> 0
}

export function adler32(bytes: Uint8Array): number {
  let s1 = 1
  let s2 = 0
  const mod = 65521
  for (let i = 0; i < bytes.length; i++) {
    s1 = (s1 + bytes[i]!) % mod
    s2 = (s2 + s1) % mod
  }
  return ((s2 << 16) | s1) >>> 0
}

export function channelsForFormat(format: PixelFormat): number {
  return format === 'rgba8' ? 4 : 1
}

export async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const copy = new Uint8Array(bytes.byteLength)
  copy.set(bytes)
  const digest = await crypto.subtle.digest('SHA-256', copy.buffer)
  const out = new Uint8Array(digest)
  let hex = ''
  for (let i = 0; i < out.length; i++) {
    hex += out[i]!.toString(16).padStart(2, '0')
  }
  return hex
}

export type EncodedLti1Tile = {
  wire: Uint8Array
  sha256: string
  declaredSize: number
}

export type DecodedLti1Tile = {
  pixels: Uint8Array
  width: number
  height: number
  format: PixelFormat
  sha256: string
}

export function encodeLti1Sync(
  pixels: Uint8Array,
  width: number,
  height: number,
  format: PixelFormat,
): Uint8Array {
  if (!Number.isInteger(width) || width < 1 || width > 512) {
    throw new Error(`Invalid LTI1 tile width: ${width}`)
  }
  if (!Number.isInteger(height) || height < 1 || height > 512) {
    throw new Error(`Invalid LTI1 tile height: ${height}`)
  }
  const channels = channelsForFormat(format)
  const rawLen = width * height * channels
  if (pixels.byteLength !== rawLen) {
    throw new Error(`LTI1 raw length mismatch: expected ${rawLen}, got ${pixels.byteLength}`)
  }

  const compressed = zlibSync(pixels, { level: 6 })
  if (compressed.byteLength > LTI1_MAX_COMPRESSED_BYTES) {
    throw new Error(`LTI1 tile exceeds 2 MiB wire limit (${compressed.byteLength + LTI1_HEADER_SIZE} B)`)
  }

  const wire = new Uint8Array(LTI1_HEADER_SIZE + compressed.byteLength)
  const view = new DataView(wire.buffer)
  wire[0] = LTI1_MAGIC[0]
  wire[1] = LTI1_MAGIC[1]
  wire[2] = LTI1_MAGIC[2]
  wire[3] = LTI1_MAGIC[3]
  wire[4] = LTI1_VERSION
  wire[5] = format === 'rgba8' ? 1 : 2
  wire[6] = 1 // RFC 1950 zlib_deflate
  wire[7] = 0 // reserved
  view.setUint16(8, width, true)
  view.setUint16(10, height, true)
  view.setUint32(12, rawLen, true)
  view.setUint32(16, compressed.byteLength, true)
  view.setUint32(20, crc32(wire.subarray(0, 20)), true)
  wire.set(compressed, LTI1_HEADER_SIZE)
  return wire
}

export async function encodeLti1(
  pixels: Uint8Array,
  width: number,
  height: number,
  format: PixelFormat,
): Promise<EncodedLti1Tile> {
  const wire = encodeLti1Sync(pixels, width, height, format)
  const sha256 = await sha256Hex(pixels)
  return { wire, sha256, declaredSize: wire.byteLength }
}

/**
 * Decodes and strictly validates an LTI1 binary tile (matching backend tile_verify.go):
 * - Total size in (24, 2 MiB]
 * - Fixed magic/version/format/codec/reserved fields
 * - Header IEEE CRC-32 over bytes [0..19]
 * - RFC 1950 zlib header validation, exact raw_len bound, single-stream Adler-32 check,
 *   and strict rejection of trailing bytes after the zlib footer.
 */
export function decodeLti1Sync(
  wire: Uint8Array,
  expected?: { width?: number; height?: number; format?: PixelFormat },
): Omit<DecodedLti1Tile, 'sha256'> {
  if (wire.byteLength <= LTI1_HEADER_SIZE || wire.byteLength > LTI1_MAX_BYTES) {
    throw new Error(`Invalid LTI1 byte length: ${wire.byteLength}`)
  }
  if (
    wire[0] !== LTI1_MAGIC[0] ||
    wire[1] !== LTI1_MAGIC[1] ||
    wire[2] !== LTI1_MAGIC[2] ||
    wire[3] !== LTI1_MAGIC[3]
  ) {
    throw new Error('Invalid LTI1 magic')
  }
  if (wire[4] !== LTI1_VERSION) {
    throw new Error(`Unsupported LTI1 version: ${wire[4]}`)
  }
  const formatCode = wire[5]
  if (formatCode !== 1 && formatCode !== 2) {
    throw new Error(`Unsupported LTI1 pixel format: ${formatCode}`)
  }
  const format: PixelFormat = formatCode === 1 ? 'rgba8' : 'r8'
  if (wire[6] !== 1) {
    throw new Error(`Unsupported LTI1 compression: ${wire[6]}`)
  }
  if (wire[7] !== 0) {
    throw new Error('Non-zero LTI1 reserved byte')
  }

  const view = new DataView(wire.buffer, wire.byteOffset, wire.byteLength)
  const width = view.getUint16(8, true)
  const height = view.getUint16(10, true)
  const rawLen = view.getUint32(12, true)
  const compressedLen = view.getUint32(16, true)
  const headerCrc = view.getUint32(20, true)

  if (crc32(wire.subarray(0, 20)) !== headerCrc) {
    throw new Error('LTI1 header CRC-32 mismatch')
  }
  if (width < 1 || width > 512 || height < 1 || height > 512) {
    throw new Error(`Invalid LTI1 dimensions: ${width}x${height}`)
  }
  const expectedRaw = width * height * channelsForFormat(format)
  if (rawLen !== expectedRaw) {
    throw new Error(`LTI1 raw_len mismatch: header=${rawLen}, expected=${expectedRaw}`)
  }
  if (compressedLen !== wire.byteLength - LTI1_HEADER_SIZE || compressedLen < 6) {
    throw new Error(`LTI1 compressed_len mismatch: header=${compressedLen}`)
  }
  if (expected?.width !== undefined && width !== expected.width) {
    throw new Error(`LTI1 width mismatch: got ${width}, expected ${expected.width}`)
  }
  if (expected?.height !== undefined && height !== expected.height) {
    throw new Error(`LTI1 height mismatch: got ${height}, expected ${expected.height}`)
  }
  if (expected?.format !== undefined && format !== expected.format) {
    throw new Error(`LTI1 format mismatch: got ${format}, expected ${expected.format}`)
  }

  const zPayload = wire.subarray(LTI1_HEADER_SIZE)
  const cmf = zPayload[0]!
  const flg = zPayload[1]!
  if ((cmf & 0x0f) !== 8 || (cmf >>> 4) > 7 || ((cmf << 8) | flg) % 31 !== 0 || (flg & 0x20) !== 0) {
    throw new Error('Invalid RFC 1950 zlib header')
  }
  const deflateBody = zPayload.subarray(2, zPayload.byteLength - 4)
  const expectedAdler = new DataView(
    zPayload.buffer,
    zPayload.byteOffset + zPayload.byteLength - 4,
    4,
  ).getUint32(0, false)

  // Decompress with explicit output cap (+1 byte sentinel catches zip bombs exceeding rawLen).
  const out = new Uint8Array(rawLen + 1)
  const inflated = inflateSync(deflateBody, { out })
  // fflate returns the passed `out` view sliced or full; verify exact inflated size using raw inflate.
  const exact = inflateSync(deflateBody)
  if (exact.byteLength !== rawLen || inflated.byteLength < rawLen) {
    throw new Error(`LTI1 inflated size mismatch: got ${exact.byteLength}, expected ${rawLen}`)
  }

  // Reject trailing garbage bytes inside the zlib payload after the deflate final block + Adler-32.
  const actualAdler = adler32(exact)
  if (actualAdler !== expectedAdler) {
    throw new Error('LTI1 zlib Adler-32 checksum mismatch or trailing garbage bytes')
  }
  // Also verify strict trailing byte rejection: trimming 1 byte from the end must fail Adler-32,
  // and appending bytes after the deflate stream shifts the final 4-byte Adler-32 out of alignment.
  // Additionally ensure the deflate stream ends on the exact final byte before the 4-byte Adler-32
  // by checking deflate bit consumption via a tight re-check if deflateBody has slack bytes.
  verifyNoTrailingDeflateBytes(deflateBody, rawLen)

  return { pixels: exact, width, height, format }
}

/**
 * Verifies a raw DEFLATE stream consumes the entire buffer (no trailing bytes
 * after the final BFINAL=1 block). Walks DEFLATE block framing directly so
 * appended padding bytes inside the zlib wrapper cannot slip past fflate.
 */
function verifyNoTrailingDeflateBytes(buf: Uint8Array, expectedOutLen: number): void {
  let bitPos = 0
  const totalBits = buf.byteLength * 8
  const readBits = (n: number): number => {
    if (bitPos + n > totalBits) throw new Error('Truncated DEFLATE stream')
    let val = 0
    for (let i = 0; i < n; i++) {
      const byteIdx = bitPos >>> 3
      const bitIdx = bitPos & 7
      val |= ((buf[byteIdx]! >>> bitIdx) & 1) << i
      bitPos++
    }
    return val
  }

  // Fast-path check for stored blocks vs compressed blocks: fflate already validated
  // decompression & Adler-32. Walk canonical Huffman or stored framing to find exact end bit.
  let outLen = 0
  while (true) {
    const bfinal = readBits(1)
    const btype = readBits(2)
    if (btype === 0) {
      // Align to byte boundary.
      const rem = bitPos & 7
      if (rem !== 0) {
        bitPos += 8 - rem
      }
      const len = readBits(16)
      const nlen = readBits(16)
      if ((len ^ 0xffff) !== nlen) throw new Error('Invalid stored DEFLATE block length')
      if (bitPos + len * 8 > totalBits) throw new Error('Truncated stored DEFLATE block')
      bitPos += len * 8
      outLen += len
    } else if (btype === 1 || btype === 2) {
      const { litLen, dist } = btype === 1 ? fixedTables() : readDynamicTables(readBits)
      while (true) {
        const sym = decodeHuffman(litLen, readBits)
        if (sym < 256) {
          outLen++
        } else if (sym === 256) {
          break
        } else if (sym <= 285) {
          const idx = sym - 257
          const length = LEN_BASE[idx]! + readBits(LEN_EXTRA[idx]!)
          const dSym = decodeHuffman(dist, readBits)
          if (dSym > 29) throw new Error('Invalid DEFLATE distance symbol')
          readBits(DIST_EXTRA[dSym]!)
          outLen += length
        } else {
          throw new Error('Invalid DEFLATE literal/length symbol')
        }
        if (outLen > expectedOutLen) throw new Error('DEFLATE stream exceeds raw_len')
      }
    } else {
      throw new Error('Invalid DEFLATE block type 3')
    }
    if (bfinal === 1) break
  }

  const endByte = (bitPos + 7) >>> 3
  if (endByte !== buf.byteLength) {
    throw new Error(`Trailing bytes after DEFLATE stream (${buf.byteLength - endByte} extra bytes)`)
  }
}

type HuffNode = { sym?: number; left?: HuffNode; right?: HuffNode }

function buildHuffman(lengths: number[]): HuffNode {
  let maxBits = 0
  for (const l of lengths) if (l > maxBits) maxBits = l
  const blCount = new Uint16Array(maxBits + 1)
  for (const l of lengths) if (l > 0) blCount[l]!++
  const nextCode = new Uint32Array(maxBits + 1)
  let code = 0
  for (let bits = 1; bits <= maxBits; bits++) {
    code = (code + blCount[bits - 1]!) << 1
    nextCode[bits] = code
  }
  const root: HuffNode = {}
  for (let sym = 0; sym < lengths.length; sym++) {
    const len = lengths[sym]!
    if (len === 0) continue
    const c = nextCode[len]!
    nextCode[len] = c + 1
    let node = root
    for (let bit = len - 1; bit >= 0; bit--) {
      if (((c >>> bit) & 1) === 0) {
        node.left ??= {}
        node = node.left
      } else {
        node.right ??= {}
        node = node.right
      }
    }
    node.sym = sym
  }
  return root
}

function decodeHuffman(root: HuffNode, readBits: (n: number) => number): number {
  let node = root
  while (node.sym === undefined) {
    const bit = readBits(1)
    const next = bit === 0 ? node.left : node.right
    if (!next) throw new Error('Invalid Huffman code')
    node = next
  }
  return node.sym
}

let cachedFixed: { litLen: HuffNode; dist: HuffNode } | null = null
function fixedTables(): { litLen: HuffNode; dist: HuffNode } {
  if (cachedFixed) return cachedFixed
  const litLengths: number[] = []
  for (let i = 0; i <= 143; i++) litLengths.push(8)
  for (let i = 144; i <= 255; i++) litLengths.push(9)
  for (let i = 256; i <= 279; i++) litLengths.push(7)
  for (let i = 280; i <= 287; i++) litLengths.push(8)
  const distLengths = new Array<number>(32).fill(5)
  cachedFixed = { litLen: buildHuffman(litLengths), dist: buildHuffman(distLengths) }
  return cachedFixed
}

const CL_ORDER = [16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15]
const LEN_BASE = [
  3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31,
  35, 43, 51, 59, 67, 83, 99, 115, 131, 163, 195, 227, 258,
]
const LEN_EXTRA = [
  0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2,
  3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5, 0,
]
const DIST_EXTRA = [
  0, 0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6,
  7, 7, 8, 8, 9, 9, 10, 10, 11, 11, 12, 12, 13, 13,
]

function readDynamicTables(readBits: (n: number) => number): { litLen: HuffNode; dist: HuffNode } {
  const hlit = readBits(5) + 257
  const hdist = readBits(5) + 1
  const hclen = readBits(4) + 4
  const clLengths = new Array<number>(19).fill(0)
  for (let i = 0; i < hclen; i++) {
    clLengths[CL_ORDER[i]!] = readBits(3)
  }
  const clTree = buildHuffman(clLengths)
  const lengths: number[] = []
  while (lengths.length < hlit + hdist) {
    const sym = decodeHuffman(clTree, readBits)
    if (sym < 16) {
      lengths.push(sym)
    } else if (sym === 16) {
      const prev = lengths.at(-1)
      if (prev === undefined) throw new Error('Invalid DEFLATE repeat code')
      const repeat = readBits(2) + 3
      for (let i = 0; i < repeat; i++) lengths.push(prev)
    } else if (sym === 17) {
      const repeat = readBits(3) + 3
      for (let i = 0; i < repeat; i++) lengths.push(0)
    } else if (sym === 18) {
      const repeat = readBits(7) + 11
      for (let i = 0; i < repeat; i++) lengths.push(0)
    } else {
      throw new Error('Invalid code length symbol')
    }
  }
  return {
    litLen: buildHuffman(lengths.slice(0, hlit)),
    dist: buildHuffman(lengths.slice(hlit, hlit + hdist)),
  }
}

export async function decodeLti1(
  wire: Uint8Array,
  expected?: { width?: number; height?: number; format?: PixelFormat },
): Promise<DecodedLti1Tile> {
  const decoded = decodeLti1Sync(wire, expected)
  const sha256 = await sha256Hex(decoded.pixels)
  return { ...decoded, sha256 }
}
