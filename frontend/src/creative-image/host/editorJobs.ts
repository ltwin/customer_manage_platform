import { needsBrushPage } from './jobs.ts'
import type { components } from '../../api/schema'
import { request } from '../../api/transport.ts'
import { getAuthSnapshot } from '../../auth/session.ts'
import { currentAccount } from '../../creative-canvas/editor/api.ts'
import { onCanvasInvalidate } from '../../creative-canvas/editor/canvasEvents.ts'
import type { SceneJobLauncher } from '../../creative-scene/host/launcher.ts'

export function watchEditorJobs(host: SceneJobLauncher | undefined, account: string, doc: string,
  drawing: () => boolean, active: (ids: Set<string>) => void, waiting: (value: boolean) => void) {
  const release = host?.preferImage(doc, drawing)
  const lifetime = new AbortController()
  const { signal } = lifetime
  const epoch = getAuthSnapshot().sessionEpoch
  const valid = () => {
    if (currentAccount() !== account || epoch !== getAuthSnapshot().sessionEpoch) lifetime.abort()
    signal.throwIfAborted()
  }
  let revision = 0
  let visible = new Set<string>()
  let retry = 0
  let recovery = 0
  const nudged = new Set<string>()
  const refresh = async () => {
    valid()
    const current = ++revision
    const value = await request<components['schemas']['ActiveImageJobs']>(
      '/creative/documents/' + encodeURIComponent(doc) + '/image-jobs', { signal })
    if (current !== revision || signal.aborted) return
    // Empty claims also mean idle, busy or out of order. Only a known
    // queued task can trigger an upgrade hint, even for a new layer.
    const pending = needsBrushPage(value.jobs, host?.imageBrushFeatures ?? [])
    waiting(pending)
    // An unclaimed ready probe offers the original editor a short head
    // start. Recheck once after it opens to recovery, even without SSE.
    const queued = value.jobs.filter(j => j.kind === 'edit_image_doc' && j.state === 'queued' &&
      j.brush_features?.includes('studio-v1'))
    if (host && !recovery && queued.some(j => !nudged.has(j.id))) {
      for (const j of queued) nudged.add(j.id)
      recovery = window.setTimeout(() => {
        recovery = 0
        if (!signal.aborted) host.poke()
      }, 3500)
    }
    for (const id of nudged) if (!queued.some(j => j.id === id)) nudged.delete(id)
    window.clearTimeout(retry)
    retry = pending ? window.setTimeout(trigger, 4000) : 0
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
    }, Math.max(150, Math.min(1000, last + 1000 - Date.now())))
  }
  const resized = () => { if (retry) trigger() }
  const off = onCanvasInvalidate(trigger)
  window.addEventListener('focus', trigger)
  window.addEventListener('resize', resized)
  window.addEventListener('online', trigger)
  active(visible)
  trigger()
  return () => {
    release?.()
    lifetime.abort()
    active(new Set())
    window.clearTimeout(timer)
    window.clearTimeout(recovery)
    waiting(false)
    window.clearTimeout(retry)
    window.removeEventListener('resize', resized)
    window.removeEventListener('focus', trigger)
    window.removeEventListener('online', trigger)
    off()
  }
}
