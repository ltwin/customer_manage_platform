import type { ImageLayer, ImageManifest, ImageState } from '../api.ts'
import type { ImageOperation } from '../state/apply.ts'
import type { ImageSession } from '../state/session.ts'
import type { planLayerMerge } from '../state/layerStack.ts'
import { checkImageSize, layerTransform, planTransform, sampledSource, samplingPlan } from '../state/placement.ts'
import { TILE_EDGE_DEFAULT } from '../workers/protocol.ts'
import type { CompositorLayer, CompositorScene, ImageCompositor } from './compositor.ts'
import { intersectRect, relativeTransform, unionRect, type AffineTransform, type IntRect } from './geometry.ts'

// Same geometry, sampling and layer commands for manual drafts and isolated job candidates.
type Stage = Pick<ImageSession, 'pixelsForRead' | 'stageMask' | 'stagePixels'>

export function transformWorld(layer: ImageLayer): IntRect {
  const b = layer.transform_source?.pixel_bounds ?? layer.pixel_bounds
  return { ...b, x: layer.offset_x + b.x, y: layer.offset_y + b.y }
}

export function maskDelta(layer: ImageLayer, draft: AffineTransform): AffineTransform {
  const start = layerTransform(layer)
  const src = transformWorld(layer)
  const prev = planTransform(src, start).transform
  const next = planTransform(src, draft).transform
  return relativeTransform(prev, next)
}

export function toCompositorScene(
  state: ImageState,
  manifests: ReadonlyMap<string, ImageManifest>,
  revisionEpoch: number,
  movePreview: { layerID: string; dx: number; dy: number } | null,
): CompositorScene {
  // Snapshot the directory, preserving immutable manifest identities so the
  // compositor can reuse each tile-coordinate index throughout a gesture.
  const layers: CompositorLayer[] = state.layers.map((l) => {
    const dx = movePreview && movePreview.layerID === l.id ? movePreview.dx : 0
    const dy = movePreview && movePreview.layerID === l.id ? movePreview.dy : 0
    const recipe = l.transform_source?.sampling && samplingPlan(l.transform_source)
    const ox = l.offset_x + dx, oy = l.offset_y + dy
    // The source in a viewport scene is positioned at the layer offset.
    // Shift its pivot and its destination independently for placed or moved layers.
    const deferred = recipe && {
      root: JSON.stringify(recipe),
      transform: { ...recipe.transform,
        pivotX: recipe.transform.pivotX + ox - recipe.offset_x,
        pivotY: recipe.transform.pivotY + oy - recipe.offset_y,
        tx: recipe.transform.tx + l.pixel_bounds.x - recipe.output.x + recipe.offset_x,
        ty: recipe.transform.ty + l.pixel_bounds.y - recipe.output.y + recipe.offset_y },
    }
    return {
      recipe, deferred, clipped: l.clipped,
      adjustment: l.adjustment,
      id: l.id,
      kind: l.kind,
      parent_id: l.parent_id,
      order: l.order,
      visible: l.visible,
      blend_mode: l.blend_mode,
      opacity: l.opacity,
      fill_opacity: l.fill_opacity,
      offset_x: l.offset_x + dx,
      offset_y: l.offset_y + dy,
      pixel_bounds: l.pixel_bounds,
      manifest_root_id: l.manifest_root_id,
      mask: l.mask
        ? {
            manifest_root_id: l.mask.manifest_root_id,
            enabled: l.mask.enabled,
            density: l.mask.density,
            feather: l.mask.feather,
            default_fill: l.mask.default_fill,
          }
        : undefined,
    }
  })
  return {
    revisionEpoch,
    canvasWidth: state.canvas.width,
    canvasHeight: state.canvas.height,
    layers,
    manifests: new Map(manifests),
  }
}

export async function readCompositeTiles(
  compositor: ImageCompositor, subScene: CompositorScene, rect: IntRect, guard: () => void | Promise<void>,
) {
  // Stream directly into the final tile buffers. Keep one short strip
  // and one tile row in progress, even for a wide non-destructive crop.
  const { width, height } = rect
  const tiles: ReturnType<typeof sliceRgbaIntoTiles> = []
  const edge = TILE_EDGE_DEFAULT
  for (let top = 0; top < height; top += edge) {
    const h = Math.min(edge, height - top)
    const row = Array.from({ length: Math.ceil(width / edge) }, (_, tx) => {
      const w = Math.min(edge, width - tx * edge)
      return { tx, ty: top / edge, width: w, height: h, pixels: new Uint8Array(w * h * 4) }
    })
    for (let y = 0; y < h; y += 64) {
      await guard()
      const rows = Math.min(64, h - y)
      const docY = rect.y + top + y
      const band = await compositor.readbackCompositedBand(
        subScene, docY, rows, subScene.canvasWidth, subScene.canvasHeight, undefined,
        { x: rect.x, y: docY, width, height: rows },
      )
      for (const tile of row) {
        for (let i = 0; i < rows; ++i) {
          const start = (i * width + tile.tx * edge) * 4
          tile.pixels.set(band.subarray(start, start + tile.width * 4), (i + y) * tile.width * 4)
        }
      }
    }
    for (const tile of row) {
      for (let i = 3; i < tile.pixels.length; i += 4) {
        if (tile.pixels[i]) {
          tiles.push(tile)
          break
        }
      }
    }
  }
  return tiles
}

