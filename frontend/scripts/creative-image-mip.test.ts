import assert from 'node:assert/strict'
import test from 'node:test'
import { encodeLti1Sync } from '../src/creative-image/workers/lti1.ts'
import * as mip from '../src/creative-image/workers/mip.ts'
import * as geometry from '../src/creative-image/engine/geometry.ts'
import type { TileWorkerRequest, TileWorkerResponse } from '../src/creative-image/workers/protocol.ts'
import { rasterThumbnail, thumbnailMatrix } from '../src/creative-image/state/layerThumbnail.ts'

test('R8 mip rounding matches opaque RGBA at odd edges, half-ties and successive mip levels', () => {
  for (const [width, height] of [[512, 512], [511, 333], [5, 1], [1, 5], [1, 1]] as const) {
    const gray = Uint8Array.from({ length: width * height }, (_, i) => (i * 169 + (i >> 1)) & 255)
    const rgba = new Uint8Array(width * height * 4)
    for (let i = 0; i < gray.length; i++) {
      rgba.fill(gray[i]!, i * 4, i * 4 + 3)
      rgba[i * 4 + 3] = 255
    }
    for (let level = 0; level <= 3; level++) {
      const expected = mip.downsampleRgbaToMip(rgba, width, height, level)
      const actual = mip.downsampleR8ToMip(gray, width, height, level)
      assert.equal(actual.width, expected.width)
      assert.equal(actual.height, expected.height)
      assert.deepEqual(actual.pixels, expected.pixels.filter((_, i) => !(i % 4)))
    }
  }
})

async function tileWorker(t: import('node:test').TestContext) {
  const messages: TileWorkerResponse[] = []
  const worker = {
    onmessage: null as null | ((event: { data: TileWorkerRequest }) => Promise<void>),
    postMessage: (msg: TileWorkerResponse) => messages.push(msg),
  }
  Object.defineProperty(globalThis, 'self', { configurable: true, value: worker })
  t.after(() => { Reflect.deleteProperty(globalThis, 'self') })
  const module = '../src/creative-image/workers/tileWorker.ts?' + encodeURIComponent(t.name)
  await import(module)
  return { messages, worker }
}

test('worker sends compact R8 viewport mips and retains the original clean tile for edits', async (t) => {
  const { messages, worker } = await tileWorker(t)
  const bytes = Uint8Array.of(0, 1, 2, 3, 4, 7)
  const wire = encodeLti1Sync(bytes, 3, 2, 'r8')
  const url = 'data:application/octet-stream;base64,' + Buffer.from(wire).toString('base64')
  const req = {
    id: 1, op: 'fetchAndDecodeTile' as const, expectedFormat: 'r8' as const,
    expectedWidth: 3, expectedHeight: 2, cleanCache: { accountID: 'owner', tileID: 'tile' },
  }
  await worker.onmessage!({ data: { ...req, url, downsampleMip: 1 } })
  await worker.onmessage!({ data: { ...req, id: 2, url: null } })
  const [preview, full] = messages
  assert.ok(preview?.ok && preview.op === 'fetchAndDecodeTile')
  assert.equal(preview.format, 'r8')
  assert.equal(preview.width, 2)
  assert.equal(preview.height, 1)
  assert.deepEqual(preview.pixels, Uint8Array.of(2, 5))
  assert.ok(full?.ok && full.op === 'fetchAndDecodeTile' && full.fromCleanCache)
  assert.deepEqual(full.pixels, bytes)
})

