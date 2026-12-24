import { PaintFailure } from '../../creative-scene/sandbox/paintFailure.ts'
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
  onCheck?: (wake: () => void) => void
}

export function needsBrushPage(jobs: Schema['ActiveImageJobs']['jobs'], supported: readonly string[]) {
  return jobs.some(job => job.state === 'queued' && job.brush_features?.some(feature => !supported.includes(feature)))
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
  heartbeat = 10_000, wait: typeof pause = pause) {
  const lifetime = new AbortController()
  const signal = AbortSignal.any([parent, lifetime.signal])
  const lease = { session_id: session, generation: job.generation, lease_token: job.lease_token }
  let publishing = false
  const renew = async () => {
    // A confirmed stop can arrive in another tab. Wake the current timer,
    // but only a failed server renewal cancels this particular lease.
    let wake = new AbortController()
    io.onCheck?.(() => { if (!publishing) wake.abort() })
    while (!signal.aborted) {
      try {
        await wait(heartbeat, io.onCheck ? AbortSignal.any([signal, wake.signal]) : signal)
      } catch (err) {
        if (!wake.signal.aborted || signal.aborted) throw err
      }
      signal.throwIfAborted()
      wake = new AbortController()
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
      const { brush_hints, brush_partial, ...result } = await io.execute(job, signal)
      body = { ...lease, result,
        ...(Array.isArray(brush_hints) && { brush_hints }),
        ...(brush_partial === true && { brush_partial }) }
    } catch (err) {
      signal.throwIfAborted()
      const error = err instanceof PaintFailure
        ? { code: 'paint_' + err.reason, message: err.message, field: err.field, ...(err.usage && { usage: err.usage }) }
        : { code: 'render_failed', message: '图像处理未完成，请重新尝试' }
      body = { ...lease, error }
    }
    publishing = true
    for (let attempt = 0; ; attempt++) {
      signal.throwIfAborted()
      try {
        return await io.complete(job.id, body, AbortSignal.any([signal, AbortSignal.timeout(45_000)]))
      } catch (err) {
        if (attempt >= 2 || !io.transient(err)) throw err
        await wait(500 * (attempt + 1), signal)
      }
    }
  } finally {
    lifetime.abort()
  }
}
