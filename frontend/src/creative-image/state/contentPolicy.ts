import type { ImageLayer } from '../api.ts'
import type { ImageOperation } from './apply.ts'

// A render's manifest is a display cache. Content edits must never reach it,
// even through a keyboard command, deferred stroke or batch without a UI.
export function assertContentWrite(
  layers: readonly ImageLayer[],
  ops: readonly ImageOperation[],
  intent?: 'transform' | 'render',
) {
  for (const op of ops) {
    if (op.op !== 'merge_layers' && op.op !== 'set_layer_pixels' && op.op !== 'repaint_layer') continue
    if (op.op === 'repaint_layer' && (op.face === 'mask' || op.new_layer_id)) continue
    const targets = op.op === 'merge_layers' ? op.ids : [op.id]
    for (const id of targets) {
      const layer = layers.find(l => l.id === id)
      if (layer?.demo_node?.type !== 'renderPass') {
        if (intent === 'render') throw Error('渲染关联已解除，已保留 2D 图层')
        continue
      }
      if (op.op === 'set_layer_pixels') {
        if (intent === 'render' && !layer.demo_node.archived) continue
        const original = layer.transform_source?.manifest_root_id ?? layer.manifest_root_id
        if (intent === 'transform' && op.manifest_root_id === original &&
          (!op.transform_source || op.transform_source.manifest_root_id === original)) continue
      }
      throw Error('「' + layer.name + '」由 3D 场景生成。请在上方绘制，或先栅格化图层。')
    }
  }
}
