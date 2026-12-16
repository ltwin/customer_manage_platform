import type { components } from '../../api/schema'
import { request, ApiError } from '../../api/transport.ts'
import { getAuthSnapshot } from '../../auth/session.ts'
import { currentAccount } from '../../creative-canvas/editor/api.ts'
import { onCanvasInvalidate } from '../../creative-canvas/editor/canvasEvents.ts'
import { invalidateReads } from '../../creative-canvas/editor/readCache.ts'
import { isTransientImageError } from '../api.ts'
import { onlineJobs } from './jobs.ts'

export function watchEditorJobs(account: string, canvas: string, doc: string, drawing: () => boolean,
  active: (ids: Set<string>) => void) {
  const lifetime = new AbortController()
  const { signal } = lifetime
  const epoch = getAuthSnapshot().sessionEpoch
  const valid = () => {
    if (currentAccount() !== account || epoch !== getAuthSnapshot().sessionEpoch) lifetime.abort()
    signal.throwIfAborted()
  }
  function post<T>(route: string, body: unknown, signal: AbortSignal) {
    valid()
    return request<T>('/creative/image-jobs/' + route, { method: 'POST', body: JSON.stringify(body), signal })
  }
  const wake = onlineJobs({
    claim: (body, signal) => post('claim', body, signal),
    renew: (id, body, signal) => post(encodeURIComponent(id) + '/lease', body, signal),
    complete: async (id, body, signal) => {
      const result = await post<components['schemas']['ImageJobResult']>(encodeURIComponent(id) + '/complete', body, signal)
      if (result.state === 'succeeded') invalidateReads()
      return result
    },
    execute: async (job, signal) => {
      const { executeJob } = await import('./execute.ts')
      valid()
      return executeJob(account, canvas, job, signal, drawing)
    },
    transient: isTransientImageError,
  }, canvas, doc, crypto.randomUUID(), signal)
  let revision = 0
  let visible = new Set<string>()
  const refresh = async () => {
    valid()
    const current = ++revision
    const value = await request<components['schemas']['ActiveImageJobs']>(
      '/creative/documents/' + encodeURIComponent(doc) + '/image-jobs', { signal })
    if (current !== revision || signal.aborted) return
    const next = new Set(value.jobs.flatMap(j => j.layer_id ? [j.layer_id] : []))
    if (next.size !== visible.size || Array.from(next).some(id => !visible.has(id))) {
      visible = next
      active(next)
    }
  }
  let timer = 0
  let last = 0
  const trigger = () => {
    if (timer || signal.aborted || !navigator.onLine || currentAccount() !== account) return
    timer = window.setTimeout(() => {
      timer = 0
      last = Date.now()
      void refresh().catch(() => {})
      void wake().catch(err => {
        if (!signal.aborted && err instanceof ApiError && err.code === 'image_job_lease_lost') trigger()
      })
    }, Math.max(150, Math.min(1000, last + 1000 - Date.now())))
  }
  const off = onCanvasInvalidate(trigger)
  window.addEventListener('focus', trigger)
  window.addEventListener('online', trigger)
  active(visible)
  trigger()
  return () => {
    lifetime.abort()
    active(new Set())
    window.clearTimeout(timer)
    window.removeEventListener('focus', trigger)
    window.removeEventListener('online', trigger)
    off()
  }
}