export function sliceRgbaIntoTiles(
  rgba: Uint8Array,
  width: number,
  height: number,
  tileEdge = TILE_EDGE_DEFAULT,
): { tx: number; ty: number; width: number; height: number; pixels: Uint8Array }[] {
  const tilesX = Math.ceil(width / tileEdge)
  const tilesY = Math.ceil(height / tileEdge)
  const out: { tx: number; ty: number; width: number; height: number; pixels: Uint8Array }[] = []
  for (let ty = 0; ty < tilesY; ty++) {
    for (let tx = 0; tx < tilesX; tx++) {
      const w = Math.min(tileEdge, width - tx * tileEdge)
      const h = Math.min(tileEdge, height - ty * tileEdge)
      const pixels = new Uint8Array(w * h * 4)
      let nonEmpty = false
      for (let row = 0; row < h; row++) {
        const srcOff = ((ty * tileEdge + row) * width + tx * tileEdge) * 4
        const slice = rgba.subarray(srcOff, srcOff + w * 4)
        pixels.set(slice, row * w * 4)
        if (!nonEmpty) {
          for (let i = 3; i < slice.length; i += 4) {
            if (slice[i]! !== 0) {
              nonEmpty = true
              break
            }
          }
        }
      }
      if (nonEmpty) {
        out.push({ tx, ty, width: w, height: h, pixels })
      }
    }
  }
  return out
}


export async function draftTransform(ops: ImageOperation[], activeLayer: ImageLayer, transformDraft: AffineTransform,
  session: Stage, compositor: Pick<ImageCompositor, 'adoptImportedTile' | 'commitMaskTransform'>,
  manifests: ReadonlyMap<string, ImageManifest>, options: { onMask?: () => void; checkpoint?: () => Promise<void> } = {}) {
  const source = activeLayer.transform_source
  const original = source?.manifest_root_id ?? activeLayer.manifest_root_id
  if (!original) throw new Error('图层没有可变换的像素')
  const manifest = manifests.get(original)
  if (!manifest) throw new Error('原始像素清单未就绪，请重新打开文档')
  const id = activeLayer.id
  const plan = planTransform(transformWorld(activeLayer), transformDraft)
  checkImageSize(plan.output)
  const start = layerTransform(activeLayer)
  const sameShape = start.scaleX === transformDraft.scaleX && start.scaleY === transformDraft.scaleY &&
    start.rotationRad === plan.transform.rotationRad
  if (sameShape || plan.identity) {
    // Original size and pure translations need no rendering or upload.
    const bounds = sameShape ? activeLayer.pixel_bounds : manifest.bounds
    const offset_x = sameShape
      ? activeLayer.offset_x + Math.floor(transformDraft.pivotX) - Math.floor(start.pivotX) + Math.round(transformDraft.tx)
      : plan.output.x - bounds.x
    const offset_y = sameShape
      ? activeLayer.offset_y + Math.floor(transformDraft.pivotY) - Math.floor(start.pivotY) + Math.round(transformDraft.ty)
      : plan.output.y - bounds.y
    if (activeLayer.offset_x !== offset_x || activeLayer.offset_y !== offset_y) {
      ops.push({ op: 'update_layers', layers: [{ id, offset_x, offset_y }] })
    }
    if (!sameShape && source) {
      ops.push({ op: 'set_layer_pixels', id, manifest_root_id: original, pixel_bounds: bounds })
    }
  } else {
    const { offset_x, offset_y } = activeLayer
    const bounds = { ...plan.output, x: plan.output.x - offset_x, y: plan.output.y - offset_y }
    ops.push({ op: 'set_layer_pixels', id, manifest_root_id: original, pixel_bounds: bounds,
      transform_source: sampledSource(original, manifest.bounds, transformDraft, offset_x, offset_y) })
  }
  if (!sameShape && activeLayer.mask?.manifest_root_id) {
    options.onMask?.()
    const maskManifests = await session.pixelsForRead([activeLayer], (key, tile) =>
      compositor.adoptImportedTile(key, tile),
    )
    const face = maskManifests.get(activeLayer.mask.manifest_root_id)
    if (!face) throw new Error('蒙版分块尚未加载')
    const next = await compositor.commitMaskTransform(
      activeLayer,
      face,
      maskDelta(activeLayer, transformDraft),
      activeLayer.mask.default_fill,
      undefined, options.checkpoint,
    )
    const move = ops.find((op) => op.op === 'update_layers')?.layers[0]
    const bounds = {
      ...next.bounds,
      x: next.bounds.x + activeLayer.offset_x - (move?.offset_x ?? activeLayer.offset_x),
      y: next.bounds.y + activeLayer.offset_y - (move?.offset_y ?? activeLayer.offset_y),
    }
    const root = next.tiles.length ? await session.stageMask(bounds, next.tiles, next.tileEdge) : ''
    ops.push({ op: 'set_mask_pixels', id, manifest_root_id: root })
  }
}

