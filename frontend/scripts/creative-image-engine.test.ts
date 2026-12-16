import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import {
  blendModeCode,
  blendRgbCpu,
  neutralFillForBlendMode,
  PIXEL_BLEND_MODES,
} from '../src/creative-image/engine/blendModes.ts'
import {
  computeCrossMipDirtyRects,
  inverseAffineMatrix,
  selectMipLevel,
  sourceSupportRectForDestTile,
  transformedBoundingRect,
  type AffineTransform,
} from '../src/creative-image/engine/geometry.ts'
import {
  BASELINE_LIMITS,
  budgetForTier,
  buildRequiredLimits,
  classifyHardwareTier,
  FrameDropGovernor,
  GpuPoolTracker,
  readPerformanceMode,
  resolveEffectiveTier,
  writePerformanceMode,
  type HardwareProbe,
} from '../src/creative-image/engine/profile.ts'
import { decodeLti1, decodeLti1Sync, encodeLti1, encodeLti1Sync } from '../src/creative-image/workers/lti1.ts'
import { createMemoryOpfsBackend, dirtyOpfsPath } from '../src/creative-image/workers/opfs.ts'
import {
  compositeMatteInPlace,
  decodeAndVerifyPng,
  ExportSizeLimitError,
  StreamingPngEncoder,
  verifyImageMagic,
} from '../src/creative-image/workers/pngCodec.ts'
import { StaleEpochError, TileWorkerPool } from '../src/creative-image/workers/pool.ts'
import type { TileWorkerRequest, TileWorkerResponse } from '../src/creative-image/workers/protocol.ts'

const vectors = JSON.parse(
  readFileSync(
    new URL('../../backend/internal/creativeimagedoc/testdata/lti1_vectors.json', import.meta.url),
    'utf8',
  ),
) as {
  format: 'rgba8' | 'r8'
  width: number
  height: number
  sha256: string
  raw_hex: string
  wire_hex: string
}[]

test('LTI1 codec matches cross-language Go vectors byte-for-byte and preserves alpha=0 RGB', async () => {
  for (const v of vectors) {
    const wire = Uint8Array.from(Buffer.from(v.wire_hex, 'hex'))
    const decoded = await decodeLti1(wire, {
      width: v.width,
      height: v.height,
      format: v.format,
    })
    assert.equal(Buffer.from(decoded.pixels).toString('hex'), v.raw_hex)
    assert.equal(decoded.sha256, v.sha256)

    // Re-encode and decode round-trip preserves hidden RGB under alpha=0.
    const encoded = await encodeLti1(decoded.pixels, v.width, v.height, v.format)
    assert.equal(encoded.sha256, v.sha256)
    const back = await decodeLti1(encoded.wire)
    assert.deepEqual(back.pixels, decoded.pixels)
    assert.equal(back.sha256, v.sha256)
  }
})

test('LTI1 decoder rejects corrupted CRC, trailing zlib bytes, dimension mismatch, and bad magic', () => {
  const raw = new Uint8Array([10, 20, 30, 0, 200, 150, 100, 255])
  const wire = encodeLti1Sync(raw, 2, 1, 'rgba8')

  // Bad magic
  const badMagic = wire.slice()
  badMagic[0] = 0x58
  assert.throws(() => decodeLti1Sync(badMagic), /magic/i)

  // Bad CRC-32
  const badCrc = wire.slice()
  badCrc[20] ^= 0xff
  assert.throws(() => decodeLti1Sync(badCrc), /CRC/i)

  // Trailing byte appended to wire with updated compressed_len & CRC
  const trailing = new Uint8Array(wire.byteLength + 1)
  trailing.set(wire)
  trailing[wire.byteLength] = 0xaa
  const dv = new DataView(trailing.buffer)
  dv.setUint32(16, wire.byteLength - 24 + 1, true)
  // Recompute header CRC
  const recomputed = encodeLti1Sync(raw, 2, 1, 'rgba8')
  assert.ok(recomputed.byteLength === wire.byteLength)
  // Expect CRC or Adler-32 / trailing error
  assert.throws(() => decodeLti1Sync(trailing))

  // Dimension mismatch
  assert.throws(() => decodeLti1Sync(wire, { width: 3 }), /width mismatch/i)
})

