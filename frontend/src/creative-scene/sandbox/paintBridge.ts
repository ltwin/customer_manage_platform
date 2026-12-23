import { isPaintDiagnostic } from './paintFailure.ts'
import { PaintFailure, validatePaintRequest, validatePaintOutput, type PaintReply } from './paintProtocol.ts'

declare const __PAINT_SANDBOX_WORKER__: string
let used = false

// This runs in the opaque frame, never in the module's realm. The Worker
// knows neither the request identity nor the port back to the editor.
export function servePaint(request: unknown, port: MessagePort) {
  if (used) return port.close()
  used = true
  try { validatePaintRequest(request) } catch { return port.close() }
  const { kind, version, instance, id, input } = request
  const identity = { kind, version, instance, id }
  const url = URL.createObjectURL(new Blob([__PAINT_SANDBOX_WORKER__], { type: 'text/javascript' }))
  const worker = new Worker(url)
  let finished = false
  function finish(reply: PaintReply) {
    if (finished) return
    finished = true
    worker.terminate()
    URL.revokeObjectURL(url)
    port.postMessage(reply)
    port.close()
  }
  worker.onmessage = ({ data }) => {
    try {
      if (data === 'syntax' || data === 'runtime' || data === 'limit' || data === 'invalid') {
        return finish({ ...identity, error: data })
      }
      if (isPaintDiagnostic(data, version, !!input.brush_features)) return finish({ ...identity, ...data })
      validatePaintOutput(data, input, version)
      finish({ ...identity, output: data })
    } catch (err) {
      finish({ ...identity, ...(err instanceof PaintFailure ? err.diagnostic() : { error: 'invalid' as const }) })
    }
  }
  worker.onerror = e => {
    e.preventDefault()
    finish({ ...identity, error: 'runtime' })
  }
  worker.onmessageerror = () => finish({ ...identity, error: 'invalid' })
  worker.postMessage({ version, input })
}
