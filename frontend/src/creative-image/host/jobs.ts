import type { components } from '../../api/schema'
type Schema = components['schemas']
export type ImageJob = Schema['ImageJob']
type Lease = Schema['ImageJobLease']
type Completion = Schema['ImageJobComplete']
export type JobIO = {
  claim(body: Schema['ImageJobClaim'], signal: AbortSignal): Promise<Schema['ImageJobClaimResult']>
  renew(id: string, body: Lease, signal: AbortSignal): Promise<Schema['ImageJobLeaseResult']>
  complete(id: string, body: Completion, signal: AbortSignal): Promise<Schema['ImageJobResult']>
  execute(job: ImageJob, signal: AbortSignal): Promise<NonNullable<Completion['result']>>
  transient(err: unknown): boolean
}

export function pause(ms: number, signal: AbortSignal) {
  signal.throwIfAborted()
  return new Promise<void>((resolve, reject) => {
    const abort = () => { clearTimeout(timer); reject(signal.reason) }
    const timer = setTimeout(() => { signal.removeEventListener('abort', abort); resolve() }, ms)
    signal.addEventListener('abort', abort, { once: true })
  })
}

// A lease is never shared between claims. Losing it cancels the entire render,
// including pending downloads and candidate uploads. Only completion can be replayed.
export async function executeLease(job: ImageJob, session: string, io: JobIO, parent: AbortSignal,
  heartbeat = 10_000) {
  const lifetime = new AbortController()
  const signal = AbortSignal.any([parent, lifetime.signal])
  const lease = { session_id: session, generation: job.generation, lease_token: job.lease_token }
  let publishing = false
  const renew = async () => {
    while (!signal.aborted) {
      await pause(heartbeat, signal)
      try {
        await io.renew(job.id, lease, AbortSignal.any([signal, AbortSignal.timeout(heartbeat)]))
      } catch {
        // The server may have committed a completion whose response is still
        // in flight. Let that exact request finish, never start new work.
        if (!publishing) lifetime.abort()
        return
      }
    }
  }
  void renew().catch(() => lifetime.abort())
  try {
    signal.throwIfAborted()
    let body: Completion
    try {
      body = { ...lease, result: await io.execute(job, signal) }
    } catch (err) {
      signal.throwIfAborted()
      const message = err instanceof Error && /^[\u3400-\u9fff]/.test(err.message) ?
        Array.from(err.message).slice(0, 500).join('') : '图像处理未完成，请重新尝试'
      body = { ...lease, error: { code: 'render_failed', message } }
    }
    publishing = true
    for (let attempt = 0; ; attempt++) {
      signal.throwIfAborted()
      try {
        return await io.complete(job.id, body, AbortSignal.any([signal, AbortSignal.timeout(45_000)]))
      } catch (err) {
        if (attempt >= 2 || !io.transient(err)) throw err
        await pause(500 * (attempt + 1), signal)
      }
    }
  } finally {
    lifetime.abort()
  }
}

// One drain at a time. Wakes during a claim must survive an empty response;
// an empty queue never launches another timer or network request on its own.
export function onlineJobs(io: JobIO, canvas: string, doc: string, session: string, signal: AbortSignal) {
  let again = false
  let busy = false
  return async function wake() {
    again = true
    if (busy) return
    busy = true
    try {
      while (again && !signal.aborted) {
        again = false
        const { job } = await io.claim({ canvas_id: canvas, document_id: doc,
          session_id: session, image_render: 'paint-v1',
          kinds: ['transform_image_layer', 'edit_image_doc', 'inspect_image', 'export_image'] }, signal)
        if (!job) continue
        await executeLease(job, session, io, signal)
        again = true
      }
    } finally {
      busy = false
    }
  }
}
