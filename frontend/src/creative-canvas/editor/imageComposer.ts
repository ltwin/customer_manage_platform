import { createStore } from 'zustand/vanilla'
import type { components } from '../../api/schema'
import type { SharedSelection } from '../../creative-image/state/editRegion.ts'
import type { ImageSession } from '../../creative-image/state/session.ts'

export type ImageContext = NonNullable<components['schemas']['CreativeAgentRunPayload']['image_context']>
export type ConflictDraft = {
  context: ImageContext & { resolution_id: string }
  label: string
  canDelegate: boolean
}
export type ConflictPlan = { resolution_id: string; at_revision: string; run_id: string; onDelegated: () => void }
export type ImageSource = {
  label: string
  selectionKey: string
  selected: import('./promptReferences.ts').SceneRefDraft
  current: () => import('./ScenePicker.tsx').SceneObjects
  refresh: (queued: ImageContext, signal: AbortSignal) => Promise<ImageContext>
  share?: () => SharedSelection
  prepare: (draft: SharedSelection | null, signal: AbortSignal, conflict?: ConflictDraft, refs?: import('./promptReferences.ts').SceneRefDraft[]) => Promise<ImageContext>
}

// Scoped to one opened editor. No image engine, pixels or pending operations
// ever enter the canvas bundle or the persisted conversation queue.
export const imageComposer = () => createStore<{
  editor: ImageSource | null
  prefill: boolean | ConflictDraft
  review?: (plan: ConflictPlan) => void
}>(() => ({ editor: null, prefill: false }))
export type ImageComposer = ReturnType<typeof imageComposer>
export const noImage = imageComposer()

type InputSession = Pick<ImageSession, 'subscribe' | 'snapshot' | 'pendingAgentInputs'>

// Hold the selection and layer identities from the click, even if the artist
// paints or selects another layer while the confirmation is open.
export function confirmedImageContext(
  session: InputSession,
  ids: readonly string[],
  target: ImageContext['target'],
  signal: AbortSignal,
): Promise<ImageContext> {
  const layer_ids = [...new Set(ids)]
  return new Promise((resolve, reject) => {
    function stop() {
      unsubscribe()
      signal.removeEventListener('abort', cancel)
    }
    function cancel() {
      stop()
      reject(signal.reason)
    }
    function check() {
      const { base, documentID, status, localSave, draftCandidates } = session.snapshot()
      if (!base || base.trashed_at || status.kind === 'loading' || status.kind === 'unavailable' ||
        status.kind === 'trashed' || draftCandidates.length || localSave?.conflict || localSave?.sizeRejected) {
        stop()
        reject(new Error('请先处理图像文档中未同步的改动'))
        return
      }
      if (status.kind === 'error') {
        stop()
        reject(new Error(status.message))
        return
      }
      if (session.pendingAgentInputs(layer_ids)) {
        if (localSave?.error) {
          stop()
          reject(new Error('图像保存失败，指令未发送。请在同步后重试'))
        }
        return
      }
      stop()
      const layers = new Map(base.image.layers.map(layer => [layer.id, layer]))
      if (layer_ids.some(id => !layers.has(id)) ||
          (target === 'mask' && (layer_ids.length !== 1 || !layers.get(layer_ids[0]!)?.mask))) {
        reject(new Error('目标图层或蒙版已变化，请重新选择'))
        return
      }
      resolve({ document_id: documentID, revision: base.revision, layer_ids, target })
    }
    const unsubscribe = session.subscribe(check)
    signal.addEventListener('abort', cancel, { once: true })
    if (signal.aborted) cancel()
    else check()
  })
}

// Only an unsent instruction may advance to a newer revision. Grants are
// bound to one revision. Never infer a replacement from the current UI.
export async function refreshQueuedImage(
  session: InputSession & Pick<ImageSession, 'refreshForQueue'>,
  queued: ImageContext, signal: AbortSignal,
): Promise<ImageContext> {
  if (session.snapshot().documentID !== queued.document_id)
    throw new Error('请打开这条消息原来的图像文档')
  await confirmedImageContext(session, [], 'image', signal)
  await session.refreshForQueue(signal)
  const current = await confirmedImageContext(session, queued.layer_ids, queued.target, signal)
  if (queued.selection_input_id || queued.resolution_id) {
    if (current.revision !== queued.revision)
      throw new Error('图像已更新，请重新确认选区或冲突范围')
    return queued
  }
  return current
}