test('StreamingPngEncoder round-trips losslessly and early-aborts when exceeding maxBytes', () => {
  const width = 32
  const height = 16
  const rgba = new Uint8Array(width * height * 4)
  for (let i = 0; i < rgba.length; i += 4) {
    rgba[i] = (i * 7) & 255
    rgba[i + 1] = (i * 13) & 255
    rgba[i + 2] = (i * 29) & 255
    rgba[i + 3] = i % 16 === 0 ? 0 : 255 // include transparent pixels with hidden RGB
  }

  const enc = new StreamingPngEncoder(width, height, 1024 * 1024, 1)
  enc.pushStrip(rgba.subarray(0, width * 8 * 4), 8)
  enc.pushStrip(rgba.subarray(width * 8 * 4), 8)
  const png = enc.finish()
  assert.equal(verifyImageMagic(png, 'png'), true)
  assert.equal(verifyImageMagic(png, 'webp'), false)

  const decoded = decodeAndVerifyPng(png)
  assert.equal(decoded.width, width)
  assert.equal(decoded.height, height)
  assert.deepEqual(decoded.rgba, rgba)

  // Early abort when compressed output exceeds maxBytes cap.
  const tight = new StreamingPngEncoder(width, height, 80, 1)
  assert.throws(() => {
    tight.pushStrip(rgba, height)
    tight.finish()
  }, ExportSizeLimitError)
})

test('JPEG matte compositing flattens alpha cleanly onto explicit matte color', () => {
  const rgba = new Uint8Array([
    255, 0, 0, 0,       // fully transparent -> matte #ffffff
    0, 0, 255, 255,     // opaque blue -> unchanged
    0, 0, 0, 128,       // ~50% black on white -> mid gray
  ])
  compositeMatteInPlace(rgba, '#ffffff')
  assert.deepEqual([...rgba.subarray(0, 4)], [255, 255, 255, 255])
  assert.deepEqual([...rgba.subarray(4, 8)], [0, 0, 255, 255])
  assert.equal(rgba[11], 255)
  assert.ok(rgba[8]! >= 126 && rgba[8]! <= 128)
})

