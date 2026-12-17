import { useLayoutEffect, type RefObject } from 'react'
import { confirmedImageContext, refreshQueuedImage, type ImageComposer } from '../../creative-canvas/editor/imageComposer.ts'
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
    const layer = layerID ? state.layers.find(l => l.id === layerID) : undefined
    const names = ids.length > 1 ? new Map(state.layers.map(l => [l.id, l.name])) : undefined
    const title = base.title || '未命名图像文档'
    composer.setState({ editor: {
      label: title + ' · 已同步至 v' + base.revision,
      selectionKey: JSON.stringify([face, ...[...ids].sort()]),
      selected: {
        image: true, documentID: document, title, objectIDs: [...ids],
        names: ids.map(id => layer?.name ?? names?.get(id) ?? ''),
        ...(mask && layer && { mask: true }),
      },
      current: () => ({
        title,
        objects: state.layers.map(({ id, name, kind, parent_id, order, mask }) =>
          ({ id, name, kind, parent_id, order: -order, hasMask: !!mask })),
      }),
      refresh: (queued, signal) => refreshQueuedImage(session, queued, signal),
      share: layer && selection?.max ? () => new SharedSelection({
        account, document, canvasID, nodeID, revision: base.revision, canvasRevision: base.unit_revs.canvas,
        sessionID, layerID: layer.id, layerName: layer.name, documentTitle: title, face,
      }, state, selection) : undefined,
      async prepare(draft, signal, conflict, refs = []) {
        if (conflict) {
          const requested = conflict.context
          if (draft || requested.document_id !== document) throw new Error('冲突不属于当前文档，请重新查看')
          const current = await confirmedImageContext(session, requested.layer_ids, requested.target, signal)
          if (current.revision !== requested.revision) throw new Error('图像已变化，请重新查看冲突')
          return { ...current, resolution_id: requested.resolution_id }
        }
        // Sharing explicitly pins the original layer, irrespective of later clicks.
        const binding = draft?.binding
        // Only visible, submitted references can supply a target. Deleting a
        // chip must never reinstate the editor's live selection at send time.
        const local = refs.filter(ref => ref.image && ref.documentID === document)
        const targets = local.some(ref => !ref.objectIDs.length) ? [] : local.flatMap(ref => ref.objectIDs)
        const target = local.length === 1 && local[0]?.mask ? 'mask' : 'image'
        const context = await confirmedImageContext(session, binding ? [binding.layerID] : targets, binding?.face ?? target, signal)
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
