/// <reference lib="webworker" />
import mozjpegWasmUrl from '@jsquash/jpeg/codec/enc/mozjpeg_enc.wasm?url'
import webpSimdWasmUrl from '@jsquash/webp/codec/enc/webp_enc_simd.wasm?url'
import webpBaseWasmUrl from '@jsquash/webp/codec/enc/webp_enc.wasm?url'
import {
  compositeMatteInPlace,
  ExportSizeLimitError,
  mimeAndExtensionForFormat,
  StreamingPngEncoder,
  verifyImageMagic,
} from './pngCodec.ts'
import type {
  ExportErrorCode,
  ExportFormat,
  ExportWorkerRequest,
  ExportWorkerResponse,
} from './protocol.ts'

// Standard minimal WASM v128 SIMD probe (47 bytes).
const WASM_SIMD_PROBE = new Uint8Array([
  0, 97, 115, 109, 1, 0, 0, 0, 1, 5, 1, 96, 0, 1, 123, 3, 2, 1, 0,
  10, 10, 1, 8, 0, 65, 0, 253, 15, 253, 98, 11,
])

function supportsWasmSimd(): boolean {
  try {
    return WebAssembly.validate(WASM_SIMD_PROBE)
  } catch {
    return false
  }
}

async function loadWasmModule(url: string): Promise<WebAssembly.Module> {
  const res = await fetch(url, { credentials: 'same-origin' })
  if (!res.ok) {
    throw new Error(`WASM 资产加载失败（${res.status}）`)
  }
  const ct = (res.headers.get('content-type') ?? '').toLowerCase()
  if (ct.includes('text/html')) {
    throw new Error('WASM 资产路径被错误回退为 HTML，请检查静态资产配置')
  }
  const bytes = await res.arrayBuffer()
  return WebAssembly.compile(bytes)
}

type ActiveExport = {
  width: number
  height: number
  format: ExportFormat
  quality: number
  matteColor?: string
  maxBytes: number
  forceNoSimd?: boolean
  simulateWorkerFailure?: 'oom' | 'encode_failed'
  png?: StreamingPngEncoder
  rgba?: Uint8Array
}

let active: ActiveExport | null = null
let jpegModPromise: Promise<WebAssembly.Module> | null = null
let webpSimdModPromise: Promise<WebAssembly.Module> | null = null
let webpBaseModPromise: Promise<WebAssembly.Module> | null = null

function send(msg: ExportWorkerResponse, transfer: Transferable[] = []): void {
  self.postMessage(msg, transfer)
}

function classifyError(err: unknown): { code: ExportErrorCode; message: string } {
  if (err instanceof ExportSizeLimitError) {
    return { code: 'size_limit', message: err.message }
  }
  const message = err instanceof Error ? err.message : String(err)
  if (
    err instanceof RangeError ||
    /memory|oom|allocation|Array buffer|cannot enlarge|out of bounds/i.test(message)
  ) {
    return { code: 'oom', message: `编码器内存不足：${message}` }
  }
  return { code: 'encode_failed', message }
}

async function encodeJpeg(state: ActiveExport): Promise<Uint8Array> {
  const rgba = state.rgba!
  const [{ default: mozjpegFactory }, { defaultOptions }, { initEmscriptenModule }] = await Promise.all([
    import('@jsquash/jpeg/codec/enc/mozjpeg_enc.js'),
    import('@jsquash/jpeg/meta.js'),
    import('@jsquash/jpeg/utils.js'),
  ])
  jpegModPromise ??= loadWasmModule(mozjpegWasmUrl)
  const wasmMod = await jpegModPromise
  const mod = await initEmscriptenModule(mozjpegFactory, wasmMod)
  const clamped = new Uint8ClampedArray(rgba.buffer, rgba.byteOffset, rgba.byteLength)
  const encoded = mod.encode(clamped, state.width, state.height, {
    ...defaultOptions,
    quality: state.quality,
  })
  if (!encoded || encoded.byteLength === 0) {
    throw new Error('MozJPEG 编码输出为空')
  }
  return new Uint8Array(encoded.slice())
}