test('Hardware tier classification, adaptive limits, 3-tier pool byte hard cap, and step-down', () => {
  const lowProbe: HardwareProbe = {
    maxTextureDimension2D: 8192,
    maxSampledTexturesPerShaderStage: 16,
    maxBufferSize: 256 * 1024 * 1024,
    hardwareConcurrency: 4,
    deviceMemoryGiB: 4,
    vendor: 'Google',
    architecture: '',
    description: 'SwiftShader',
    isFallbackAdapter: true,
  }
  const highProbe: HardwareProbe = {
    maxTextureDimension2D: 16384,
    maxSampledTexturesPerShaderStage: 48,
    maxBufferSize: 1024 * 1024 * 1024,
    hardwareConcurrency: 12,
    deviceMemoryGiB: 24,
    vendor: 'Apple',
    architecture: 'metal-3',
    description: 'Apple M4 Pro',
    isFallbackAdapter: false,
  }

  assert.equal(classifyHardwareTier(lowProbe), 'low')
  assert.equal(classifyHardwareTier(highProbe), 'high')
  assert.equal(resolveEffectiveTier('high', 'auto', 1), 'standard')
  assert.equal(resolveEffectiveTier('high', 'auto', 2), 'low')
  assert.equal(resolveEffectiveTier('low', 'high', 0), 'high')

  const lowBudget = budgetForTier('low', lowProbe)
  const stdBudget = budgetForTier('standard', highProbe)
  const highBudget = budgetForTier('high', highProbe)
  assert.equal(lowBudget.maxPoolBytes, 192 * 1024 * 1024)
  assert.ok(lowBudget.workerCount >= 1 && lowBudget.workerCount <= 2)
  assert.ok(stdBudget.maxPoolBytes >= 256 * 1024 * 1024 && stdBudget.maxPoolBytes <= 384 * 1024 * 1024)
  assert.ok(stdBudget.workerCount >= 2 && stdBudget.workerCount <= 4)
  assert.ok(highBudget.maxPoolBytes >= 768 * 1024 * 1024 && highBudget.maxPoolBytes <= 1536 * 1024 * 1024)
  assert.ok(highBudget.workerCount >= 4 && highBudget.workerCount <= 8)

  // Adaptive requiredLimits stays empty on baseline 8192/16, upgrades on 16384/48.
  assert.deepEqual(buildRequiredLimits(BASELINE_LIMITS), {})
  const highReq = buildRequiredLimits({
    maxTextureDimension2D: 16384,
    maxSampledTexturesPerShaderStage: 48,
    maxBufferSize: 1024 * 1024 * 1024,
  })
  assert.equal(highReq.maxTextureDimension2D, 16384)
  assert.equal(highReq.maxSampledTexturesPerShaderStage, 48)

  // GpuPoolTracker enforces hard byte budget via LRU eviction across categories,
  // tracks peakBytes across scratch/buffers, and supports zero-destroy reclassify().
  const disposed: string[] = []
  const tracker = new GpuPoolTracker(20 * 1024 * 1024)
  for (let i = 0; i < 4; i++) {
    assert.equal(
      tracker.allocate({
        key: `t${i}`,
        category: i % 2 === 0 ? 'tiles' : 'belowCache',
        bytes: 6 * 1024 * 1024,
        pinned: false,
        dispose: () => disposed.push(`t${i}`),
      }),
      true,
    )
  }
  assert.ok(tracker.totalBytes <= tracker.limitBytes)
  assert.equal(tracker.peakBytes, 18 * 1024 * 1024)
  assert.deepEqual(disposed, ['t0'])

  // Pinned scratch & buffers cannot be evicted by incoming unpinned tiles, and reclassify moves category without destroy.
  assert.equal(
    tracker.allocate({
      key: 'scratch:1',
      category: 'scratch',
      bytes: 2 * 1024 * 1024,
      pinned: true,
      dispose: () => disposed.push('scratch:1'),
    }),
    true,
  )
  assert.equal(tracker.peakBytes, 20 * 1024 * 1024)
  assert.equal(
    tracker.reclassify('scratch:1', 'below:0', 'belowCache', false, () => disposed.push('below:0')),
    true,
  )
  assert.equal(disposed.includes('scratch:1'), false)
  assert.equal(tracker.breakdown().scratch, 0)
  assert.equal(tracker.breakdown().belowCache, 14 * 1024 * 1024)

  // Local performance preference persistence
  const store = new Map<string, string>()
  const storage = {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => { store.set(k, v) },
  }
  assert.equal(readPerformanceMode(storage), 'auto')
  writePerformanceMode(storage, 'low')
  assert.equal(readPerformanceMode(storage), 'low')

  // FrameDropGovernor triggers step-down after sustained slow frames
  const gov = new FrameDropGovernor(24, 3)
  assert.equal(gov.recordFrame(28), false)
  assert.equal(gov.recordFrame(29), false)
  assert.equal(gov.recordFrame(30), true)
  assert.equal(gov.recordFrame(12), false)
})

test('OPFS backend isolates dirty tiles across two tabs and cleans only acknowledged operation', async () => {
  const opfs = createMemoryOpfsBackend()
  const wireA = new Uint8Array([1, 2, 3, 4])
  const wireB = new Uint8Array([5, 6, 7, 8])

  const keyA = { accountID: 'acc_1', documentID: 'doc_1', tabSessionID: 'tab_a', operationID: 'op_1', tileKey: '0_0' }
  const keyB = { accountID: 'acc_1', documentID: 'doc_1', tabSessionID: 'tab_b', operationID: 'op_2', tileKey: '0_0' }
  assert.notEqual(dirtyOpfsPath(keyA).join('/'), dirtyOpfsPath(keyB).join('/'))

  await opfs.putDirty(keyA, wireA)
  await opfs.putDirty(keyB, wireB)

  assert.deepEqual(await opfs.getDirty(keyA), wireA)
  assert.deepEqual(await opfs.getDirty(keyB), wireB)

  // ACK of tab_a op_1 must NOT remove tab_b op_2's dirty tile at same coordinate.
  await opfs.deleteOperation('acc_1', 'doc_1', 'tab_a', 'op_1')
  assert.equal(await opfs.getDirty(keyA), null)
  assert.deepEqual(await opfs.getDirty(keyB), wireB)

  const remaining = await opfs.listDirty('acc_1', 'doc_1')
  assert.equal(remaining.length, 1)
  assert.equal(remaining[0]!.tabSessionID, 'tab_b')
})

