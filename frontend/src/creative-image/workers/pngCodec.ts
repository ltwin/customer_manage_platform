import { Unzlib, Zlib } from 'fflate'
import { crc32 } from './lti1.ts'
import type { ExportFormat } from './protocol.ts'

const PNG_SIGNATURE = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10])
const IEND_CHUNK = makePngChunk('IEND', new Uint8Array(0))

export class ExportSizeLimitError extends Error {
  readonly code = 'size_limit' as const
  readonly bytesSoFar: number
  readonly maxBytes: number
  constructor(bytesSoFar: number, maxBytes: number) {
    super(`导出体积超过上限（已超过 ${Math.round(maxBytes / (1024 * 1024))} MiB）`)
    this.bytesSoFar = bytesSoFar
    this.maxBytes = maxBytes
  }
}

export function makePngChunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.byteLength)
  const view = new DataView(out.buffer)
  view.setUint32(0, data.byteLength, false)
  out[4] = type.charCodeAt(0)
  out[5] = type.charCodeAt(1)
  out[6] = type.charCodeAt(2)
  out[7] = type.charCodeAt(3)
  out.set(data, 8)
  view.setUint32(8 + data.byteLength, crc32(out.subarray(4, 8 + data.byteLength)), false)
  return out
}

/**
 * Streaming RGBA8 filter-0 PNG encoder that pushes scanlines incrementally and
 * aborts immediately inside the Zlib callback if accumulated PNG size exceeds maxBytes.
 */
export class StreamingPngEncoder {
  readonly width: number
  readonly height: number
  readonly maxBytes: number
  private readonly parts: Uint8Array[] = []
  private readonly zip: Zlib
  private totalBytes = 0
  private rowsWritten = 0
  private aborted: ExportSizeLimitError | null = null

  constructor(width: number, height: number, maxBytes: number, level: 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 = 1) {
    this.width = width
    this.height = height
    this.maxBytes = maxBytes
    const ihdr = new Uint8Array(13)
    const view = new DataView(ihdr.buffer)
    view.setUint32(0, width, false)
    view.setUint32(4, height, false)
    ihdr[8] = 8 // bit depth
    ihdr[9] = 6 // RGBA
    const ihdrChunk = makePngChunk('IHDR', ihdr)
    this.parts.push(PNG_SIGNATURE, ihdrChunk)
    this.totalBytes = PNG_SIGNATURE.byteLength + ihdrChunk.byteLength + IEND_CHUNK.byteLength

    this.zip = new Zlib({ level }, (data) => {
      if (this.aborted || data.byteLength === 0) return
      const chunk = makePngChunk('IDAT', data)
      this.totalBytes += chunk.byteLength
      if (this.totalBytes > this.maxBytes) {
        this.aborted = new ExportSizeLimitError(this.totalBytes, this.maxBytes)
        this.parts.length = 0
        return
      }
      this.parts.push(chunk)
    })
  }

  pushStrip(rgba: Uint8Array, rows: number): void {
    if (this.aborted) throw this.aborted
    const stride = this.width * 4
    if (rgba.byteLength !== stride * rows) {
      throw new Error(`PNG strip size mismatch: expected ${stride * rows}, got ${rgba.byteLength}`)
    }
    const batchRows = 16
    for (let r = 0; r < rows; r += batchRows) {
      const n = Math.min(batchRows, rows - r)
      const scan = new Uint8Array(n * (stride + 1))
      for (let j = 0; j < n; j++) {
        scan[j * (stride + 1)] = 0
        scan.set(rgba.subarray((r + j) * stride, (r + j + 1) * stride), j * (stride + 1) + 1)
      }
      this.rowsWritten += n
      this.zip.push(scan, this.rowsWritten === this.height)
      if (this.aborted) throw this.aborted
    }
  }

  finish(): Uint8Array {
    if (this.aborted) throw this.aborted
    if (this.rowsWritten !== this.height) {
      throw new Error(`Incomplete PNG rows: wrote ${this.rowsWritten} of ${this.height}`)
    }
    this.parts.push(IEND_CHUNK)
    const out = new Uint8Array(this.totalBytes)
    let offset = 0
    for (const part of this.parts) {
      out.set(part, offset)
      offset += part.byteLength
    }
    this.parts.length = 0
    return out
  }
}

