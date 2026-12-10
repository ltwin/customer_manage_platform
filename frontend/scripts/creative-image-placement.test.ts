import assert from 'node:assert/strict'
import test from 'node:test'
import type { ImageDocument, ImageState } from '../src/creative-image/api.ts'
import { applyImageOps, isPixelOperation, touchedUnitsForOps } from '../src/creative-image/state/apply.ts'
import {
  awaitingFirstImage, checkImageSize, droppedImage, fitZoom, placementOps, placementRect, placementTransform,
} from '../src/creative-image/state/placement.ts'
import { buildInverseOps } from '../src/creative-image/state/undo.ts'
import { prepareUploadTiles, runTileTasks } from '../src/creative-image/workers/tileTasks.ts'

const state: ImageState = {
  schema_version: 1, canvas: { width: 1920, height: 1080, color_space: 'srgb8', ppi: 72 }, layers: [],
}
const doc: ImageDocument = {
  id: 'doc', type_key: 'layered_image', revision: '1', title: '照片', unit_revs: { canvas: '1', layers: '1' },
  content_revision_id: 'rev', image: state, trashed_at: null, created_at: '', updated_at: '',
}
const draft = { id: 'photo', title: '山色', first: true }
const full = { x: 0, y: 0, width: 10109, height: 4542 }

test('first placement keeps original pixels and resizes atomically, undo restores the empty canvas', () => {
  assert.equal(awaitingFirstImage(doc, state), true)
  const ops = placementOps(state, draft, full, 'root')
  assert.deepEqual(touchedUnitsForOps(state, ops), ['canvas', 'layers'])
  assert.equal(isPixelOperation(ops), true)
  const after = applyImageOps(state, ops)
  assert.deepEqual(after.layers[0]?.pixel_bounds, full)
  assert.deepEqual([after.canvas.width, after.canvas.height], [full.width, full.height])
  assert.equal(awaitingFirstImage(doc, after), false)
  const inverse = buildInverseOps(state, ops)!
  const undone = applyImageOps(after, inverse.inverseOps)
  assert.deepEqual(undone.canvas, state.canvas)
  assert.equal(undone.layers.length, 0)
  assert.deepEqual(applyImageOps(undone, ops), after)
})

test('renaming a pristine document preserves first placement, clearing a document or refining a source does not', () => {
  assert.ok(awaitingFirstImage({ ...doc, revision: '2' }, state))
  assert.equal(awaitingFirstImage({ ...doc, unit_revs: { canvas: '1', layers: '3' } }, state), false)
  assert.equal(awaitingFirstImage({ ...doc, unit_revs: { canvas: '2', layers: '1' } }, state), false)
  assert.equal(awaitingFirstImage(doc, { ...state, canvas: { ...state.canvas, width: 512 } }), false)
  assert.equal(awaitingFirstImage(doc, { ...state, source_origin: {
    canvas_id: 'canvas', node_id: 'source', initial_content_revision_id: 'original',
  } }), false)
})

test('fit centers landscape and portrait, keeps small images native, and supports narrow viewports', () => {
  const fit = (size: { width: number; height: number }) => placementRect(size, placementTransform(size, state.canvas))
  assert.deepEqual(fit(full), { x: 0, y: 109, width: 1920, height: 863 })
  assert.deepEqual(fit({ width: 2000, height: 4000 }), { x: 690, y: 0, width: 540, height: 1080 })
  assert.deepEqual(fit({ width: 200, height: 100 }), { x: 860, y: 490, width: 200, height: 100 })
  const ops = placementOps(state, { ...draft, first: false }, fit(full), 'root')
  assert.deepEqual(ops.map((op) => op.op), ['add_layers'])
  assert.deepEqual(applyImageOps(state, ops).canvas, state.canvas)
  assert.equal(fitZoom({ width: 20000, height: 2000 }, { width: 520, height: 600 }), 424 / 20000)
  assert.throws(() => checkImageSize({ width: 10500, height: 10500 }))
  assert.throws(() => checkImageSize({ width: 20001, height: 1 }))
})

test('drop accepts one supported file, including empty MIME, rejects non-images and multiple files', () => {
  const file = new File(['test'], 'portrait.JPEG')
  assert.equal(droppedImage([file]), file)
  assert.throws(() => droppedImage([]))
  assert.throws(() => droppedImage([file, file]))
  assert.throws(() => droppedImage([new File(['test'], 'bad.png', { type: 'text/plain' })]))
})

test('bounded encoding shares in-flight work, keeps coordinates ordered and retains source pixels', async () => {
  const shared = new Uint8Array([1, 2, 3, 4])
  let peak = 0, active = 0, calls = 0
  const tiles = [shared, shared, new Uint8Array([5, 6, 7, 8]), new Uint8Array([9, 10, 11, 12])]
    .map((pixels, tx) => ({ tx, ty: 0, pixels, width: 1, height: 1 }))
  const out = await prepareUploadTiles({
    workerCount: 3,
    encodeTile: async (pixels) => {
      peak = Math.max(peak, ++active)
      calls++
      if (pixels === shared) await new Promise<void>((resolve) => setImmediate(resolve))
      active--
      return { wire: pixels.slice(), sha256: String(pixels[0]), declaredSize: 4 }
    },
  }, tiles)
  assert.equal(calls, 3)
  assert.equal(peak, 2)
  assert.deepEqual(out.map((t) => [t.tx, t.sha256]), [[0, '1'], [1, '1'], [2, '5'], [3, '9']])
  assert.equal(out[0]!.wire, out[1]!.wire)
  assert.equal(shared.byteLength, 4)
})

test('a free slot starts the next upload while a slow one runs, failure drains started jobs before rejecting', async () => {
  const events: number[] = []
  await runTileTasks([0, 1, 2], 2, async (id) => {
    if (!id) await new Promise<void>((resolve) => setImmediate(resolve))
    events.push(id)
  })
  assert.deepEqual(events, [1, 2, 0])
  events.length = 0
  await assert.rejects(runTileTasks([0, 1, 2], 2, async (id) => {
    if (!id) throw new Error('stopped')
    await new Promise<void>((resolve) => setImmediate(resolve))
    events.push(id)
  }), /stopped/)
  assert.deepEqual(events, [1])
})
