import type { components } from '../../api/schema'
import { request } from '../../api/transport.ts'
import { getAuthSnapshot } from '../../auth/session.ts'
import { selectionPage, forgetSelection } from '../../creative-canvas/editor/selectionSnapshots.ts'
import { currentAccount } from '../../creative-canvas/editor/api.ts'
import { invalidateReads } from '../../creative-canvas/editor/readCache.ts'
import type { Ticker } from '../../creative-scene/host/ticker.ts'
import { executeLease, type ImageJob, type JobIO } from './jobs.ts'
import { reportPainting } from './paintProgress.ts'
import { isTransientImageError } from './transient.ts'

const brushFeatures: components['schemas']['ImageBrushFeature'][] = ['fine-v1', 'studio-v1', 'contour-v1']

export type ImageJobs = {
  brushFeatures?: () => readonly string[]
  claim(documentID?: string, retryRevision?: string): Promise<ImageJob | null>
  run(job: ImageJob, drawing: () => boolean): Promise<unknown>
}

// This port stays in the workspace chunk. It has no runtime dependency on
// pixel workers or the GPU engine until a page has won a lease.
export function pageImages(account: string, ticker: Ticker): ImageJobs {
  const epoch = getAuthSnapshot().sessionEpoch
  const session = selectionPage
  const valid = () => currentAccount() === account && epoch === getAuthSnapshot().sessionEpoch
  let capability: Promise<boolean> | undefined
  let failed = false
  let retryAt = 0
  const eligible = () => typeof Worker !== 'undefined' && window.matchMedia('(pointer: fine)').matches &&
    window.innerWidth >= 1024 && !!navigator.gpu
  let missingAdapter = false
  const probe = async () => {
    missingAdapter = !(await navigator.gpu.requestAdapter())
    return !missingAdapter
  }
  function post<T>(path: string, body: unknown, signal: AbortSignal) {
    if (!valid()) throw new Error('登录账号已变化')
    return request<T>('/creative/image-jobs/' + path, { method: 'POST', body: JSON.stringify(body), signal })
  }
  const io: Omit<JobIO, 'execute'> = {
    claim: (body, signal) => post('claim', body, signal),
    renew: (id, body, signal) => post(encodeURIComponent(id) + '/lease', body, signal),
    complete: async (id, body, signal) => {
      const result = await post<components['schemas']['ImageJobResult']>(encodeURIComponent(id) + '/complete', body, signal)
      if (result.state === 'succeeded') invalidateReads()
      return result
    },
    transient: isTransientImageError,
  }
  return {
    brushFeatures: () => eligible() && !failed && !missingAdapter ? brushFeatures : [],
    async claim(documentID, retryRevision) {
      if (!valid() || !eligible() || !navigator.onLine || failed || performance.now() < retryAt) return null
      capability ??= probe().catch(() => { missingAdapter = true; return false })
      if (!await capability) {
        capability = undefined
        retryAt = performance.now() + 10_000
        return null
      }
      // Only an actual editor can vouch for a pending draft. Keep this
      // import lazy for account-level hosts with no image document open.
      const editor = documentID && !retryRevision
        ? (await import('../state/session.ts')).warmImageSnapshot(account, documentID) : null
      const { job } = await io.claim({
        ...(editor?.base && editor.status.kind !== 'loading' && { editor_session_id: editor.tabSessionID }),
        scope: 'account', document_id: documentID, session_id: session, image_render: 'composite-v1', positioning: true,
        brush_features: brushFeatures,
        ...(retryRevision && { retry_preview_revision: retryRevision }),
        kinds: retryRevision ? ['refresh_preview'] : ['get_image_selection', 'paint_image', 'transform_image_layer', 'edit_image_doc', 'inspect_image', 'export_image', 'refresh_preview'],
      }, AbortSignal.timeout(15_000))
      return job
    },
    async run(job, drawing) {
      const device = new AbortController()
      const lost = () => {
        retryAt = performance.now() + 10_000
        capability = undefined
        // No terminal failure for a transient device loss. A healthy page
        // can reclaim the job when this lease expires.
        device.abort()
      }
      const progress = job.tool_step_id && (job.kind === 'paint_image' || (job.kind === 'edit_image_doc' && job.input.repaint))
        ? reportPainting(account, job.tool_step_id, job.generation) : undefined
      const receipt = await executeLease(job, session, {
        ...io,
        onCheck: progress?.onCheck,
        renew: async (...args) => {
          const renewal = await io.renew(...args)
          // A long upload or a paused job may not cross a tile boundary.
          // Keep its status alive only while the server renews the lease.
          progress?.refresh()
          return renewal
        },
        execute: async (j, signal) => {
          const { executeJob } = await import('./execute.ts').catch(() => {
            failed = true
            throw new Error('页面没能加载图像处理模块，请刷新后重试')
          })
          if (!valid()) device.abort()
          signal.throwIfAborted()
          const result = await executeJob(account, j.canvas_id, j, signal, drawing, lost, progress?.show)
          progress?.show({ phase: 'confirming' })
          return result
        },
      }, device.signal, 10_000, (ms, signal) => ticker.wait(ms, signal)).finally(() => progress?.close())
      if (job.kind === 'get_image_selection' && receipt.state === 'succeeded' &&
          typeof job.input.selection_snapshot === 'string') forgetSelection(job.input.selection_snapshot)
      return receipt
    },
  }
}
