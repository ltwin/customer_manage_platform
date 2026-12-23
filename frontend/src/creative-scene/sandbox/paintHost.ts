import { sandboxFrame } from './frame.ts'
import { COMPILE_TIMEOUT_MS, isRecord, SANDBOX_PAGE } from './protocol.ts'
import {
  PaintFailure, readPaintReply, validatePaintInput, type PaintInput, type PaintOutput, type PaintRequest, type PaintVersion,
} from './paintProtocol.ts'

function nonce() {
  return crypto.randomUUID().replaceAll('-', '')
}

// Never pool a painting frame. Its only reply channel is transferred once,
// and a late message cannot be attributed to the next render or to geometry.
export async function compilePainting(input: PaintInput, signal?: AbortSignal, version: PaintVersion = 1): Promise<PaintOutput> {
  signal?.throwIfAborted()
  const snapshot = structuredClone(input)
  validatePaintInput(snapshot, version)
  const request: PaintRequest = { kind: 'paint', version, instance: nonce(), id: nonce(), input: snapshot }
  const { port1, port2 } = new MessageChannel()
  const timeout = AbortSignal.timeout(COMPILE_TIMEOUT_MS)
  const lifetime = signal ? AbortSignal.any([signal, timeout]) : timeout
  let frame: ReturnType<typeof sandboxFrame> | undefined
  let stop: (() => void) | undefined
  try {
    const result = await new Promise<unknown>((resolve, reject) => {
      stop = () => reject(signal?.aborted ? signal.reason : new PaintFailure('timeout'))
      lifetime.addEventListener('abort', stop, { once: true })
      let sent = false
      port1.onmessage = e => resolve(e.data)
      port1.onmessageerror = () => reject(new Error('绘画结果无法读取'))
      frame = sandboxFrame(document.body, SANDBOX_PAGE, data => {
        if (sent || !isRecord(data) || data.type !== 'ready' || Object.keys(data).length !== 1) return
        sent = true
        frame?.post(request, [port2])
      })
    })
    lifetime.throwIfAborted()
    return readPaintReply(result, request)
  } finally {
    if (stop) lifetime.removeEventListener('abort', stop)
    port1.close()
    port2.close()
    frame?.destroy()
  }
}
