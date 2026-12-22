import { cloneAdjustment, isAdjustment, type Adjustment } from './adjustment.ts'
import { applyRepaint, copyAnchor, type RepaintOp } from './repaint.ts'
import { assertClipBases } from './layerStack.ts'
import type {
  ImageBounds,
  ImageCanvas,
  ImageLayer,
  ImageMask,
  ImageMaskProperties,
  ImageOrigin,
  ImageState,
} from '../api.ts'
import type { CanvasNode } from '../../creative-canvas/editor/api.ts'

export const MAX_IMAGE_LAYERS = 512

/** Keep the actual revision of a pending or published picture across material edits. */
export function pictureRevision(doc: { revision: string; unit_revs: Record<string, string> }) {
  const units = doc.unit_revs
  if (units['cg:materials'] !== doc.revision || !units.layers || !units.canvas) return doc.revision
  let latest = 1n
  for (const [unit, rev] of Object.entries(units)) {
    if (unit !== 'cg:materials' && BigInt(rev) > latest) latest = BigInt(rev)
  }
  return String(latest)
}

// Reserve 4 KiB per ordinary layer and for the wrapper. A 24-bit LUT
// entry adds up to eight ASCII digits plus a comma. Only serialize near
// the limit, keeping ordinary pen and mask gestures on the cheap path.
export function assertImageCapacity(state: ImageState): void {
  if (state.layers.length > MAX_IMAGE_LAYERS) throw new Error('文档最多支持 512 层，请先精简图层')
  let bound = (state.layers.length + 1) * 4096
  for (const { adjustment } of state.layers) {
    if (adjustment?.type === 'color_lookup') bound += adjustment.settings.cube.length * 9
  }
  if (bound <= 512 * 1024) return
  // Match the server's payload wrapper, omitted false flags, HTML escaping
  // and 67-byte published roots in place of the shorter local raster IDs.
  const native = { ...state }
  delete native.composition
  const raw = JSON.stringify({ layered_image: native }, (key, value: unknown) => {
    if (value === false && (key === 'locked_transparency' || key === 'locked_pixels' || key === 'clipped'))
      return undefined
    if (key === 'manifest_root_id' && typeof value === 'string' && value.startsWith('local-'))
      return 'm2_' + '0'.repeat(64)
    return value
  })
  const bytes = new TextEncoder().encode(raw.replace(/[<>&\u2028\u2029]/g, '\\u0000')).length
  if (bytes > 512 * 1024) throw new Error('图像文档快照超过 512 KiB，请先精简图层')
}

export type LayerPatch = {
  id: string
  adjustment?: Adjustment
  name?: string
  visible?: boolean
  color_tag?: ImageLayer['color_tag']
  blend_mode?: string
  opacity?: number
  fill_opacity?: number
  locked_position?: boolean
  locked_all?: boolean
  locked_transparency?: boolean
  locked_pixels?: boolean
  clipped?: boolean
  mask_properties?: ImageMaskProperties
  offset_x?: number
  offset_y?: number
}

export type LayerPlacement = {
  id: string
  parent_id: string | null
  order: number
}

export type LayerDuplicateSpec = LayerPlacement & {
  source_id: string
}

export type ImageOperation =
  | RepaintOp
  | { op: 'add_layers'; layers: ImageLayer[]; placements?: LayerPlacement[] }
  | { op: 'update_layers'; layers: LayerPatch[] }
  | { op: 'reparent_layers'; layers: LayerPlacement[] }
  | { op: 'duplicate_layers'; layers: LayerDuplicateSpec[]; placements?: LayerPlacement[] }
  | { op: 'remove_layers'; ids: string[]; placements?: LayerPlacement[] }
  | { op: 'merge_layers'; ids: string[]; layer: ImageLayer }
  | { op: 'set_layer_pixels'; evidence_id?: string; id: string; manifest_root_id: string; pixel_bounds: ImageBounds; transform_source?: ImageLayer['transform_source'] }
  | { op: 'set_mask_pixels'; evidence_id?: string; id: string; manifest_root_id: string }
  | { op: 'set_layer_mask'; id: string; mask: ImageMask | null }
  | { op: 'resize_canvas'; canvas: ImageCanvas; shift_x?: number; shift_y?: number }