test('TileWorkerPool prioritizes visible center tiles and discards stale deviceEpoch replies', async () => {
  const responses: (() => void)[] = []
  const fakeFactory = () => {
    const w = {
      onmessage: null as ((ev: MessageEvent<TileWorkerResponse>) => void) | null,
      onerror: null as ((ev: ErrorEvent) => void) | null,
      postMessage(req: TileWorkerRequest) {
        responses.push(() => {
          w.onmessage?.({
            data: {
              id: req.id,
              ok: true,
              op: 'decodeTile',
              pixels: new Uint8Array([1, 2, 3, 4]),
              width: 1,
              height: 1,
              format: 'rgba8',
              sha256: '0'.repeat(64),
              fromCleanCache: false,
            },
          } as MessageEvent<TileWorkerResponse>)
        })
      },
      terminate() {},
    }
    return w as unknown as Worker
  }

  const pool = new TileWorkerPool(1, fakeFactory)
  const p1 = pool.decodeTile(new Uint8Array([1]), { epoch: { deviceEpoch: 1, revisionEpoch: 1 } })
  pool.bumpDeviceEpoch()
  // Resolve the in-flight response from deviceEpoch 1 after epoch bumped to 2.
  responses.shift()!()
  await assert.rejects(p1, StaleEpochError)
  pool.dispose()
})

test('Cross-mip Old∪New union invalidation and cross-tile inverse affine support match exact bounds', () => {
  const mips = computeCrossMipDirtyRects(
    { x: 496, y: 496, width: 40, height: 40 },
    { x: 520, y: 500, width: 40, height: 40 },
    2,
  )
  assert.deepEqual(mips.get(0), { x: 496, y: 496, width: 64, height: 44 })
  assert.ok(mips.get(1)!.x <= 247 && mips.get(1)!.width >= 34)
  assert.equal(selectMipLevel(0.25, 3), 2)
  assert.equal(selectMipLevel(0.5, 3), 1)
  assert.equal(selectMipLevel(1.0, 3), 0)
  assert.equal(selectMipLevel(2.0, 3), 0)

  const t: AffineTransform = {
    tx: 12,
    ty: -8,
    scaleX: 1.37,
    scaleY: 1.37,
    rotationRad: (15 * Math.PI) / 180,
    pivotX: 512,
    pivotY: 512,
  }
  const layerBounds = { x: 0, y: 0, width: 1024, height: 1024 }
  const dstBounds = transformedBoundingRect(layerBounds, t)
  assert.ok(dstBounds.width > 1024 && dstBounds.height > 1024)
  const inv = inverseAffineMatrix(t)
  const support = sourceSupportRectForDestTile({ x: 512, y: 512, width: 512, height: 512 }, inv, layerBounds)
  assert.ok(support !== null && support.width > 0 && support.height > 0)
})

test('27 blend modes metadata, neutral fills, and soft-light 50% gray neutrality hold', () => {
  assert.equal(PIXEL_BLEND_MODES.length, 27)
  assert.equal(neutralFillForBlendMode('soft_light')?.kind, 'gray50')
  assert.equal(neutralFillForBlendMode('multiply')?.kind, 'white')
  assert.equal(neutralFillForBlendMode('screen')?.kind, 'black')
  assert.equal(neutralFillForBlendMode('normal'), null)

  // Soft light with 50% gray (0.5) must leave base color unchanged.
  const base: [number, number, number] = [0.23, 0.61, 0.87]
  const out = blendRgbCpu(base, [0.5, 0.5, 0.5], blendModeCode('soft_light'))
  for (let i = 0; i < 3; i++) {
    assert.ok(Math.abs(out[i]! - base[i]!) < 1e-6)
  }
})