export function decodeAndVerifyPng(bytes: Uint8Array): { width: number; height: number; rgba: Uint8Array } {
  if (bytes.byteLength < 8 || !PNG_SIGNATURE.every((b, i) => bytes[i] === b)) {
    throw new Error('Invalid PNG signature')
  }
  let width = 0
  let height = 0
  let hasData = false
  let ended = false
  let rgba = new Uint8Array(0)
  let stride = 0
  let offset = 0
  let unzip: Unzlib | null = null

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  for (let at = 8; at < bytes.byteLength; ) {
    if (at + 12 > bytes.byteLength) throw new Error('Truncated PNG chunk')
    const len = view.getUint32(at, false)
    const end = at + 12 + len
    if (end > bytes.byteLength) throw new Error('Truncated PNG chunk data')
    const type = String.fromCharCode(bytes[at + 4]!, bytes[at + 5]!, bytes[at + 6]!, bytes[at + 7]!)
    const data = bytes.subarray(at + 8, end - 4)
    const expectedCrc = view.getUint32(end - 4, false)
    if (crc32(bytes.subarray(at + 4, end - 4)) !== expectedCrc) {
      throw new Error(`PNG chunk CRC mismatch: ${type}`)
    }
    if (at === 8 && type === 'IHDR') {
      if (len !== 13) throw new Error('Invalid PNG IHDR length')
      const dv = new DataView(data.buffer, data.byteOffset, data.byteLength)
      width = dv.getUint32(0, false)
      height = dv.getUint32(4, false)
      if (data[8] !== 8 || data[9] !== 6 || data[10] !== 0 || data[11] !== 0 || data[12] !== 0) {
        throw new Error('Unsupported PNG profile (expected 8-bit RGBA)')
      }
      stride = width * 4
      rgba = new Uint8Array(width * height * 4)
      unzip = new Unzlib((chunk) => {
        for (let i = 0; i < chunk.byteLength; i++) {
          const row = Math.floor(offset / (stride + 1))
          const col = offset % (stride + 1)
          if (row >= height) throw new Error('Excess PNG rows')
          if (col === 0) {
            if (chunk[i] !== 0) throw new Error('Unsupported PNG scanline filter')
          } else {
            rgba[row * stride + col - 1] = chunk[i]!
          }
          offset++
        }
      })
    } else if (type === 'IDAT' && unzip) {
      unzip.push(data, false)
      hasData = true
    } else if (type === 'IEND' && hasData && len === 0 && end === bytes.byteLength && unzip) {
      unzip.push(new Uint8Array(0), true)
      ended = true
    } else {
      throw new Error(`Unexpected PNG chunk: ${type}`)
    }
    at = end
  }
  if (!ended || offset !== height * (stride + 1)) {
    throw new Error('Incomplete PNG stream')
  }
  return { width, height, rgba }
}

export function parseHexColor(hex: string): [number, number, number] {
  const m = /^#([0-9a-fA-F]{6})$/.exec(hex.trim())
  if (!m) throw new Error(`Invalid matte color: ${hex}`)
  const n = Number.parseInt(m[1]!, 16)
  return [(n >>> 16) & 0xff, (n >>> 8) & 0xff, n & 0xff]
}

/** Straight-alpha composite onto an opaque matte color (for JPEG export). */
export function compositeMatteInPlace(rgba: Uint8Array, matteHex: string): void {
  const [mr, mg, mb] = parseHexColor(matteHex)
  for (let i = 0; i < rgba.byteLength; i += 4) {
    const a = rgba[i + 3]!
    if (a === 255) continue
    if (a === 0) {
      rgba[i] = mr
      rgba[i + 1] = mg
      rgba[i + 2] = mb
      rgba[i + 3] = 255
      continue
    }
    const alpha = a / 255
    const inv = 1 - alpha
    rgba[i] = Math.round(rgba[i]! * alpha + mr * inv)
    rgba[i + 1] = Math.round(rgba[i + 1]! * alpha + mg * inv)
    rgba[i + 2] = Math.round(rgba[i + 2]! * alpha + mb * inv)
    rgba[i + 3] = 255
  }
}

export function verifyImageMagic(bytes: Uint8Array, format: ExportFormat): boolean {
  if (format === 'png') {
    return bytes.byteLength >= 8 && PNG_SIGNATURE.every((b, i) => bytes[i] === b)
  }
  if (format === 'jpeg') {
    return bytes.byteLength >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff
  }
  return (
    bytes.byteLength >= 12 &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  )
}

export function mimeAndExtensionForFormat(
  format: ExportFormat,
): { mime: 'image/png' | 'image/jpeg' | 'image/webp'; extension: 'png' | 'jpg' | 'webp' } {
  if (format === 'png') return { mime: 'image/png', extension: 'png' }
  if (format === 'jpeg') return { mime: 'image/jpeg', extension: 'jpg' }
  return { mime: 'image/webp', extension: 'webp' }
}

export function estimateWholeImageEncoderBytes(
  width: number,
  height: number,
  format: ExportFormat,
): number {
  const rgbaBytes = width * height * 4
  if (format === 'png') {
    // Streaming PNG does not retain a full-image RGBA buffer.
    return width * 64 * 4 + 16 * 1024 * 1024
  }
  // MozJPEG / libwebp WASM holds input RGBA + Emscripten heap copy + output buffer.
  return rgbaBytes * 3
}