export function replacementUnit(op: ImageOperation) {
  if (op.op === 'set_layer_pixels') return `layer:${op.id}:pixels`
  if (op.op === 'set_mask_pixels') return `layer:${op.id}:mask`
  return null
}

function cloneSource(source: ImageLayer['transform_source']) {
  return source && { ...source, pixel_bounds: { ...source.pixel_bounds }, ...(source.sampling && { sampling: { ...source.sampling } }) }
}

function cloneLayer(l: ImageLayer): ImageLayer {
  return {
    ...l,
    pixel_bounds: { ...l.pixel_bounds },
    ...(l.adjustment && { adjustment: cloneAdjustment(l.adjustment) }),
    ...(l.transform_source && { transform_source: cloneSource(l.transform_source) }),
    mask: l.mask ? { ...l.mask } : undefined,
  }
}

export function cloneImageState(state: ImageState): ImageState {
  return {
    schema_version: 1,
    canvas: { ...state.canvas },
    source_origin: state.source_origin ? { ...state.source_origin } : undefined,
    // Shared immutable directory. Never duplicate a directory per brush stroke.
    ...(state.composition && { composition: state.composition }),
    layers: state.layers.map(cloneLayer),
  }
}

/** Applies a single image operation onto a cloned ImageState (mirrors backend ops.go). */
export function applyImageOp(state: ImageState, op: ImageOperation, copyOrder?: number): ImageState {
  const next = cloneImageState(state)
  const find = (id: string) => next.layers.find((l) => l.id === id)

  const placements = op.op === 'reparent_layers' ? op.layers : 'placements' in op ? op.placements : undefined
  for (const p of placements ?? []) {
    const target = find(p.id)
    if (!target || target.locked_all || target.locked_position) continue
    target.parent_id = p.parent_id
    target.order = p.order
  }
  switch (op.op) {
    case 'repaint_layer':
      applyRepaint(next, op, copyOrder)
      return next

    case 'add_layers':
      next.layers.push(...op.layers.map(cloneLayer))
      return next

    case 'update_layers':
      for (const patch of op.layers) {
        const target = find(patch.id)
        if (!target) continue
        if (target.locked_all && (patch.locked_all === undefined || patch.locked_all)) continue
        if (target.locked_position && (patch.offset_x !== undefined || patch.offset_y !== undefined)) continue
        if (patch.adjustment && target.adjustment?.type === patch.adjustment.type)
          target.adjustment = cloneAdjustment(patch.adjustment)
        if (patch.name !== undefined) target.name = patch.name
        if (patch.visible !== undefined) target.visible = patch.visible
        if (patch.color_tag !== undefined) target.color_tag = patch.color_tag
        if (patch.blend_mode !== undefined) target.blend_mode = patch.blend_mode
        if (patch.opacity !== undefined) target.opacity = patch.opacity
        if (patch.fill_opacity !== undefined) target.fill_opacity = patch.fill_opacity
        if (patch.locked_all !== undefined) target.locked_all = patch.locked_all
        if (patch.locked_position !== undefined) target.locked_position = patch.locked_position
        if (patch.locked_transparency !== undefined) target.locked_transparency = patch.locked_transparency
        if (patch.locked_pixels !== undefined) target.locked_pixels = patch.locked_pixels
        if (patch.clipped !== undefined) target.clipped = patch.clipped
        if (patch.mask_properties && target.mask) {
          target.mask = { ...target.mask, ...patch.mask_properties }
        }
        if (patch.offset_x !== undefined) target.offset_x = patch.offset_x
        if (patch.offset_y !== undefined) target.offset_y = patch.offset_y
      }
      return next

    case 'reparent_layers':
      return next

    case 'duplicate_layers':
      for (const spec of op.layers) {
        const src = find(spec.source_id)
        if (!src) continue
        const copy = cloneLayer(src)
        copy.id = spec.id
        copy.parent_id = spec.parent_id
        copy.order = spec.order
        next.layers.push(copy)
      }
      return next

    case 'remove_layers': {
      const gone = new Set(op.ids)
      next.layers = next.layers.filter((l) => !gone.has(l.id))
      return next
    }

    case 'merge_layers': {
      const gone = new Set(op.ids)
      next.layers = next.layers.filter((l) => !gone.has(l.id))
      next.layers.push(cloneLayer(op.layer))
      return next
    }

    case 'set_layer_pixels': {
      const target = find(op.id)
      if (target && target.kind === 'pixel' && !target.locked_all && !target.locked_pixels) {
        if (target.paint_source) target.paint_source = { ...target.paint_source, clean: false }
        target.manifest_root_id = op.manifest_root_id || undefined
        target.pixel_bounds = { ...op.pixel_bounds }
        if (op.transform_source) target.transform_source = cloneSource(op.transform_source)
        else delete target.transform_source
      }
      return next
    }

    case 'set_mask_pixels': {
      const target = find(op.id)
      if (target?.mask && !target.locked_all) {
        if (target.mask.paint_source) target.mask.paint_source = { ...target.mask.paint_source, clean: false }
        target.mask.manifest_root_id = op.manifest_root_id || undefined
      }
      return next
    }

    case 'set_layer_mask': {
      const target = find(op.id)
      if (target && !target.locked_all) {
        const source = target.mask?.paint_source
        target.mask = op.mask ? { ...op.mask } : undefined
        if (target.mask && source) target.mask.paint_source = { ...source, clean: false }
      }
      return next
    }

    case 'resize_canvas': {
      next.canvas = { ...op.canvas }
      const shiftX = op.shift_x ?? 0
      const shiftY = op.shift_y ?? 0
      if (shiftX !== 0 || shiftY !== 0) {
        // Matches backend ops.go: a translated canvas origin shifts every pixel layer, including locked ones.
        for (const l of next.layers) {
          if (l.kind === 'pixel' || l.mask) {
            l.offset_x += shiftX
            l.offset_y += shiftY
          }
        }
      }
      return next
    }
  }
}