async function encodeWebp(state: ActiveExport): Promise<{ bytes: Uint8Array; usedSimd: boolean }> {
  const rgba = state.rgba!
  const useSimd = !state.forceNoSimd && supportsWasmSimd()
  const [{ defaultOptions }, { initEmscriptenModule }] = await Promise.all([
    import('@jsquash/webp/meta.js'),
    import('@jsquash/webp/utils.js'),
  ])
  let wasmMod: WebAssembly.Module
  let factory: (opts?: Record<string, unknown>) => Promise<{ encode: (d: BufferSource, w: number, h: number, opts: unknown) => Uint8Array | null }>
  if (useSimd) {
    const imported = await import('@jsquash/webp/codec/enc/webp_enc_simd.js')
    factory = imported.default as unknown as typeof factory
    webpSimdModPromise ??= loadWasmModule(webpSimdWasmUrl)
    wasmMod = await webpSimdModPromise
  } else {
    const imported = await import('@jsquash/webp/codec/enc/webp_enc.js')
    factory = imported.default as unknown as typeof factory
    webpBaseModPromise ??= loadWasmModule(webpBaseWasmUrl)
    wasmMod = await webpBaseModPromise
  }
  const mod = await initEmscriptenModule(factory as never, wasmMod)
  const encoded = mod.encode(rgba, state.width, state.height, {
    ...defaultOptions,
    quality: state.quality,
    method: 1,
  })
  if (!encoded || encoded.byteLength === 0) {
    throw new Error('libwebp 编码失败或内存不足')
  }
  return { bytes: new Uint8Array(encoded.slice()), usedSimd: useSimd }
}

self.onmessage = async (event: MessageEvent<ExportWorkerRequest>) => {
  const req = event.data
  try {
    if (req.command === 'start') {
      active = null
      const state: ActiveExport = {
        width: req.width,
        height: req.height,
        format: req.format,
        quality: req.quality,
        matteColor: req.matteColor,
        maxBytes: req.maxBytes,
        forceNoSimd: req.forceNoSimd,
        simulateWorkerFailure: req.simulateWorkerFailure,
      }
      if (req.format === 'png') {
        state.png = new StreamingPngEncoder(req.width, req.height, req.maxBytes, 1)
      } else {
        const total = req.width * req.height * 4
        state.rgba = new Uint8Array(total)
      }
      active = state
      send({ ready: true })
      return
    }

    if (!active) {
      throw new Error('导出会话尚未初始化')
    }

    if (req.command === 'strip') {
      if (active.format === 'png') {
        active.png!.pushStrip(req.rgba, req.rows)
      } else {
        if (active.format === 'jpeg' && active.matteColor) {
          compositeMatteInPlace(req.rgba, active.matteColor)
        }
        const byteOffset = req.y * active.width * 4
        active.rgba!.set(req.rgba, byteOffset)
      }
      send({ stored: true })
      return
    }

    if (req.command === 'finish') {
      const state = active
      active = null
      if (state.simulateWorkerFailure === 'oom') {
        throw new RangeError('Array buffer allocation failed inside export worker (simulated WASM OOM)')
      }
      if (state.simulateWorkerFailure === 'encode_failed') {
        throw new Error('Export worker encoder failure (simulated)')
      }
      let bytes: Uint8Array
      let usedSimd: boolean | undefined
      if (state.format === 'png') {
        bytes = state.png!.finish()
      } else if (state.format === 'jpeg') {
        bytes = await encodeJpeg(state)
      } else {
        const result = await encodeWebp(state)
        bytes = result.bytes
        usedSimd = result.usedSimd
      }

      if (bytes.byteLength > state.maxBytes) {
        throw new ExportSizeLimitError(bytes.byteLength, state.maxBytes)
      }
      if (!verifyImageMagic(bytes, state.format)) {
        send({ error: `导出字节魔数与目标格式 ${state.format} 不一致`, code: 'magic_mismatch' })
        return
      }
      const { mime, extension } = mimeAndExtensionForFormat(state.format)
      send({ done: true, bytes, mime, extension, usedSimd }, [bytes.buffer])
    }
  } catch (err) {
    active = null
    const { code, message } = classifyError(err)
    send({ error: message, code })
  }
}
