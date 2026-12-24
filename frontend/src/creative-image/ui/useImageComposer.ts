import { SharedTipPreview } from './TipPreview.tsx'
import { useLayoutEffect, useMemo, type RefObject } from 'react'
import { confirmedImageContext, refreshQueuedImage, type ImageComposer } from '../../creative-canvas/editor/imageComposer.ts'
import { waitForTrialInputs } from '../state/session.ts'
import { pictureRevision } from '../state/apply.ts'
import { selectionSummary } from '../host/input.ts'
import { readSelectionSnapshot, rememberSelection } from '../../creative-canvas/editor/selectionSnapshots.ts'
import type { ImageSession, ImageSessionSnapshot } from '../state/session.ts'
import type { Selection } from '../state/selection.ts'
import type { MaterialChoice } from '../api.ts'
import type { TileWorkerPool } from '../workers/pool.ts'

export function useImageComposer(
  composer: ImageComposer | undefined,
  sessionRef: RefObject<ImageSession | null>, poolRef: RefObject<TileWorkerPool | null>,
  snapshot: ImageSessionSnapshot | null, canvasID: string, nodeID: string,
  ids: readonly string[], mask: boolean, selection: Selection | null, blocked: boolean, choices: readonly MaterialChoice[],
  brush: import('./useBrush.ts').BrushController,
) {
  const pixelKey = useMemo(() => selection?.max ? crypto.randomUUID() : undefined, [selection])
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
    const { accountID: account, documentID: document } = snapshot
    const face = mask ? 'mask' : 'image'
    const layerID = ids.length === 1 ? ids[0] : undefined
    const layer = layerID ? state.layers.find(l => l.id === layerID) : undefined
    const names = ids.length > 1 ? new Map(state.layers.map(l => [l.id, l.name])) : undefined
    const title = base.title || '未命名图像文档'
    composer.setState({ editor: {
      hint: brush.hint, takeBrush: brush.takeBrush, BrushPreview: SharedTipPreview,
      waitForTrial: (targets, signal) => waitForTrialInputs(account, document, targets, signal),
      pixelKey,
      materialKey: choices.length && base.image_materials_enabled ? JSON.stringify(choices) : undefined,
      materialCount: choices.length,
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
      async refresh(queued, signal) {
        const context = await refreshQueuedImage(session, queued, signal, revision => {
          const doc = session.snapshot().base
          return !!doc && BigInt(revision) >= BigInt(pictureRevision(doc)) && BigInt(revision) <= BigInt(doc.revision)
        })
        if (context.selection_snapshot && (!context.materials_version || context.revision !== queued.revision)) {
          const source = { account, document, canvasID, nodeID, revision: queued.revision }
          const frozen = readSelectionSnapshot(context.selection_snapshot, source)
          if (!frozen) throw new Error('发送时的选区已失效，请重新框选后发送')
          if (context.revision !== queued.revision) {
            context.selection_snapshot = rememberSelection({ ...source, revision: context.revision }, frozen)
          }
        }
        return context
      },
      async prepare(signal, conflict, refs = [], omit, hint) {
        if (conflict) {
          const requested = conflict.context
          if (requested.document_id !== document) throw new Error('冲突不属于当前文档，请重新查看')
          const current = await confirmedImageContext(session, requested.layer_ids, requested.target, signal)
          if (current.revision !== requested.revision) throw new Error('图像已变化，请重新查看冲突')
          return { ...current, resolution_id: requested.resolution_id }
        }
        const frozen = hint && structuredClone(hint)
        // Only visible, submitted references can supply a target. Deleting a
        // chip must never reinstate the editor's live selection at send time.
        const local = refs.filter(ref => ref.image && ref.documentID === document)
        const targets = local.some(ref => !ref.objectIDs.length) ? [] : local.flatMap(ref => ref.objectIDs)
        const target = local.length === 1 && local[0]?.mask ? 'mask' : 'image'
        const context = await confirmedImageContext(session, targets, target, signal)
        if (frozen) context.brush_hint = frozen
        signal.throwIfAborted()
        const current = session.snapshot().base
        // Snapshot the selection held at send time, never a later live edit.
        if (current?.image_materials_enabled) {
          context.materials_version = 1
          context.materials_revision = current.unit_revs['cg:materials']
          if (!omit?.materials && choices.length) {
            context.material_selection = structuredClone([...choices])
          }
        }
        if (!omit?.pixels && selection?.max && current && current.unit_revs.canvas === base.unit_revs.canvas &&
            selection.width === current.image.canvas.width && selection.height === current.image.canvas.height) {
          const summary = selectionSummary(selection)
          if ('bounds' in summary) {
            context.selection_bounds = summary.bounds
            context.selection_snapshot = rememberSelection({ account, document, canvasID, nodeID, revision: context.revision }, selection)
          }
        }
        return context
      },
    } })
  }, [composer, sessionRef, poolRef, snapshot, canvasID, nodeID, ids, mask, selection, blocked, pixelKey, choices, brush])
  useLayoutEffect(() => () => composer?.setState({ editor: null }), [composer])
}
