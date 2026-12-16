import { createStore } from 'zustand/vanilla'
import type { components } from '../../api/schema'
import type { SharedSelection } from '../../creative-image/state/editRegion.ts'
import type { ImageSession } from '../../creative-image/state/session.ts'

export type ImageContext = NonNullable<components['schemas']['CreativeAgentRunPayload']['image_context']>
export type ImageSource = {
  label: string
  share?: () => SharedSelection
  prepare: (draft: SharedSelection | null, signal: AbortSignal) => Promise<ImageContext>
}

// Scoped to one opened editor. No image engine, pixels or pending operations
// ever enter the canvas bundle or the persisted conversation queue.
export const imageComposer = () => createStore<{
  editor: ImageSource | null
  prefill: boolean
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
