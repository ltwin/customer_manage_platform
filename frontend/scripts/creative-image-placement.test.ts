import assert from 'node:assert/strict'
import test from 'node:test'
import type { ImageDocument, ImageState } from '../src/creative-image/api.ts'
import { applyImageOps, isPixelOperation, touchedUnitsForOps } from '../src/creative-image/state/apply.ts'
import {
  awaitingFirstImage, checkImageSize, droppedImage, fitZoom, placementOps, placementRect, placementTransform,
} from '../src/creative-image/state/placement.ts'
import { imageTileGroups, type DecodedTileBatch } from '../src/creative-image/state/imageDecode.ts'
import { resolveImportTiles } from '../src/creative-image/state/importTiles.ts'
import { sha256Hex } from '../src/creative-image/workers/lti1.ts'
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

test('import groups cover every pixel in row order and bound raw bytes and authorization count', () => {
  for (const [width, height] of [[10109, 4542], [10240, 10240], [513, 511], [1, 20000], [20000, 1]]) {
    const groups = [...imageTileGroups({ width, height })]
    let n = 0, bytes = 0
    for (const group of groups) {
      assert.ok(group.length > 0 && group.length <= 64)
      const size = group.reduce((sum, t) => sum + t.width * t.height * 4, 0)
      assert.ok(size <= 32 * 1024 * 1024)
      bytes += size
      for (const r of group) assert.equal(r.ty * Math.ceil(width / 512) + r.tx, n++)
    }
    assert.equal(n, Math.ceil(width / 512) * Math.ceil(height / 512))
    assert.equal(bytes, width * height * 4)
  }
})

async function* sampleBatches(groups: number[][]): AsyncGenerator<DecodedTileBatch> {
  const total = groups.flat().length
  let scanned = 0
  for (const group of groups) {
    const tiles = group.map((v) => ({
      tx: scanned++, ty: 0, width: 1, height: 1, pixels: new Uint8Array([v, 0, 0, 255]),
    }))
    yield { tiles, scanned, total }
  }
}

test('import looks up raw hashes first, skips cache hits and deduplicates across an active upload', async () => {
  const hit = await sha256Hex(Uint8Array.of(99, 2, 0, 0, 255, 99).subarray(1, 5))
  const events: string[] = []
  const release = Promise.withResolvers<void>()
  const result = await resolveImportTiles(sampleBatches([[1, 2, 1], [1, 3], [4]]), {
    pool: {
      workerCount: 2,
      compressTile: async (pixels) => {
        events.push('compress' + pixels[0])
        if (pixels[0] === 3) release.resolve()
        return pixels
      },
    },
    lookup: async (items) => {
      events.push('lookup' + items.length)
      return items.map((t) => t.tile_hash === hit ? { status: 'ready', tile_id: 'cached' } : { status: 'missing' })
    },
    upload: async (tiles) => {
      const value = tiles[0]!.wire[0]
      events.push('start' + value)
      if (value === 1) await release.promise
      events.push('finish' + value)
      return tiles.map((t) => String(t.wire[0]))
    },
    status: () => {},
  })
  assert.deepEqual(events, [
    'lookup2', 'compress1', 'start1', 'lookup1', 'compress3', 'finish1', 'start3', 'finish3',
    'lookup1', 'compress4', 'start4', 'finish4',
  ])
  assert.deepEqual(result.slots.map((s) => s.tile_id), ['1', 'cached', '1', '1', '3', '4'])
  assert.equal([...result.pixels].length, 4)
})

test('a failed upload blocks the next authorization and closes the source even with work in flight', async () => {
  const ready = Promise.withResolvers<void>()
  let uploads = 0, closed = false, compressed = 0
  async function* source() {
    try { yield* sampleBatches([[1], [2], [3]]) } finally { closed = true }
  }
  await assert.rejects(resolveImportTiles(source(), {
    pool: { workerCount: 1, compressTile: async (pixels) => {
      if (++compressed === 2) ready.resolve()
      return pixels
    } },
    lookup: async () => [{ status: 'missing' }],
    upload: async () => {
      uploads++
      await ready.promise
      throw new Error('PUT failed')
    },
    status: () => {},
  }), /PUT failed/)
  assert.equal(uploads, 1)
  assert.equal(compressed, 2)
  assert.equal(closed, true)
})

test('fully transparent and already saved images require no compression or upload', async () => {
  const { slots } = await resolveImportTiles(sampleBatches([[], [1, 1]]), {
    pool: { workerCount: 1, compressTile: async () => assert.fail('cache hit compressed') },
    lookup: async (items) => {
      assert.equal(items.length, 1)
      return [{ status: 'ready', tile_id: 'cached' }]
    },
    upload: async () => assert.fail('cache hit sent'),
    status: () => {},
  })
  assert.deepEqual(slots.map((t) => t.tile_id), ['cached', 'cached'])
})

test('preparation failure drains an active upload and incomplete service results cannot produce a manifest', async () => {
  let finished = false
  const io = {
    pool: { workerCount: 1, compressTile: async (pixels: Uint8Array) => pixels },
    status: () => {},
    lookup: async () => [{ status: 'missing' as const }],
    upload: async () => [] as string[],
  }
  await assert.rejects(resolveImportTiles(sampleBatches([[1]]), io), /保存响应不完整/)
  await assert.rejects(resolveImportTiles(sampleBatches([[1]]), { ...io, lookup: async () => [] }), /查重响应不完整/)
  const release = Promise.withResolvers<void>()
  await assert.rejects(resolveImportTiles(sampleBatches([[1], [2]]), {
    ...io,
    pool: { workerCount: 1, compressTile: async (pixels) => {
      if (pixels[0] === 2) {
        release.resolve()
        throw new Error('compression failed')
      }
      return pixels
    } },
    upload: async () => {
      await release.promise
      await new Promise<void>((resolve) => setImmediate(resolve))
      finished = true
      return ['one']
    },
  }), /compression failed/)
  assert.ok(finished)
})
