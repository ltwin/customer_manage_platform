import { uploadGenerated } from '../../creative-canvas/editor/media.ts'
import { runStripedExport, ImageExportError } from '../engine/export.ts'
import type { IntRect } from '../engine/geometry.ts'
import { toCompositorScene } from '../engine/renderEdits.ts'
import { requireLayer } from '../state/editPlan.ts'
import { checkImageSize } from '../state/placement.ts'
import { layerPath } from '../state/layerPick.ts'
import type { ExportFormat } from '../workers/protocol.ts'
import type { Render } from './execute.ts'
import { gridReader, measureInspection, selectionOverlay, type ReadBand } from './inspection.ts'
import { check, num, object, rect, str } from './input.ts'

// Read the raw mask (including its default outside sparse tiles) rather than
// the layer's post-composite alpha. Each band owns only one tile at a time.
function maskReader(r: Render, root: string | undefined, offsetX: number, offsetY: number, fill: number,
  area: IntRect, width: number, height: number) {
  const face = root ? r.session.manifests.get(root) : undefined
  return async (top: number, rows: number) => {
    await r.ready()
    const pixels = new Uint8Array(width * rows * 4).fill(fill)
    for (let i = 3; i < pixels.length; i += 4) pixels[i] = 255
    if (!face) return pixels
    const dx = offsetX + face.bounds.x - area.x
    const dy = offsetY + face.bounds.y - area.y
    const scaleX = area.width / width, scaleY = area.height / height
    for (const slot of face.tiles) {
      const edge = face.tile_edge
      const x = dx + slot.tx * edge, y = dy + slot.ty * edge
      if (x >= area.width || x + edge <= 0 || y >= (top + rows) * scaleY || y + edge <= top * scaleY) continue
      const tile = await r.gpu.readRawTile(slot.tile_id, r.signal)
      check(tile.format === 'r8')
      for (let j = top; j < top + rows; j++) {
        const sy = Math.floor((j + 0.5) * scaleY) - y
        if (sy < 0 || sy >= tile.height) continue
        for (let i = Math.max(0, Math.floor(x / scaleX)); i < Math.min(width, Math.ceil((x + tile.width) / scaleX)); i++) {
          const sx = Math.floor((i + 0.5) * scaleX) - x
          if (sx < 0 || sx >= tile.width) continue
          const start = ((j - top) * width + i) * 4
          pixels.fill(tile.pixels[sy * tile.width + sx], start, start + 3)
        }
      }
    }
    return pixels
  }
}

export async function deliver(r: Render, kind: 'inspect_image' | 'export_image') {
  const { job, state, gpu, signal } = r
  const p = job.input
  const width = num(p.width), height = num(p.height), format = p.format
  check(p.canvas_id === r.canvas && (format === 'png' || format === 'jpeg' || format === 'webp'))
  checkImageSize({ width, height })
  const area = p.rect ? rect(p.rect) : { ...state.canvas, x: 0, y: 0 }
  const layer = p.layer_id ? requireLayer(state.layers, str(p.layer_id)) : undefined
  if (kind === 'inspect_image') check(Math.max(width, height) <= 2048 && format === 'png')
  const index = new Map(state.layers.map(l => [l.id, l]))
  const layers = layer ? state.layers.filter(l => layerPath(l, index).some(a => a.id === layer.id)) : state.layers
  const scene = toCompositorScene({ ...state,
    layers: layers.map(l => ({ ...l,
      ...(l.id === layer?.id && { parent_id: null, visible: true, clipped: false, blend_mode: 'normal' }) })),
  }, r.session.manifests, 1, null)
  const reader = (w: number, h: number): ReadBand => p.view === 'mask' && layer?.mask
    ? maskReader(r, layer.mask.manifest_root_id, layer.offset_x, layer.offset_y,
      layer.mask.default_fill === 'white' ? 255 : 0, area, w, h) :
    async (top, rows) => {
      await r.ready()
      return gpu.readbackCompositedBand(scene, top, rows, w, h, signal, undefined, area)
    }
  const inspecting = kind === 'inspect_image'
  const measurement = inspecting && p.measure === true
    ? await measureInspection(area, reader(area.width, area.height), p.view === 'mask') : undefined
  let raw = reader(width, height)
  if (inspecting && p.view === 'selection') {
    const root = str(object(p.selection).manifest_root_id)
    check(r.session.manifests.get(root)?.pixel_format === 'r8')
    raw = selectionOverlay(raw, maskReader(r, root, 0, 0, 0, area, width, height))
  }
  if (inspecting && p.trial_id && (p.backdrop === 'light' || p.backdrop === 'dark')) {
    const original = raw
    const matte = p.backdrop === 'light' ? 240 : 20
    raw = async (top, rows) => {
      const pixels = await original(top, rows)
      for (let i = 0; i < pixels.length; i += 4) {
        const a = pixels[i + 3]! / 255
        for (let k = i; k < i + 3; k++) pixels[k] = Math.round(pixels[k]! * a + matte * (1 - a))
        pixels[i + 3] = 255
      }
      return pixels
    }
  }
  const readBand = inspecting && p.grid === true ? gridReader(raw, width, height) : raw
  const encode = (format: ExportFormat) => runStripedExport(gpu, {
    scene, outputWidth: width, outputHeight: height, format, readBand, signal,
    quality: num(p.quality ?? 90), matteColor: format === 'jpeg' ? str(p.matte_color) : undefined,
  })
  const encoded = await encode(format).catch(err => {
    if (format !== 'webp' || !(err instanceof ImageExportError) || err.code !== 'encode_failed') throw err
    // The upload carries the actual MIME. The service must require a new
    // confirmation before publishing a different format to the canvas.
    return encode('png')
  })
  await r.ready()
  const file = new File([new Uint8Array(encoded.bytes)], 'image.' + encoded.extension, { type: encoded.mime })
  const target = { canvas_id: r.canvas, document_id: job.document_id, document_node_id: str(p.document_node_id),
    rendered_revision: job.revision, output_width: width, output_height: height, expected_mime: encoded.mime,
    job_id: job.id, job_kind: kind, generation: job.generation }
  const uploaded = await uploadGenerated(file, { kind: 'image', mime: encoded.mime },
    { kind: 'staged', image_export: target }, signal)
  return { upload_id: uploaded.id, ...(measurement && { measurement }) }
}
