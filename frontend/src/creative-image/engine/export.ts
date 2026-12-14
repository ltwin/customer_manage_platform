import type { ImageCompositor, CompositorScene } from './compositor.ts'
import {
  EXPORT_MAX_BYTES,
  type ExportErrorCode,
  type ExportFormat,
  type ExportWorkerRequest,
  type ExportWorkerResponse,
} from '../workers/protocol.ts'

export type ExportPipelineOptions = {
  scene: CompositorScene
  outputWidth: number
  outputHeight: number
  format: ExportFormat
  quality: number
  matteColor?: string
  maxBytes?: number
  forceNoSimd?: boolean
  simulateWorkerFailure?: 'oom' | 'encode_failed'
  signal?: AbortSignal
  onProgress?: (fraction: number, stage: 'render' | 'encode') => void
  /** Optional custom band reader (defaults to compositor.readbackCompositedBand). */
  readBand?: (y: number, rows: number) => Promise<Uint8Array>
  workerFactory?: () => Worker
}

export type ExportPipelineResult = {
  bytes: Uint8Array
  mime: 'image/png' | 'image/jpeg' | 'image/webp'
  extension: 'png' | 'jpg' | 'webp'
  usedSimd?: boolean
}

export class ImageExportError extends Error {
  readonly code: ExportErrorCode | 'aborted'
  constructor(code: ExportErrorCode | 'aborted', message: string) {
    super(message)
    this.code = code
  }
}

function defaultExportWorkerFactory(): Worker {
  return new Worker(new URL('../workers/exportWorker.ts', import.meta.url), { type: 'module' })
}

/**
 * Striped offscreen export pipeline:
 * - Reads back horizontal bands (<= 64 rows, <= 4096 px sub-strips, 256 B aligned).
 * - Transfers 1 full-width band at a time and awaits { stored: true } ACK backpressure.
 * - Immediately terminates the temporary export Worker on abort, > 320 MiB early-abort,
 *   WASM OOM, or error so renderer memory is reclaimed cleanly.
 */
export async function runStripedExport(
  compositor: Pick<ImageCompositor, 'readbackCompositedBand'>,
  options: ExportPipelineOptions,
): Promise<ExportPipelineResult> {
  const {
    scene,
    outputWidth,
    outputHeight,
    format,
    quality,
    matteColor,
    maxBytes = EXPORT_MAX_BYTES,
    forceNoSimd,
    simulateWorkerFailure,
    signal,
    onProgress,
    workerFactory = defaultExportWorkerFactory,
  } = options

  if (signal?.aborted) {
    throw new ImageExportError('aborted', '导出已取消')
  }

  const worker = workerFactory()
  const cleanup = () => {
    try {
      worker.terminate()
    } catch {
      // Worker already terminated.
    }
  }

  const sendAndWait = (
    req: ExportWorkerRequest,
    transfer: Transferable[] = [],
  ): Promise<ExportWorkerResponse> =>
    new Promise((resolve, reject) => {
      if (signal?.aborted) {
        cleanup()
        reject(new ImageExportError('aborted', '导出已取消'))
        return
      }
      const onAbort = () => {
        cleanup()
        reject(new ImageExportError('aborted', '导出已取消'))
      }
      const onMessage = (event: MessageEvent<ExportWorkerResponse>) => {
        detach()
        resolve(event.data)
      }
      const onError = (event: ErrorEvent) => {
        detach()
        cleanup()
        reject(new ImageExportError('oom', event.message || '导出编码器异常退出（可能内存不足）'))
      }
      const detach = () => {
        signal?.removeEventListener('abort', onAbort)
        worker.removeEventListener('message', onMessage)
        worker.removeEventListener('error', onError)
      }
      signal?.addEventListener('abort', onAbort, { once: true })
      worker.addEventListener('message', onMessage)
      worker.addEventListener('error', onError)
      worker.postMessage(req, transfer)
    })

  try {
    const startRes = await sendAndWait({
      command: 'start',
      width: outputWidth,
      height: outputHeight,
      format,
      quality,
      matteColor,
      maxBytes,
      forceNoSimd,
      simulateWorkerFailure,
    })
    if ('error' in startRes) {
      throw new ImageExportError(startRes.code, startRes.error)
    }

    const readBand =
      options.readBand ??
      ((y: number, rows: number) =>
        compositor.readbackCompositedBand(scene, y, rows, outputWidth, outputHeight))

    const bandRows = 64
    for (let y = 0; y < outputHeight; y += bandRows) {
      if (signal?.aborted) {
        throw new ImageExportError('aborted', '导出已取消')
      }
      const rows = Math.min(bandRows, outputHeight - y)
      const rgba = await readBand(y, rows)
      const ack = await sendAndWait({ command: 'strip', y, rows, rgba }, [rgba.buffer])
      if ('error' in ack) {
        throw new ImageExportError(ack.code, ack.error)
      }
      onProgress?.(Math.min(0.85, ((y + rows) / outputHeight) * 0.85), 'render')
    }

    onProgress?.(0.9, 'encode')
    const done = await sendAndWait({ command: 'finish' })
    if ('error' in done) {
      throw new ImageExportError(done.code, done.error)
    }
    if (!('done' in done)) {
      throw new ImageExportError('encode_failed', '导出编码器未返回有效结果')
    }
    onProgress?.(1, 'encode')
    return {
      bytes: done.bytes,
      mime: done.mime,
      extension: done.extension,
      usedSimd: done.usedSimd,
    }
  } finally {
    cleanup()
  }
}