export async function draftCrop(ops: ImageOperation[], activeState: ImageState, rect: IntRect, session: Stage,
  compositor: ImageCompositor, epoch: number, guard: () => Promise<void> | void) {
  const { x: cropX, y: cropY, width: nextW, height: nextH } = rect
  // resize_canvas(shift_x, shift_y) atomically shifts all pixel layers (including
  // locked_position and locked_all) while preserving lock flags; set_layer_pixels
  // only touches layer:<id>:pixels on unlocked pixel layers.
  for (const l of activeState.layers) {
    await guard()
    const crop = { x: cropX, y: cropY, width: nextW, height: nextH }
    if (l.mask?.manifest_root_id) {
      const manifest = (
        await session.pixelsForRead([l], (id, t) => compositor.adoptImportedTile(id, t))
      ).get(l.mask.manifest_root_id)
      if (!manifest) throw new Error('蒙版分块尚未加载')
      const b = manifest.bounds
      const world = { ...b, x: l.offset_x + b.x, y: l.offset_y + b.y }
      const kept = intersectRect(crop, world)
      if (!kept || kept.width !== b.width || kept.height !== b.height) {
        if (l.locked_all) throw new Error('请先解除图层锁定，再删除裁外蒙版')
        let root = ''
        if (kept) {
          const next = await compositor.commitMaskTransform(
            l,
            manifest,
            { pivotX: 0, pivotY: 0, tx: 0, ty: 0, scaleX: 1, scaleY: 1, rotationRad: 0 },
            l.mask.default_fill,
            kept, guard,
          )
          if (next.tiles.length) root = await session.stageMask(next.bounds, next.tiles, next.tileEdge)
        }
        ops.push({ op: 'set_mask_pixels', id: l.id, manifest_root_id: root })
      }
    }
    if (l.kind !== 'pixel' || !l.manifest_root_id) continue
    const worldRect: IntRect = {
      x: l.offset_x + l.pixel_bounds.x,
      y: l.offset_y + l.pixel_bounds.y,
      width: l.pixel_bounds.width,
      height: l.pixel_bounds.height,
    }
    const clipped = intersectRect(worldRect, { x: cropX, y: cropY, width: nextW, height: nextH })
    if((l.locked_all||l.locked_pixels)&&(!clipped||clipped.width!==worldRect.width||clipped.height!==worldRect.height))
      throw new Error('请先解除图像像素锁定，再删除裁外像素')
    if (!clipped) {
      ops.push({
        op: 'set_layer_pixels',
        id: l.id,
        manifest_root_id: '',
        pixel_bounds: { x: 0, y: 0, width: 0, height: 0 },
      })
      continue
    }
    const unchangedBounds =
      clipped.x === worldRect.x &&
      clipped.y === worldRect.y &&
      clipped.width === worldRect.width &&
      clipped.height === worldRect.height
    if (unchangedBounds) continue

    const manifests = await session.pixelsForRead([l], (id, tile) => compositor.adoptImportedTile(id, tile))
    const singleScene = toCompositorScene(
      {
        ...activeState,
        canvas: { ...activeState.canvas, width: clipped.width, height: clipped.height },
        layers: [
          {
            ...l,
            mask: undefined, clipped: false,
            parent_id: null,
            visible: true,
            blend_mode: 'normal',
            opacity: 1,
            fill_opacity: 1,
            offset_x: l.offset_x - clipped.x,
            offset_y: l.offset_y - clipped.y,
          },
        ],
      },
      manifests,
      epoch,
      null,
    )
    const rgba = new Uint8Array(clipped.width * clipped.height * 4)
    for (let y = 0; y < clipped.height; y += 64) {
      await guard()
      const rows = Math.min(64, clipped.height - y)
      const band = await compositor.readbackCompositedBand(
        singleScene,
        y,
        rows,
        clipped.width,
        clipped.height,
      )
      rgba.set(band, y * clipped.width * 4)
    }
    const sourceManifest = manifests.get(l.manifest_root_id)
    const layerEdge: 256 | 512 = sourceManifest?.tile_edge === 256 ? 256 : 512
    const tiles = sliceRgbaIntoTiles(rgba, clipped.width, clipped.height, layerEdge)
    if (tiles.length === 0) {
      ops.push({
        op: 'set_layer_pixels',
        id: l.id,
        manifest_root_id: '',
        pixel_bounds: { x: 0, y: 0, width: 0, height: 0 },
      })
      continue
    }
    // After resize_canvas(shift_x: -cropX, shift_y: -cropY), layer offset becomes
    // (l.offset_x - cropX, l.offset_y - cropY). Setting bounds.x = clipped.x - l.offset_x
    // yields world position (l.offset_x - cropX) + (clipped.x - l.offset_x) = clipped.x - cropX.
    const bounds = {
      x: clipped.x - l.offset_x,
      y: clipped.y - l.offset_y,
      width: clipped.width,
      height: clipped.height,
    }
    const root = await session.stagePixels(bounds, tiles, layerEdge)
    ops.push({
      op: 'set_layer_pixels',
      id: l.id,
      manifest_root_id: root,
      pixel_bounds: bounds,
    })
  }
}

