import type { ImageLayer, ImageState, ImageResolutionResult } from '../api.ts'
import { adjustmentReads, expectedMapForUnits, writtenUnitsForOps, type ImageOperation, type LayerPatch } from './apply.ts'
import { buildInverseOps, type UndoEntry } from './undo.ts'

type Snapshot = { revision: string; unit_revs: Record<string, string>; image: ImageState }

function resolutionOp(before: ImageLayer | undefined, after: ImageLayer): ImageOperation {
  const id = after.id
  if (!before) return { op: 'add_layers', layers: [after] }
  if (before.manifest_root_id !== after.manifest_root_id)
    return { op: 'set_layer_pixels', id, manifest_root_id: after.manifest_root_id ?? '',
      pixel_bounds: after.pixel_bounds, transform_source: after.transform_source }
  if (before.mask?.manifest_root_id !== after.mask?.manifest_root_id)
    return { op: 'set_mask_pixels', id, manifest_root_id: after.mask?.manifest_root_id ?? '' }

  const patch: LayerPatch = { id }
  for (const key of ['name', 'color_tag', 'blend_mode', 'visible', 'opacity', 'fill_opacity', 'offset_x', 'offset_y'] as const) {
    if (before[key] !== after[key]) Object.assign(patch, { [key]: after[key] })
  }
  if (after.adjustment && JSON.stringify(after.adjustment) !== JSON.stringify(before.adjustment))
    patch.adjustment = after.adjustment
  return { op: 'update_layers', layers: [patch] }
}

// Use only the adjacent authoritative revisions. Neither the original
// assistant action nor a newer head is the inverse of a manual merge.
export function reviewHistoryEntry(result: ImageResolutionResult, before: Snapshot, after: Snapshot): UndoEntry {
  const old = before.image.layers.find(l => l.id === result.layer_id)
  const next = after.image.layers.find(l => l.id === result.layer_id)
  if (!next || result.previous_revision !== before.revision || result.written_revision !== after.revision ||
      BigInt(after.revision) !== BigInt(before.revision) + 1n) throw new Error('未能核对合并版本')
  const forwardOps = [resolutionOp(old, next)]
  const inverse = buildInverseOps(before.image, forwardOps)
  if (!inverse) throw new Error('未能核对合并内容')
  const units = writtenUnitsForOps(after.image, inverse.inverseOps)
  if (!units.length || units.some(u => after.unit_revs[u] !== after.revision)) throw new Error('合并范围已变化')
  return {
    id: result.resolution_id, label: old ? '处理冲突' : '另存候选图层',
    confirmedRevision: Number(after.revision),
    // add_layers is the optimistic projection only. The server owns
    // paint bindings and can restore them from this exact snapshot.
    ...(!old && (next.paint_source || next.mask?.paint_source) && { copyRevision: after.revision }),
    ...(old && old.paint_source?.clean && old.manifest_root_id !== next.manifest_root_id &&
      { restoreUnits: ['layer:' + next.id + ':pixels'], mergeFrom: before.revision }),
    ...(old?.mask?.paint_source?.clean && old.mask.manifest_root_id !== next.mask?.manifest_root_id &&
      { restoreUnits: ['layer:' + next.id + ':mask'], mergeFrom: before.revision }),
    unitRevsBefore: expectedMapForUnits(before.unit_revs, writtenUnitsForOps(before.image, forwardOps)),
    unitRevsAfter: expectedMapForUnits(after.unit_revs, units),
    readRevs: expectedMapForUnits(before.unit_revs, adjustmentReads(before.image, forwardOps)),
    forwardOps, ...inverse,
  }
}