test('published viewport tiles survive a reopen without aliasing source, other mip levels or accounts', async (t) => {
  const { messages, worker } = await tileWorker(t)
  const source = { accountID: 'account-a', tileID: 'published' }
  const pixels = Uint8Array.of(7, 8, 9, 128, 1, 2, 3, 255)
  const send = async (data: TileWorkerRequest) => {
    await worker.onmessage!({ data })
    return messages.pop()!
  }
  await send({ op: 'cacheViewportMip', id: 1, key: { ...source, mip: 3 }, width: 2, height: 1, format: 'rgba8', pixels })
  const req = { op: 'fetchAndDecodeTile' as const, id: 2, url: null, cleanCache: source,
    expectedWidth: 13, expectedHeight: 5, expectedFormat: 'rgba8' as const, downsampleMip: 3 }
  const hit = await send(req)
  assert.ok(hit.ok && hit.op === 'fetchAndDecodeTile' && hit.fromCleanCache)
  assert.deepEqual(hit.pixels, pixels)
  assert.equal((await send({ ...req, downsampleMip: 0 })).ok, false)
  assert.equal((await send({ ...req, downsampleMip: 2 })).ok, false)
  assert.equal((await send({ ...req, expectedFormat: 'r8' })).ok, false)
  assert.equal((await send({ ...req, expectedWidth: 24 })).ok, false)
  assert.equal((await send({ ...req, cleanCache: { ...source, accountID: 'account-b' } })).ok, false)
  await send({ id: 3, op: 'clearAccountCleanCache', accountID: source.accountID })
  assert.equal((await send(req)).ok, false)
})

test('a cached card mip reproduces the thumbnail for alpha and coverage, never a full-size read', async t => {
  const { messages, worker } = await tileWorker(t)
  const send = async (data: TileWorkerRequest) => {
    await worker.onmessage!({ data })
    return messages.pop()!
  }
  for (const format of ['r8', 'rgba8'] as const) {
    const width = 511, height = 127
    const source = Uint8Array.from({ length: width * height * (format === 'r8' ? 1 : 4) },
      (_, i) => (i * 79 + (i >> 2)) & 255)
    const downsample = format === 'r8' ? mip.downsampleR8ToMip : mip.downsampleRgbaToMip
    const cleanCache = { accountID: 'owner', tileID: format }
    const card = downsample(source, width, height, 2)
    await send({ op: 'cacheViewportMip', id: 1, key: { ...cleanCache, mip: 2 }, format, ...card })
    const req = { op: 'fetchAndDecodeTile' as const, id: 2, url: null, cleanCache, expectedWidth: width,
      expectedHeight: height, expectedFormat: format }
    for (const level of [2, 3]) {
      const hit = await send({ ...req, downsampleMip: level })
      assert.ok(hit.ok && hit.op === 'fetchAndDecodeTile' && hit.fromCleanCache)
      assert.deepEqual(hit.pixels, downsample(source, width, height, level).pixels)
    }
    for (const level of [0, 1]) assert.equal((await send({ ...req, downsampleMip: level })).ok, false)
    assert.equal((await send({ ...req, expectedHeight: 120, downsampleMip: 3 })).ok, false)
  }
})

test('tile arrivals include every placement and each feather halo in document pixels', () => {
  const left = { x: -12, y: 50, width: 128, height: 512 }
  const right = { x: 260, y: 130, width: 128, height: 512 }
  assert.deepEqual(geometry.tileArrivalRect(left, 0, 8), left)
  // ceil(3 * 3 / 8) = 2 mip pixels, or 16 document pixels on each side.
  const first = geometry.tileArrivalRect(left, 3, 8)
  assert.deepEqual(first, { x: -28, y: 34, width: 160, height: 544 })
  const both = geometry.tileArrivalRect(right, 1, 1, first)
  assert.deepEqual(both, { x: -28, y: 34, width: 419, height: 611 })
  assert.deepEqual(geometry.tileArrivalRect(left, 0, 1, both), both)
})

test('a visible thumbnail requests only the remaining sampled tile IDs for opportunistic capture', async () => {
  const bounds = { x: 0, y: 0, width: 1536, height: 512 }
  const seen: string[][] = []
  const manifest = {
    bounds, tile_edge: 512 as const, pixel_format: 'r8' as const,
    tiles: ['left', 'unused', 'right'].map((tile_id, tx) => ({ tx, ty: 0, tile_id })),
  }
  await rasterThumbnail(bounds, 2, 1, manifest, thumbnailMatrix(0, 0), 0, async (_id, _signal, wanted) => {
    seen.push(Array.from(wanted ?? []))
    return { width: 1, height: 1, format: 'r8', pixels: Uint8Array.of(170) }
  }, new AbortController().signal)
  assert.deepEqual(seen, [['left', 'right'], ['right']])
})
