import { useLayoutEffect, type RefObject } from 'react'
import { confirmedImageContext, type ImageComposer } from '../../creative-canvas/editor/imageComposer.ts'
import { SharedSelection } from '../state/editRegion.ts'
import { stageSharedSelection } from '../session.ts'
import type { ImageSession, ImageSessionSnapshot } from '../state/session.ts'
import type { Selection } from '../state/selection.ts'
import type { TileWorkerPool } from '../workers/pool.ts'

export function useImageComposer(
  composer: ImageComposer | undefined,
  sessionRef: RefObject<ImageSession | null>, poolRef: RefObject<TileWorkerPool | null>,
  snapshot: ImageSessionSnapshot | null, canvasID: string, nodeID: string,
  ids: readonly string[], mask: boolean, selection: Selection | null, blocked: boolean,
) {
  useLayoutEffect(() => {
    if (!composer) return
    const session = sessionRef.current
    const pool = poolRef.current
    const base = snapshot?.base
    const state = snapshot?.projected
    if (!session || !pool || !snapshot || !base || !state || blocked) {
      composer.setState({ editor: null })
      return
    }
    const { accountID: account, documentID: document, tabSessionID: sessionID } = snapshot
    const face = mask ? 'mask' : 'image'
    const layerID = ids.length === 1 ? ids[0] : undefined
    const layer = state.layers.find(l => l.id === layerID)
    const label = layer ? layer.name + (mask ? ' · 蒙版' : '') : ids.length ? ids.length + ' 个图层' : '当前画布'
    composer.setState({ editor: {
      label: label + ' · 已同步至 v' + base.revision,
      share: layer && selection?.max ? () => new SharedSelection({
        account, document, canvasID, nodeID, revision: base.revision, canvasRevision: base.unit_revs.canvas,
        sessionID, layerID: layer.id, layerName: layer.name, face,
      }, state, selection) : undefined,
      async prepare(draft, signal) {
        // Sharing explicitly pins the original layer, irrespective of later clicks.
        const binding = draft?.binding
        const context = await confirmedImageContext(session, binding ? [binding.layerID] : ids, binding?.face ?? face, signal)
        signal.throwIfAborted()
        if (!draft || !binding) return context
        if (binding.account !== account || binding.document !== document ||
            binding.sessionID !== sessionID || binding.canvasID !== canvasID || binding.nodeID !== nodeID) {
          throw new Error('共享选区不属于当前文档，请移除后重新选择')
        }
        const current = session.snapshot().base
        if (!current || current.revision !== context.revision) throw new Error('图像已变化，请重新发送')
        if (current.unit_revs.canvas !== binding.canvasRevision) throw new Error('画幅已变化，请重新指定选区')
        draft.checkTarget(current.image, binding.layerID, binding.face)
        const staged = await stageSharedSelection(draft, pool, crypto.randomUUID(), new Date().toISOString(), signal, context.revision)
        return { ...context, selection_input_id: staged.input_id }
      },
    } })
  }, [composer, sessionRef, poolRef, snapshot, canvasID, nodeID, ids, mask, selection, blocked])
  useLayoutEffect(() => () => composer?.setState({ editor: null }), [composer])
}
