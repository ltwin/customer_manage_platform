import assert from 'node:assert/strict'
import test from 'node:test'
import type { Content } from '../src/creative-canvas/editor/api.ts'
import type { ImageDocument, ImageState } from '../src/creative-image/api.ts'
import { applyImageOps, applyUnitViewPatch, collectManifestRootIDs, isPixelOperation, touchedUnitsForOps } from '../src/creative-image/state/apply.ts'
import {
  awaitingFirstImage, checkImageSize, droppedImage, placementPreview, fitZoom, placementOps, placementRect, placementTransform,
  layerTransform, originalSize, planTransform, transformSource,
} from '../src/creative-image/state/placement.ts'
import { inverseAffineMatrix, transformPatches } from '../src/creative-image/engine/geometry.ts'
import { imageTileGroups, importSourceFor } from '../src/creative-image/state/imageDecode.ts'
import { localRaster, type LocalRaster } from '../src/creative-image/state/localPixels.ts'
import { resolveImportTiles, pixelDigest, jpegNeedsConversion, isLargeDirectPng } from '../src/creative-image/state/importTiles.ts'
import { sha256Hex } from '../src/creative-image/workers/lti1.ts'
import { buildInverseOps } from '../src/creative-image/state/undo.ts'
import { downsampleRgbaToMip } from '../src/creative-image/workers/mip.ts'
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

test('material drops preserve the chosen centre and fit without enlarging native pixels', () => {
  const place = (width: number, height: number, point?: { x: number; y: number }) => {
    const size = { width, height }
    return placementRect(size, placementTransform(size, state.canvas, point))
  }
  assert.deepEqual(place(201, 101), { x: 860, y: 490, width: 201, height: 101 })
  assert.deepEqual(place(201, 101, { x: 120.2, y: 632.8 }), { x: 20, y: 582, width: 201, height: 101 })
  assert.deepEqual(place(4000, 2000, { x: 1200, y: 325 }), { x: 240, y: -155, width: 1920, height: 960 })
  assert.deepEqual(place(320, 180, { x: -500, y: 3000 }), { x: -160, y: 990, width: 320, height: 180 })
})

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