export function applyImageOps(state: ImageState, ops: readonly ImageOperation[]): ImageState {
  let cur = state
  const anchor = copyAnchor(state, ops)
  for (const [index, op] of ops.entries()) {
    if (op.op === 'duplicate_layers' && index > 0) {
      const written = new Set(writtenUnitsForOps(state, ops.slice(0, index)))
      for (const { source_id } of op.layers) {
        const source = cur.layers.find((layer) => layer.id === source_id)
        const unit = 'layer:' + source_id
        if (source?.kind === 'adjustment' && (written.has(unit) || written.has(unit + ':mask')))
          throw new Error('请先保存调整参数或蒙版，再复制图层')
      }
    }
    const next = applyImageOp(cur, op, anchor?.order)
    if (anchor && op.op === 'repaint_layer' && op.face !== 'mask') anchor.order++
    if (op.op !== 'set_layer_pixels' && op.op !== 'set_mask_pixels' && op.op !== 'set_layer_mask' &&
        op.op !== 'resize_canvas' && (op.op !== 'update_layers' || op.layers.some((p) => p.clipped !== undefined))) {
      assertClipBases(cur.layers, next.layers)
    }
    cur = next
  }
  return cur
}

/** Read dependencies guard the operation but never grant ownership of undo units. */
export function touchedUnitsForOps(state: ImageState, ops: readonly ImageOperation[]): string[] {
  return existingUnits(state, ops, true)
}

export function writtenUnitsForOps(state: ImageState, ops: readonly ImageOperation[]): string[] {
  return existingUnits(state, ops, false)
}

// A group containing hidden children keeps its own revision even when its
// mask and blend mode contribute to the baked pixels. Guard these on redo too.
function mergeGroupReads(state: ImageState, op: Extract<ImageOperation, { op: 'merge_layers' }>) {
  const nodes = new Map(state.layers.map(l => [l.id, l]))
  const visited = new Set(op.ids)
  const reads: string[] = []
  for (const id of op.ids) {
    let parent = nodes.get(id)?.parent_id
    while (parent && parent !== op.layer.parent_id && !visited.has(parent)) {
      visited.add(parent)
      const group = nodes.get(parent)
      reads.push('layer:' + parent)
      if (group?.mask) reads.push('layer:' + parent + ':mask')
      parent = group?.parent_id
    }
  }
  return reads
}

