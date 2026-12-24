import { paintingEnvironment } from '../state/brush.ts'
import { overBudget } from '../../creative-scene/sandbox/paintFailure.ts'
import { PaintBudget } from '../../creative-scene/sandbox/paintBudget.ts'
import { compilePainting } from '../../creative-scene/sandbox/paintHost.ts'
import { PaintFailure, validatePaintInput, type PaintVersion } from '../../creative-scene/sandbox/paintProtocol.ts'
import type { ImageLayer } from '../api.ts'
import { MAX_IMAGE_LAYERS } from '../state/apply.ts'
import { requireLayer } from '../state/editPlan.ts'
import { paintBlockReason } from '../state/fill.ts'
import type { SelectSize } from '../state/selection.ts'
import { paintFaces } from './paintProgress.ts'
import type { Render } from './execute.ts'
import { check, object, str, type Input } from './input.ts'
import { blankLayer, loadCoverage, outputs, paintRaster, type PaintSurface } from './paintRaster.ts'

export function drawingInput(input: Input, { width, height }: SelectSize) {
  const { version, code, seed, rng_version, params_schema, params, brushes } = input
  const environment = paintingEnvironment(input.brush_features)
  const supported = version === 3
    ? environment !== 'legacy'
    : (version === 1 || version === 2) && (version === 2) === (input.layout !== undefined) && environment === 'legacy'
  if (!supported || rng_version !== 1) throw new Error('此版本的绘画来源暂不支持重画')
  const protocol: PaintVersion = version === 3 ? 2 : 1
  const isolated = { width, height, code, seed, rng_version, params_schema, params, brushes,
    ...(environment === 'contour' && { brush_features: ['fine-v1', 'studio-v1', 'contour-v1'] }),
    ...(environment === 'studio' && { brush_features: ['fine-v1', 'studio-v1'] }),
    ...(input.layout !== undefined && { layout: input.layout }) }
  validatePaintInput(isolated, protocol)
  return { isolated, protocol }
}

async function renderOutput(r: PaintSurface, output: ReturnType<typeof outputs>[number], target?: ImageLayer) {
  // The temporary surface has no parent or display mask. The original
  // hierarchy was checked before compilation and is never sent back.
  const layer = target ? { ...target, parent_id: null, mask: undefined } : {
    ...blankLayer(output.key), name: output.name, opacity: output.opacity, blend_mode: output.blend,
  }
  const image = await paintRaster(r, layer, false, output.ops, output.prefix)
  if (image?.op !== 'set_layer_pixels' || !image.manifest_root_id) {
    throw new PaintFailure('empty')
  }
  layer.manifest_root_id = image.manifest_root_id
  layer.pixel_bounds = image.pixel_bounds
  if (output.mask) {
    layer.mask = { enabled: true, density: 1, feather: 0, default_fill: output.mask.default ? 'white' : 'black' }
    const mask = await paintRaster(r, layer, true, output.mask.ops, output.prefix)
    if (mask?.op === 'set_mask_pixels' && mask.manifest_root_id) layer.mask.manifest_root_id = mask.manifest_root_id
  }
  return layer
}

export async function paintImage(r: Render) {
  const { input } = r.job
  const { canvas } = r.state
  const target = input.layer_id === undefined ? undefined : requireLayer(r.state.layers, str(input.layer_id))
  if (target) {
    const reason = paintBlockReason(r.state.layers, target, false, null)
    if (reason) throw new Error(reason)
    if (target.transform_source || target.locked_position ||
      (target.locked_transparency && paintingEnvironment(input.brush_features) !== 'contour')) {
      throw new Error('请先解除锁定或固定变换后再绘制')
    }
  }
  const { isolated, protocol } = drawingInput(input, canvas)
  const result = await compilePainting(isolated, r.signal, protocol)
  if (target && !Array.isArray(result)) throw new PaintFailure('target')
  const list = outputs(result)
  if (!target && list.length + r.state.layers.length > MAX_IMAGE_LAYERS) throw overBudget('document_layers', undefined, list.length + r.state.layers.length, MAX_IMAGE_LAYERS)
  const selected = input.selection !== undefined ? object(input.selection) : undefined
  if (selected && selected.usage !== 'reference') {
    check(selected.usage === 'limited' && selected.face === 'image' && (!target || selected.layer_id === target.id))
  }
  const view = { ...r, canvas }
  const selection = selected && selected.usage === 'limited'
    ? await loadCoverage(view, r.session.manifests.get(str(selected.manifest_root_id))) : null
  const startFace = paintFaces(list.reduce((n, l) => n + 1 + Number(!!l.mask), 0), r.onProgress)
  const surface = { ...view, startFace, selection, contour: !!isolated.brush_features?.[2], budget: protocol === 2 ? new PaintBudget(canvas) : undefined, brushes: isolated.brushes }
  const layers: ImageLayer[] = []
  for (const output of list) {
    await r.ready()
    layers.push(await renderOutput(surface, output, target))
  }
  // No uploads until every face succeeded. IDs and immutable provenance are
  // assigned by the server from the journal, never copied from the Worker.
  await r.ready()
  r.onProgress?.({ phase: 'publishing' })
  const [published] = await r.session.publish([{ op: 'add_layers', layers }])
  check(published.op === 'add_layers')
  return { layers: published.layers.map((layer, index) => ({
    key: list[index].key, name: layer.name, opacity: layer.opacity, blend: layer.blend_mode,
    manifest_root_id: layer.manifest_root_id, pixel_bounds: layer.pixel_bounds,
    ...(layer.mask && { mask: { default: layer.mask.default_fill === 'white' ? 255 : 0,
      manifest_root_id: layer.mask.manifest_root_id ?? '' } }),
  })) }
}