test('progressive placement uses the selected revision and oriented original size for every preview role', () => {
  const original = { role: 'original' as const, width: 4542, height: 10109, mime: 'image/jpeg', blob_id: 'src', byte_size: 100, duration_ms: null }
  const display = { ...original, role: 'display' as const, width: 719, height: 1600, blob_id: 'preview' }
  const thumb = { ...display, role: 'thumbnail' as const }
  const content: Content = { id: 'r', content_id: 'c', kind: 'image', truncated: false, sequence: '1', payload: {}, media: [original, thumb, display] }
  const wanted = { revision: 'r', width: 4542, height: 10109 }
  assert.deepEqual(placementPreview('r', content), { ...wanted, role: 'display' })
  assert.deepEqual(placementPreview('r', { ...content, media: [thumb, original] }), { ...wanted, role: 'thumbnail' })
  assert.equal(placementPreview('other', content), undefined)
  assert.equal(placementPreview('r', { ...content, media: [display, { ...original, height: null }] }), undefined)
  assert.equal(placementPreview('r', { ...content, media: [original] }), undefined)
  assert.equal(placementPreview('r'), undefined)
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

async function sampleRaster(values: number[], width = 1): Promise<LocalRaster> {
  return localRaster({ x: 0, y: 0, width: width * values.length, height: 1 }, values.map((v, tx) => {
    const pixels = new Uint8Array(width * 4)
    pixels.set([v, 0, 0, 255])
    return { tx, ty: 0, width, height: 1, pixels }
  }), 512, [])
}

type ImportIO = Parameters<typeof resolveImportTiles>[1]
const io: ImportIO = {
  pool: { workerCount: 2, compressTile: async (pixels) => pixels },
  status: () => {},
  check: () => {},
  lookup: async (items) => ({ items: items.map(() => ({ status: 'missing' })) }),
  upload: async (tiles) => tiles.map((t) => String(t.wire[0])),
  importSource: async () => assert.fail('unexpected source import'),
}

test('lookup precedes cold reads, skips hits and preserves repeated positions', async () => {
  const raster = await sampleRaster([1, 2, 1, 1, 3, 4])
  raster.tiles[1]!.block.pixels = undefined // No backing file: reading this hit would throw.
  const events: string[] = []
  const slots = await resolveImportTiles(raster, {
    ...io,
    pool: { workerCount: 2, compressTile: async (pixels) => {
      events.push('compress' + pixels[0])
      return pixels
    } },
    lookup: async (items) => {
      events.push('lookup' + items.length)
      return { items: items.map((_, i) => i === 1 ? { status: 'ready', tile_id: 'cached' } : { status: 'missing' }) }
    },
  })
  assert.deepEqual(events, ['lookup4', 'compress1', 'compress3', 'compress4'])
  assert.deepEqual(slots.map((s) => s.tile_id), ['1', 'cached', '1', '1', '3', '4'])
})

test('an upload failure prevents the next authorization, preparation errors drain pending uploads', async () => {
  const raster = await sampleRaster(Array.from({ length: 129 }, (_, i) => i))
  const ready = Promise.withResolvers<void>()
  let uploads = 0, compressed = 0
  await assert.rejects(resolveImportTiles(raster, {
    ...io,
    pool: { workerCount: 1, compressTile: async (pixels) => {
      if (++compressed === 65) ready.resolve()
      return pixels
    } },
    upload: async () => {
      uploads++
      await ready.promise
      throw new Error('PUT failed')
    },
  }), /PUT failed/)
  assert.equal(uploads, 1)
  const release = Promise.withResolvers<void>()
  let finished = false
  await assert.rejects(resolveImportTiles(raster, {
    ...io,
    pool: { workerCount: 1, compressTile: async (pixels) => {
      if (pixels[0] === 64) {
        release.resolve()
        throw new Error('compression failed')
      }
      return pixels
    } },
    upload: async (tiles) => {
      await release.promise
      await new Promise<void>((resolve) => setImmediate(resolve))
      finished = true
      return tiles.map(() => 'ok')
    },
  }), /compression failed/)
  assert.ok(finished)
})

test('empty or fully cached images do not upload, incomplete responses cannot produce a manifest', async () => {
  const raster = await sampleRaster([1, 1])
  const noUpload: ImportIO = {
    ...io,
    pool: { workerCount: 1, compressTile: async () => assert.fail('cache hit compressed') },
    lookup: async (items) => {
      assert.equal(items.length, 1)
      return { items: [{ status: 'ready', tile_id: 'cached' }] }
    },
    upload: async () => assert.fail('cache hit sent'),
  }
  assert.deepEqual(await resolveImportTiles(await sampleRaster([]), noUpload), [])
  assert.deepEqual((await resolveImportTiles(raster, noUpload)).map((t) => t.tile_id), ['cached', 'cached'])
  await assert.rejects(resolveImportTiles(raster, { ...io, upload: async () => [] }), /保存响应不完整/)
  await assert.rejects(resolveImportTiles(raster, { ...io, lookup: async () => ({ items: [] }) }), /查重响应不完整/)
})

const jpeg = new Blob([Uint8Array.of(255, 216, 255, 218, 0, 2)], { type: 'image/jpeg' })

test('JPEG header preflight avoids sending rotated originals, CMYK and incomplete metadata', async () => {
  const exif = (le: boolean, orientation: number) => {
    const bytes = new Uint8Array(32)
    bytes.set([69, 120, 105, 102, 0, 0, le ? 73 : 77, le ? 73 : 77])
    const v = new DataView(bytes.buffer)
    v.setUint16(8, 42, le)
    v.setUint32(10, 8, le)
    v.setUint16(14, 1, le)
    v.setUint16(16, 0x0112, le)
    v.setUint16(24, orientation, le)
    return new Blob([Uint8Array.of(255, 216, 255, 225, 0, 34), bytes, Uint8Array.of(255, 218, 0, 2)])
  }
  for (const le of [true, false]) {
    assert.equal(await jpegNeedsConversion(exif(le, 1)), false)
    for (const orientation of [2, 3, 4, 5, 6, 7, 8]) assert.equal(await jpegNeedsConversion(exif(le, orientation)), true)
  }
  assert.equal(await jpegNeedsConversion(new Blob([Uint8Array.of(255, 216, 255, 225, 255, 255)])), true)
  assert.equal(await jpegNeedsConversion(new Blob([Uint8Array.of(255, 216, 255, 192, 0, 8, 8, 0, 1, 0, 1, 4, 255, 218, 0, 2)])), true)
})
const cold: ImportIO['lookup'] = async (items) => ({
  source_formats: ['image/jpeg'], items: items.map(() => ({ status: 'missing' })),
})

function pngPrefix(chunks: [string, number[]][], colorType = 6, interlace = 0, depth = 8) {
  const buf = Buffer.alloc(33)
  buf.write('89504e470d0a1a0a', 0, 'hex')
  buf.writeUInt32BE(13, 8)
  buf.write('IHDR', 12)
  buf.writeUInt32BE(10000, 16)
  buf.writeUInt32BE(4500, 20)
  buf.set([depth, colorType, 0, 0, interlace], 24)
  const parts = chunks.map(([kind, data]) => {
    const chunk = Buffer.alloc(12 + data.length)
    chunk.writeUInt32BE(data.length)
    chunk.write(kind, 4)
    chunk.set(data, 8)
    return chunk
  })
  return new Blob([Buffer.concat([buf, ...parts])], { type: 'image/png' })
}

test('PNG readback probe failure skips the source hint and is cached per device', async () => {
  const png = pngPrefix([['IDAT', []]])
  const device = {} as GPUDevice
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'createImageBitmap')
  let attempts = 0
  try {
    Object.defineProperty(globalThis, 'createImageBitmap', { configurable: true, value: async () => {
      attempts++
      throw new Error('bitmap readback unavailable')
    } })
    assert.equal(await importSourceFor(png, null), undefined)
    const hints = await Promise.all([importSourceFor(png, device), importSourceFor(png, device, 'frozen')])
    assert.deepEqual(hints, [undefined, undefined])
    assert.equal(attempts, 1)
    assert.equal(await importSourceFor(png, {} as GPUDevice), undefined)
    assert.equal(attempts, 2)
    assert.deepEqual(await importSourceFor(jpeg, device, 'frozen'), { blob: jpeg, revision: 'frozen' })
    assert.equal(attempts, 2)
  } finally {
    if (previous) Object.defineProperty(globalThis, 'createImageBitmap', previous)
    else Reflect.deleteProperty(globalThis, 'createImageBitmap')
  }
})

test('large PNG preflight accepts non-indexed 8-bit pixels and skips costly known fallbacks before upload', async () => {
  const head: [string, number[]] = ['IDAT', []]
  const check = (blob: Blob) => isLargeDirectPng(blob, 10000, 4500)
  for (const kind of [0, 2, 4, 6]) {
    assert.ok(await check(pngPrefix([head], kind)))
    assert.equal(await check(pngPrefix([head], kind, 0, 16)), false)
    assert.equal(await check(pngPrefix([head], kind, 1)), false)
    assert.equal(await check(pngPrefix([['tRNS', [0, 0]], head], kind)), false)
  }
  const srgb = Buffer.alloc(32)
  ;[31270, 32900, 64000, 33000, 30000, 60000, 15000, 6000].forEach((v, i) => srgb.writeUInt32BE(v, i * 4))
  assert.ok(await check(pngPrefix([['sRGB', [0]], ['gAMA', [0, 0, 177, 143]], ['cHRM', [...srgb]], head])))
  srgb[3] = 0
  assert.equal(await check(pngPrefix([['cHRM', [...srgb]], head])), false)
  for (const kind of ['acTL', 'iCCP', 'cHRM', 'eXIf', 'tRNS']) {
    assert.equal(await check(pngPrefix([[kind, []], head])), false, kind)
  }
  for (const blob of [pngPrefix([head], 3), pngPrefix([head], 6, 1), pngPrefix([]),
    pngPrefix([['sRGB', [4]], head]), pngPrefix([['gAMA', [0, 0, 0, 1]], head]),
    pngPrefix([['tEXt', Array(65536).fill(0)], head]), pngPrefix([head]).slice(0, 20)]) {
    assert.equal(await check(blob), false)
  }
  assert.equal(await isLargeDirectPng(pngPrefix([head]), 4500, 10000), false)
})

test('large PNG references reuse the frozen original; unsupported PNG and large WebP only upload missing tiles', async () => {
  const raster = await sampleRaster([1], 512)
  raster.manifest.bounds = { x: 0, y: 0, width: 10000, height: 4500 }
  const plain = pngPrefix([['IDAT', []]])
  for (const [blob, eligible] of [[plain, true], [pngPrefix([['IDAT', []]], 6, 1), false],
    [new Blob([plain], { type: 'image/webp' }), false]] as const) {
    raster.source = { blob, revision: 'frozen' }
    let reused = false
    const slots = await resolveImportTiles(raster, { ...io,
      lookup: async () => ({ items: [reused ? { status: 'ready', tile_id: 'ready' } : { status: 'missing' }], source_formats: [blob.type] }),
      importSource: async (source) => { assert.equal(source.revision, 'frozen'); reused = true; return true },
    })
    assert.equal(reused, eligible)
    assert.equal(slots[0]!.tile_id, eligible ? 'ready' : '1')
  }
})

test('frozen revision is optional, re-checks the original hashes and only reads remaining misses', async () => {
  const raster = await sampleRaster([1, 2, 1], 512)
  raster.source = { blob: jpeg, revision: 'frozen' }
  const a = raster.tiles[0]!.block.hash, b = raster.tiles[1]!.block.hash
  const digest = await sha256Hex(new TextEncoder().encode(`1536x1\n0,0:${a}\n1,0:${b}\n2,0:${a}\n`))
  raster.tiles[0]!.block.pixels = undefined
  let imported = false
  const slots = await resolveImportTiles(raster, {
    ...io,
    lookup: async (items) => {
      assert.deepEqual(items.map((i) => i.tile_hash), [a, b])
      return imported ? { items: [{ status: 'ready', tile_id: 'A' }, { status: 'missing' }] } : cold(items)
    },
    importSource: async (source, actual) => {
      assert.equal(source.revision, 'frozen')
      assert.equal(actual, digest)
      imported = true
      return true
    },
    upload: async (tiles) => {
      assert.deepEqual(tiles.map((t) => t.sha256), [b])
      return ['B']
    },
  })
  assert.deepEqual(slots.map((s) => s.tile_id), ['A', 'B', 'A'])
})

test('one original upload on cold misses, fallback and lost responses never submit the file twice', async () => {
  const tiles = Array.from({ length: 4 }, (_, tx) => ({
    tx, ty: 0, width: 512, height: 512, pixels: new Uint8Array(512 * 512 * 4).fill(tx + 1),
  }))
  const raster = await localRaster({ x: 0, y: 0, width: 2048, height: 512 }, tiles, 512, [])
  const digest = await pixelDigest(raster)
  for (const mode of ['ready', 'fallback', 'lost', 'legacy', 'cached', 'large', 'small-delta']) {
    raster.source = { blob: mode === 'large' ? new Blob([new Uint8Array(2 << 20)], { type: jpeg.type }) : jpeg }
    let calls = 0
    const options: ImportIO = {
      ...io,
      lookup: async (items) => {
        if (mode === 'legacy') return io.lookup(items)
        if (mode === 'cached' || mode === 'small-delta' || (calls && mode === 'ready')) {
          return { source_formats: [jpeg.type], items: items.map((_, i) =>
            i === 0 && mode === 'small-delta' ? { status: 'missing' } : { status: 'ready', tile_id: 'hit' }) }
        }
        return cold(items)
      },
      importSource: async (source, hash) => {
        calls++
        assert.equal(hash, digest)
        assert.equal(source.blob, jpeg)
        if (mode === 'lost') throw new Error('lost')
        return mode === 'ready'
      },
    }
    if (mode === 'lost') await assert.rejects(resolveImportTiles(raster, options), /lost/)
    const slots = await resolveImportTiles(raster, options)
    assert.equal(calls, ['ready', 'fallback', 'lost'].includes(mode) ? 1 : 0, mode)
    assert.equal(slots[0]!.tile_id, ['ready', 'cached'].includes(mode) ? 'hit' : '1', mode)
    assert.equal(raster.source, undefined)
  }
})

test('repeated transforms use absolute source dimensions without odd/even drift or accumulating rotation', () => {
  const layer = applyImageOps(state, placementOps(state, draft, full, 'original')).layers[0]!
  const initial = layerTransform(layer)
  const resize = (scale: number, degrees: number) => {
    const t = { ...layerTransform(layer), scaleX: scale, scaleY: scale, rotationRad: degrees * Math.PI / 180 }
    const plan = planTransform(full, t)
    layer.pixel_bounds = plan.output
    layer.transform_source = transformSource('original', full, t)
    return plan
  }
  const small = resize(0.04, 17)
  resize(0.13, -12)
  assert.deepEqual(resize(0.04, 17), small)
  assert.deepEqual(planTransform(full, originalSize(layerTransform(layer))).output, full)
  const quarter = planTransform({ x: 0, y: 0, width: 512, height: 256 },
    { ...initial, pivotX: 256, pivotY: 128, rotationRad: Math.PI / 2 })
  assert.deepEqual(quarter.output, { x: 128, y: -128, width: 256, height: 512 })
  // Rotated bounds also contain transparent corners with no source support.
  const tiny = resize(0.04, 0)
  const patches = [...transformPatches(tiny.output, inverseAffineMatrix(tiny.transform), full)]
  assert.ok(patches.length > 1)
  assert.ok(patches.every(({ support }) => support.width <= 2048 && support.height <= 2048))
  assert.equal(patches.reduce((x, { patch }) => x + patch.width * patch.height, 0),
    tiny.output.width * tiny.output.height)
  assert.ok(patches.some(({ support }) => support.x + support.width > full.width - 20))
})

test('pixel replacement clears both source axes, undo and remote pixel patches restore the complete source', () => {
  const source = transformSource('original', full, { ...placementTransform(full, state.canvas), scaleY: 0.4 })
  const placed = applyImageOps(state, placementOps(state, draft, placementRect(full, placementTransform(full, state.canvas)), 'display', source))
  assert.deepEqual([...collectManifestRootIDs(placed)], ['display', 'original'])
  assert.equal(layerTransform(placed.layers[0]!).scaleY, 0.4)
  const op = { op: 'set_layer_pixels' as const, id: draft.id, manifest_root_id: 'cropped', pixel_bounds: full }
  const cropped = applyImageOps(placed, [op])
  assert.equal(cropped.layers[0]!.transform_source, undefined)
  assert.deepEqual(applyImageOps(cropped, buildInverseOps(placed, [op])!.inverseOps), placed)
  const key = 'layer:photo:pixels'
  const synced = applyUnitViewPatch(cropped, [], { [key]: placed.layers[0] })
  assert.deepEqual(synced.layers[0]!.transform_source, source)
  assert.equal(applyUnitViewPatch(synced, [], { [key]: op }).layers[0]!.transform_source, undefined)
})

test('local and worker mip levels ignore hidden RGB, round halves up and repeat odd edges', () => {
  const row = new Uint8Array([255, 0, 0, 0, 1, 30, 101, 255, 7, 12, 9, 255])
  const first = downsampleRgbaToMip(row, 3, 1, 1)
  assert.deepEqual([...first.pixels], [1, 30, 101, 128, 7, 12, 9, 255])
  assert.deepEqual([...downsampleRgbaToMip(row, 3, 1, 2).pixels], [5, 18, 40, 192])
  assert.deepEqual([...downsampleRgbaToMip(new Uint8Array([1, 0, 0, 255, 2, 0, 0, 255]), 2, 1, 1).pixels],
    [2, 0, 0, 255])
})
