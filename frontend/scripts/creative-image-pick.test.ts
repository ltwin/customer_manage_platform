import assert from 'node:assert/strict'
import test from 'node:test'
import type { ImageLayer } from '../src/creative-image/api.ts'
import { layerPath, movableLayer, moveDelta, selectionOutlines } from '../src/creative-image/state/layerPick.ts'

const canvas = { width: 400, height: 300 }
const layer: ImageLayer = {
  id: 'photo', name: '图片', kind: 'pixel', visible: true, parent_id: null, order: 0,
  opacity: 1, fill_opacity: 1, color_tag: 'none', blend_mode: 'normal',
  offset_x: 10, offset_y: 20, pixel_bounds: { x: -5, y: -4, width: 100, height: 80 },
  manifest_root_id: 'root', locked_all: false, locked_position: false,
}

test('move uses a screen-space threshold and converts the full drag to document pixels', () => {
  assert.deepEqual(moveDelta(2, 1, 0.05), { x: 0, y: 0 })
  assert.deepEqual(moveDelta(4, -2, 0.05), { x: 80, y: -40 })
  assert.deepEqual(moveDelta(-10, 8, 2), { x: -5, y: 4 })
})

test('selection follows the drag and clips to the visible canvas after a non-destructive crop', () => {
  const [outline] = selectionOutlines([layer], [layer.id], canvas, { layerID: layer.id, dx: -20, dy: 40 })
  assert.deepEqual(outline.points, [{ x: 0, y: 56 }, { x: 85, y: 56 }, { x: 85, y: 136 }, { x: 0, y: 136 }])
  assert.deepEqual(selectionOutlines([layer], [layer.id], canvas, { layerID: layer.id, dx: 500, dy: 0 }), [])
  assert.deepEqual(selectionOutlines([{ ...layer, manifest_root_id: undefined }], [layer.id], canvas, null), [])
})

test('a rotated selection follows the transformed original, not its enclosing rectangle', () => {
  const rotated = { ...layer, offset_x: 50, offset_y: 50, pixel_bounds: { x: 0, y: 0, width: 142, height: 142 },
    transform_source: { manifest_root_id: 'source', pixel_bounds: { x: 0, y: 0, width: 200, height: 200 },
      rotation_rad: Math.PI / 4, scale_x: 0.5, scale_y: 0.5 } }
  const [outline] = selectionOutlines([rotated], [layer.id], canvas, null)
  assert.deepEqual(outline.points.map(({ x, y }) => [Math.round(x), Math.round(y)]),
    [[121, 50], [192, 121], [121, 192], [50, 121]])
})

test('groups propagate visibility and position locks, while locked pixels stay selectable', () => {
  const group: ImageLayer = { ...layer, id: 'group', kind: 'group', manifest_root_id: undefined, locked_position: true }
  const child = { ...layer, parent_id: group.id }
  const layers = [child, group]
  assert.deepEqual(layerPath(child, new Map(layers.map((l) => [l.id, l]))), [child, group])
  assert.equal(movableLayer(child, layers), false)
  assert.equal(movableLayer(layer, [layer]), true)
  assert.equal(movableLayer({ ...layer, locked_all: true }, [layer]), false)
  assert.equal(selectionOutlines(layers, [group.id], canvas, null)[0].id, child.id)
  assert.equal(selectionOutlines(layers, [child.id], canvas, null)[0].id, child.id)
  assert.deepEqual(selectionOutlines([child, { ...group, visible: false }], [child.id], canvas, null), [])
  assert.deepEqual(selectionOutlines([child, { ...group, opacity: 0 }], [child.id], canvas, null), [])
})