// Read-only versions matter even for the *inverse*: restoring a removed
// adjustment recreates its mask in the original canvas coordinate space.
export function adjustmentReads(state: ImageState, ops: readonly ImageOperation[]): string[] {
  const reads = new Set<string>()
  for (const op of ops) {
    if (op.op === 'repaint_layer') {
      reads.add('canvas')
      reads.add('layer:' + op.id)
      if (op.new_layer_id) reads.add('layer:' + op.id + (op.face === 'mask' ? ':mask' : ':pixels'))
    }
    if (op.op === 'duplicate_layers') {
      for (const spec of op.layers) {
        const layer = state.layers.find((l) => l.id === spec.source_id)
        if (layer?.kind !== 'adjustment') continue
        reads.add('layer:' + layer.id)
        if (layer.mask) {
          reads.add('layer:' + layer.id + ':mask')
          reads.add('canvas')
        }
      }
    }
    if (op.op === 'merge_layers') for (const unit of mergeGroupReads(state, op)) reads.add(unit)
    if (op.op === 'add_layers' && op.layers.some((l) => l.kind === 'adjustment' && l.mask)) reads.add('canvas')
    if ((op.op === 'remove_layers' || op.op === 'merge_layers') &&
        state.layers.some((l) => l.kind === 'adjustment' && l.mask && op.ids.includes(l.id))) reads.add('canvas')
    if ((op.op === 'set_mask_pixels' || op.op === 'set_layer_mask') &&
        state.layers.some((l) => l.id === op.id && l.kind === 'adjustment')) reads.add('canvas')
  }
  return [...reads]
}

function existingUnits(state: ImageState, ops: readonly ImageOperation[], includeReads: boolean): string[] {
  const existing = new Set<string>(['canvas', 'layers'])
  for (const l of state.layers) {
    existing.add(`layer:${l.id}`)
    if (l.kind === 'pixel') existing.add(`layer:${l.id}:pixels`)
    if (l.mask) existing.add(`layer:${l.id}:mask`)
  }
  const touched = new Set<string>()
  const addIfExisting = (u: string) => {
    if (existing.has(u)) touched.add(u)
  }
  for (const op of ops) {
    switch (op.op) {
      case 'add_layers':
      case 'duplicate_layers':
        addIfExisting('layers')
        if (includeReads) for (const unit of adjustmentReads(state, [op])) addIfExisting(unit)
        break
      case 'reparent_layers':
        addIfExisting('layers')
        break
      case 'remove_layers':
      case 'merge_layers':
        addIfExisting('layers')
        if (includeReads && op.op === 'merge_layers') {
          for (const unit of mergeGroupReads(state, op)) addIfExisting(unit)
        }
        for (const id of op.ids) {
          addIfExisting(`layer:${id}`)
          addIfExisting(`layer:${id}:pixels`)
          addIfExisting(`layer:${id}:mask`)
        }
        break
      case 'update_layers':
        for (const patch of op.layers) {
          addIfExisting(`layer:${patch.id}`)
          if (patch.clipped !== undefined &&
              patch.clipped !== !!state.layers.find((layer) => layer.id === patch.id)?.clipped) {
            addIfExisting('layers')
          }
        }
        break
      case 'repaint_layer':
        if (includeReads) {
          addIfExisting('canvas')
          addIfExisting('layers')
          addIfExisting('layer:' + op.id)
        }
        if (!op.new_layer_id || includeReads) addIfExisting('layer:' + op.id + (op.face === 'mask' ? ':mask' : ':pixels'))
        if (op.new_layer_id) addIfExisting('layers')
        break
      case 'set_layer_pixels':
      case 'set_mask_pixels':
        if (includeReads) {
          addIfExisting('canvas')
          addIfExisting(`layer:${op.id}`)
        }
        addIfExisting(replacementUnit(op)!)
        break
      case 'set_layer_mask': {
        const old = state.layers.find((layer) => layer.id === op.id)?.mask
        if (!!old !== !!op.mask) addIfExisting('layers')
        if (includeReads && !old && op.mask) addIfExisting('canvas')
        if (includeReads || !old || !op.mask || old.enabled !== op.mask.enabled ||
            old.density !== op.mask.density || old.feather !== op.mask.feather ||
            old.default_fill !== op.mask.default_fill) {
          addIfExisting(`layer:${op.id}`)
        }
        if (includeReads || !op.mask || old?.manifest_root_id !== op.mask.manifest_root_id) {
          addIfExisting(`layer:${op.id}:mask`)
        }
        break
      }
      case 'resize_canvas': {
        addIfExisting('canvas')
        const shiftX = op.shift_x ?? 0
        const shiftY = op.shift_y ?? 0
        if (shiftX !== 0 || shiftY !== 0) {
          for (const l of state.layers) {
            if (l.kind === 'pixel' || l.mask) {
              addIfExisting(`layer:${l.id}`)
            }
          }
        }
        break
      }
    }
  }
  return [...touched].sort()
}