export async function draftMerge(state: ImageState, plan: Extract<ReturnType<typeof planLayerMerge>, { error: null }>,
  newID: string, session: Stage, compositor: ImageCompositor, epoch: number,
  guard: () => Promise<void> | void): Promise<ImageOperation> {
  const { render: picked, ids, top: topmost } = plan
  let mergedRect: IntRect | null = null
  for (const l of picked) {
    if (l.pixel_bounds.width > 0 && l.pixel_bounds.height > 0) {
      mergedRect = unionRect(mergedRect, {
        x: l.offset_x + l.pixel_bounds.x,
        y: l.offset_y + l.pixel_bounds.y,
        width: l.pixel_bounds.width,
        height: l.pixel_bounds.height,
      })
    }
  }
  let manifestID: string | undefined
  let offsetX = 0
  let offsetY = 0
  let bounds = { x: 0, y: 0, width: 0, height: 0 }
  if (mergedRect && mergedRect.width > 0 && mergedRect.height > 0) {
    checkImageSize(mergedRect)
    const manifests = await session.pixelsForRead(picked, (id, tile) => compositor.adoptImportedTile(id, tile))
    const subScene = toCompositorScene(
      {
        ...state,
        // Keep document coordinates, including negative cropped offsets.
        // Dissolve seeds depend on absolute position, even in a short strip.
        layers: picked.map(l => l.parent_id === plan.parent ? { ...l, parent_id: null } : l),
      },
      manifests,
      epoch,
      null,
    )
    // Use one sampling boundary for the entire merge, including bands
    // starting exactly on the crop edge. Eyedropper reads stay on canvas.
    subScene.cropExtent = unionRect(mergedRect, {
      x: 0, y: 0, width: subScene.canvasWidth, height: subScene.canvasHeight,
    })!
    const tiles = await readCompositeTiles(compositor, subScene, mergedRect, guard)
    if (tiles.length > 0) {
      bounds = { x: 0, y: 0, width: mergedRect.width, height: mergedRect.height }
      manifestID = await session.stagePixels(bounds, tiles)
      offsetX = mergedRect.x
      offsetY = mergedRect.y
    }
  }
  const mergedLayer: ImageLayer = {
    id: newID,
    kind: 'pixel',
    name: `${topmost.name}（合并）`.slice(0, 200),
    parent_id: plan.parent,
    order: plan.order,
    visible: true,
    blend_mode: 'normal',
    opacity: 1,
    fill_opacity: 1,
    color_tag: topmost.color_tag,
    locked_position: false,
    locked_all: false,
    offset_x: offsetX,
    offset_y: offsetY,
    pixel_bounds: bounds,
    manifest_root_id: manifestID,
  }
  return { op: 'merge_layers', ids, layer: mergedLayer }
}

export function solidFillTiles(
  width: number,
  height: number,
  rgba: readonly [number, number, number, number],
  tileEdge = TILE_EDGE_DEFAULT,
): { tx: number; ty: number; width: number; height: number; pixels: Uint8Array }[] {
  const tilesX = Math.ceil(width / tileEdge)
  const tilesY = Math.ceil(height / tileEdge)
  const cache = new Map<string, Uint8Array>()
  const makeSolid = (w: number, h: number) => {
    const k = `${w}x${h}`
    const hit = cache.get(k)
    if (hit) return hit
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