export function expectedMapForUnits(
  unitRevs: Readonly<Record<string, string>>,
  units: readonly string[],
): Record<string, string> {
  const expected: Record<string, string> = {}
  for (const u of units) {
    const rev = unitRevs[u]
    if (rev !== undefined) expected[u] = rev
  }
  return expected
}

export function isPixelOperation(ops: readonly ImageOperation[]): boolean {
  // An imported layer carries a real pixel root. Replaying it as a simple
  // attribute change after a 409 could resize a canvas another tab just filled.
  return ops.some((o) => o.op === 'repaint_layer' || o.op === 'set_layer_pixels' || o.op === 'set_layer_mask' || o.op === 'set_mask_pixels' ||
    (o.op === 'add_layers' && o.layers.some((layer) => Boolean(layer.manifest_root_id || layer.mask))))
}

export function collectManifestRootIDs(state: ImageState): Set<string> {
  const ids = new Set<string>()
  for (const l of state.layers) {
    if (l.manifest_root_id) ids.add(l.manifest_root_id)
    if (l.transform_source) ids.add(l.transform_source.manifest_root_id)
    if (l.mask?.manifest_root_id) ids.add(l.mask.manifest_root_id)
  }
  return ids
}

/**
 * Applies incremental unit view data returned by GET /revisions/{rev}?units=...
 * alongside net removed_units (B5 multi-tab incremental sync).
 */
export function applyUnitViewPatch(
  base: ImageState,
  removedUnits: readonly string[],
  imageUnits: Readonly<Record<string, unknown>>,
): ImageState {
  if (removedUnits.includes('cg:materials')) throw new Error('工程素材需要完整刷新')
  let composition = base.composition
  if ('cg:materials' in imageUnits) {
    const materials = imageUnits['cg:materials']
    if (!composition || !materials || typeof materials !== 'object' || Array.isArray(materials)) {
      throw new Error('工程素材需要完整刷新')
    }
    composition = { version: 1, materials: materials as NonNullable<ImageState['composition']>['materials'] }
    if (removedUnits.length === 0 && Object.keys(imageUnits).length === 1) return { ...base, composition }
  }
  const next = cloneImageState(base)
  if (composition) next.composition = composition
  const byID = new Map<string, ImageLayer>(next.layers.map((l) => [l.id, l]))

  // 1. Apply removed_units first (layers and masks).
  for (const u of removedUnits) {
    const parts = u.split(':')
    if (parts[0] !== 'layer' || parts.length < 2) continue
    const id = parts[1]!
    if (parts.length === 2) {
      byID.delete(id)
    } else if (parts[2] === 'mask') {
      const target = byID.get(id)
      if (target) target.mask = undefined
    } else if (parts[2] === 'pixels') {
      const target = byID.get(id)
      if (target) {
        target.manifest_root_id = undefined
        delete target.paint_source
        delete target.transform_source
        target.pixel_bounds = { x: 0, y: 0, width: 0, height: 0 }
      }
    }
  }

  // 2. Canvas update.
  if (imageUnits.canvas && typeof imageUnits.canvas === 'object') {
    next.canvas = { ...(imageUnits.canvas as ImageCanvas) }
  }

  // 3. Collection ordering & existence (`layers` unit).
  if (Array.isArray(imageUnits.layers)) {
    const entries = imageUnits.layers as {
      id: string
      kind: ImageLayer['kind']
      order: number
      parent_id: string | null
    }[]
    const keep = new Set(entries.map((e) => e.id))
    for (const id of [...byID.keys()]) {
      if (!keep.has(id)) byID.delete(id)
    }
    for (const e of entries) {
      const existing = byID.get(e.id)
      if (existing) {
        existing.kind = e.kind
        existing.order = e.order
        existing.parent_id = e.parent_id
      } else {
        byID.set(e.id, {
          id: e.id,
          kind: e.kind,
          name: e.kind === 'group' ? '图层组' : '图层',
          parent_id: e.parent_id,
          order: e.order,
          visible: true,
          color_tag: 'none',
          blend_mode: e.kind === 'group' ? 'pass_through' : 'normal',
          opacity: 1,
          fill_opacity: 1,
          locked_position: false,
          locked_all: false,
          offset_x: 0,
          offset_y: 0,
          pixel_bounds: { x: 0, y: 0, width: 0, height: 0 },
        })
      }
    }
  }

  // Properties create the mask container. A face may precede its properties
  // in a batched revision response, so apply the roots in a second pass.
  const maskRoots = new Map<ImageLayer, Pick<ImageMask, 'manifest_root_id' | 'paint_source'>>()
  for (const [unit, raw] of Object.entries(imageUnits)) {
    if (!unit.startsWith('layer:') || !raw || typeof raw !== 'object') continue
    const parts = unit.split(':')
    const id = parts[1]!
    const target = byID.get(id)
    if (!target) continue
    if (parts.length === 2) {
      const props = raw as Partial<ImageLayer>
      if (target.kind === 'adjustment') {
        if (!isAdjustment(props.adjustment)) throw new Error('缺少调整图层参数')
        target.adjustment = cloneAdjustment(props.adjustment)
      }
      if (props.name !== undefined) target.name = props.name
      if (props.visible !== undefined) target.visible = props.visible
      if (props.color_tag !== undefined) target.color_tag = props.color_tag
      if (props.blend_mode !== undefined) target.blend_mode = props.blend_mode
      if (props.opacity !== undefined) target.opacity = props.opacity
      if (props.fill_opacity !== undefined) target.fill_opacity = props.fill_opacity
      if (props.locked_position !== undefined) target.locked_position = props.locked_position
      if (props.locked_all !== undefined) target.locked_all = props.locked_all
      // These optional flags are omitted when false in a complete attribute unit.
      target.locked_pixels = props.locked_pixels ?? false
      target.locked_transparency = props.locked_transparency ?? false
      target.clipped = props.clipped ?? false
      if (props.offset_x !== undefined) target.offset_x = props.offset_x
      if (props.offset_y !== undefined) target.offset_y = props.offset_y
      if ('mask' in props) {
        if (props.mask) {
          target.mask = {
            ...props.mask,
            ...(target.mask?.paint_source && { paint_source: target.mask.paint_source }),
            manifest_root_id: target.mask?.manifest_root_id ?? props.mask.manifest_root_id,
          }
        } else {
          target.mask = undefined
        }
      }
    } else if (parts[2] === 'pixels') {
      const px = raw as Pick<ImageLayer, 'pixel_bounds' | 'manifest_root_id' | 'transform_source' | 'paint_source'>
      if (px.pixel_bounds) target.pixel_bounds = { ...px.pixel_bounds }
      target.manifest_root_id = px.manifest_root_id || undefined
      if (px.paint_source) target.paint_source = px.paint_source
      else delete target.paint_source
      if (px.transform_source) target.transform_source = cloneSource(px.transform_source)
      else delete target.transform_source
    } else if (parts[2] === 'mask') {
      maskRoots.set(target, raw)
    }
  }

  for (const [target, mask] of maskRoots) {
    if (!target.mask) continue
    target.mask.manifest_root_id = mask.manifest_root_id || undefined
    if (mask.paint_source) target.mask.paint_source = mask.paint_source
    else delete target.mask.paint_source
  }
  next.layers = [...byID.values()]
  if (next.layers.some((layer) => (layer.kind === 'adjustment') !== !!layer.adjustment))
    throw new Error('调整图层更新不完整')
  return next
}

export function nextOrderInParent(layers: readonly ImageLayer[], parentID: string | null): number {
  let maxOrder = -1
  for (const l of layers) {
    if ((l.parent_id ?? null) === parentID && l.order > maxOrder) {
      maxOrder = l.order
    }
  }
  return maxOrder + 1
}

export function layerIDOfUnit(unit: string): string | null {
  if (!unit.startsWith('layer:')) return null
  const parts = unit.split(':')
  return parts[1] || null
}

/**
 * Determines whether the original canvas image node is still a trusted writeback
 * target when opening or re-opening a layered image document (design §3 R4).
 */
export function evaluateWritebackTrust(args: {
  origin: ImageOrigin | undefined
  documentID: string
  sourceNode: CanvasNode | undefined
  confirmedWritebackContentID?: string | null
}): { trusted: true; contentRevisionID: string; dataRevision: string } | { trusted: false; reason: string } {
  const { origin, documentID, sourceNode, confirmedWritebackContentID } = args
  if (!origin) {
    return { trusted: false, reason: '此文档为新建空白文档，无来源图片节点' }
  }
  if (!sourceNode) {
    return { trusted: false, reason: '来源图片节点已删除或不在当前画布' }
  }
  if (sourceNode.metadata.type_key !== 'core.image') {
    return { trusted: false, reason: '来源节点不再是图片节点' }
  }
  const currentContentID = sourceNode.content?.id ?? sourceNode.data.content_revision_id
  if (!currentContentID) {
    return { trusted: false, reason: '来源图片节点当前无可用图片内容' }
  }
  const basedOn = sourceNode.data.config.based_on as
    | { source_type?: string; document_id?: string; content_revision_id?: string }
    | undefined
  const matchesInitial = currentContentID === origin.initial_content_revision_id
  const matchesConfirmed = Boolean(confirmedWritebackContentID && currentContentID === confirmedWritebackContentID)
  const matchesDocumentExport =
    sourceNode.based_on_source_type === 'layered_image' &&
    basedOn?.source_type === 'layered_image' &&
    basedOn.document_id === documentID &&
    basedOn.content_revision_id === currentContentID

  if (matchesInitial || matchesConfirmed || matchesDocumentExport) {
    return {
      trusted: true,
      contentRevisionID: currentContentID,
      dataRevision: sourceNode.data_revision,
    }
  }
  return { trusted: false, reason: '来源图片节点已被外部替换，请导出为新节点' }
}

/** Builds solid RGBA8 tiles covering [0..width, 0..height] on the 512 grid (dedup-friendly!). */
export function buildSolidFillTileGrid(
  width: number,
  height: number,
  rgba: readonly [number, number, number, number],
  tileEdge = 512,
): { tx: number; ty: number; width: number; height: number; pixels: Uint8Array }[] {
  const tilesX = Math.ceil(width / tileEdge)
  const tilesY = Math.ceil(height / tileEdge)
  const cache = new Map<string, Uint8Array>()
  const makeSolid = (w: number, h: number): Uint8Array => {
    const k = `${w}x${h}`
    const existing = cache.get(k)
    if (existing) return existing
    const buf = new Uint8Array(w * h * 4)
    for (let i = 0; i < buf.length; i += 4) {
      buf[i] = rgba[0]
      buf[i + 1] = rgba[1]
      buf[i + 2] = rgba[2]
      buf[i + 3] = rgba[3]
    }
    cache.set(k, buf)
    return buf
  }
  const out: { tx: number; ty: number; width: number; height: number; pixels: Uint8Array }[] = []
  for (let ty = 0; ty < tilesY; ty++) {
    for (let tx = 0; tx < tilesX; tx++) {
      const w = Math.min(tileEdge, width - tx * tileEdge)
      const h = Math.min(tileEdge, height - ty * tileEdge)
      out.push({ tx, ty, width: w, height: h, pixels: makeSolid(w, h) })
    }
  }
  return out
}
