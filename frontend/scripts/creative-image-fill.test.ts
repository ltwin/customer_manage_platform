import assert from 'node:assert/strict'
import test from 'node:test'
import { bucketCoverage, bucketByTile, type BucketInput } from '../src/creative-image/workers/bucket.ts'

import { paintFace, defaultFill, type PaintRequest } from '../src/creative-image/state/fill.ts'
import type { ImageLayer } from '../src/creative-image/api.ts'
import type { DecodedTileSlice } from '../src/creative-image/state/imageDecode.ts'
import { TileWorkerPool } from '../src/creative-image/workers/pool.ts'
import { applySelection } from '../src/creative-image/state/selection.ts'

function bucket(overrides: Partial<BucketInput>) {
  return bucketCoverage({
    width: 5,
    height: 1,
    channels: 1,
    seed: { x: 0, y: 0 },
    tolerance: 0,
    defaultValue: 0,
    contiguous: true,
    selection: null,
    tiles: new Map(),
    ...overrides,
  })
}

test('bucket crosses both tile boundaries and respects real edge strides and missing mask blocks', () => {
  const bottom = new Uint8Array(512).fill(255)
  const tiles = new Map([
    [64, bottom],
    [65, Uint8Array.of(255, 8)],
  ])
  const result = bucket({ width: 514, height: 513, seed: { x: 512, y: 511 }, defaultValue: 255, tiles })
  assert.deepEqual(
    [...result.keys()].sort((a, b) => a - b),
    [0, 1, 64, 65],
  )
  assert.equal(result.get(0)!.length, 512 * 512)
  assert.equal(result.get(1)!.length, 2 * 512)
  assert.equal(result.get(64)!.length, 512)
  assert.deepEqual([...result.get(65)!], [255, 0])
  assert.equal(
    result.get(0)!.every((value) => value === 255),
    true,
  )
})

test('selection holes stop contiguous matching, weak coverage is preserved and zero hits allocate no output', () => {
  const tile = new Uint8Array(512 * 512)
  tile.set([1, 128, 0, 255, 216])
  const selection = {
    width: 5,
    height: 1,
    tiles: new Map([[0, tile]]),
    background: 255,
    max: 255,
    outline: '',
  }
  assert.deepEqual([...bucket({ selection }).get(0)!], [1, 128, 0, 0, 0])
  assert.deepEqual([...bucket({ selection, contiguous: false }).get(0)!], [1, 128, 0, 255, 216])
  assert.equal(bucket({ selection, seed: { x: 2, y: 0 }, contiguous: false }).size, 0)
  assert.equal(bucket({ seed: { x: 5, y: 0 } }).size, 0)
})

test('transparent hidden RGB does not split a transparent region; alpha and RGB count for partial pixels', () => {
  const pixels = Uint8Array.of(0, 0, 0, 0, 200, 60, 0, 0, 30, 40, 50, 2, 31, 42, 50, 2, 30, 43, 50, 2)
  const tiles = new Map([[0, pixels]])
  assert.deepEqual([...bucket({ channels: 4, tiles }).get(0)!], [255, 255, 0, 0, 0])
  assert.deepEqual(
    [...bucket({ channels: 4, tiles, seed: { x: 2, y: 0 }, tolerance: 2 }).get(0)!],
    [0, 0, 255, 255, 0],
  )
  assert.deepEqual([...bucket({ channels: 4, defaultValue: 255 }).get(0)!], [255, 255, 255, 255, 255])
})

test('bucket matches four-connected reference through nested cavities and narrow gaps', () => {
  let state = 12
  const rand = () => (state = (Math.imul(state, 1664525) + 1013904223) | 0) >>> 24
  for (const width of [1, 31, 32, 33, 128, 511, 512]) {
    const height = 39
    const pixels = Uint8Array.from({ length: width * height }, rand)
    const x = Math.floor(width / 2),
      y = 19,
      start = y * width + x
    pixels[start] = 128
    const expected = new Uint8Array(pixels.length)
    const stack = [start]
    while (stack.length) {
      const i = stack.pop()!
      if (i < 0 || i >= pixels.length || expected[i] || Math.abs(pixels[i]! - 128) > 81) continue
      expected[i] = 255
      if (i % width) stack.push(i - 1)
      if ((i + 1) % width) stack.push(i + 1)
      stack.push(i - width, i + width)
    }
    const actual = bucket({ width, height, seed: { x, y }, tolerance: 81, tiles: new Map([[0, pixels]]) })
    assert.deepEqual(actual.get(0), expected)
  }
})

test('invalid tile dimensions fail before the fill can be committed', () => {
  assert.throws(() => bucket({ tiles: new Map([[0, Uint8Array.of(1)]]) }), /分块/)
  assert.throws(() => bucket({ width: 20000, height: 20000 }), /画布/)
})

const rectangle = (width: number, height: number, x: number, y: number, w = 1, h = 1) =>
  applySelection(
    null,
    { width, height },
    {
      type: 'draw',
      op: 'replace',
      feather: 0,
      shape: {
        kind: 'rect',
        points: [
          { x, y },
          { x: x + w, y: y + h },
        ],
      },
    },
  )

function face(mask: boolean, width = 2048, height = 1024, edge: 256 | 512 = 512) {
  const bounds = { x: 0, y: 0, width, height }
  const canvas = { width, height }
  const layer: ImageLayer = {
    id: 'layer',
    kind: 'pixel',
    name: 'source',
    order: 0,
    parent_id: null,
    visible: true,
    color_tag: 'none',
    blend_mode: 'normal',
    opacity: 1,
    fill_opacity: 1,
    locked_all: false,
    locked_position: false,
    offset_x: 0,
    offset_y: 0,
    pixel_bounds: bounds,
    manifest_root_id: 'img',
    mask: { default_fill: 'black', enabled: true, density: 1, feather: 0, manifest_root_id: 'mask' },
  }
  const root = mask ? 'mask' : 'img'
  const format: 'rgba8' | 'r8' = mask ? 'r8' : 'rgba8'
  const reads: string[] = []
  const tiles: { tx: number; ty: number; tile_id: string }[] = []
  const src = new Map<string, Uint8Array>()
  const channels = mask ? 1 : 4
  for (let y = 0; y < height; y += edge)
    for (let x = 0; x < width; x += edge) {
      const tx = x / edge,
        ty = y / edge,
        tile_id = [tx, ty].join()
      tiles.push({ tx, ty, tile_id })
      src.set(
        tile_id,
        new Uint8Array(Math.min(edge, width - x) * Math.min(edge, height - y) * channels).fill(21),
      )
    }
  const stats = {
    staged: [] as DecodedTileSlice[],
    removed: [] as { tx: number; ty: number }[],
    reads,
    mode: '',
    jobs: 0,
    colors: 0,
    loaded: 0,
  }
  const stage =
    (mode: string) =>
    async (
      _: unknown,
      slices: readonly DecodedTileSlice[],
      removed: readonly { tx: number; ty: number }[] = [],
    ) => {
      stats.mode = mode
      stats.staged = [...slices]
      stats.removed = [...removed]
      return 'staged'
    }
  const session = {
    async pixelsForRead() {
      stats.loaded++
      return new Map([[root, { tile_edge: edge, bounds, tiles, pixel_format: format }]])
    },
    async stagePatch(
      id: string,
      changed: readonly DecodedTileSlice[],
      removed: readonly { tx: number; ty: number }[],
    ) {
      assert.equal(root, id)
      return stage('patch')(id, changed, removed)
    },
    stagePixels: (bounds: unknown, tiles: readonly DecodedTileSlice[]) => stage('full')(bounds, tiles),
    stageMask: (bounds: unknown, tiles: readonly DecodedTileSlice[]) => stage('full')(bounds, tiles),
  }
  const gpu = {
    adoptImportedTile() {
      assert.fail('test uses remote slots')
    },
    async renderDeferred() {
      return assert.fail('unexpected transform')
    },
    async readRawTile(id: string) {
      reads.push(id)
      return { pixels: src.get(id)!.slice(), width: edge, height: edge, format }
    },
    async colorTile({ pixels, coverage }: { pixels: Uint8Array; coverage: Uint8Array }) {
      stats.colors++
      const out = pixels.slice()
      for (let i = 0; i < coverage.length; i++) if (coverage[i]) out[i * channels] = 0
      return out
    },
  }
  const hold = new AbortController()
  const pool = {
    async bucket(input: BucketInput, signal?: AbortSignal) {
      stats.jobs++
      assert.equal(signal, hold.signal)
      const sent = structuredClone(input, {
        transfer: [...input.tiles.values()].map((t) => t.buffer as ArrayBuffer),
      })
      return bucketCoverage(sent)
    },
  }
  const layers = [layer]
  const run = (request: PaintRequest, selection: ReturnType<typeof rectangle> | null) =>
    paintFace({
      layers, layer,
      mask,
      canvas,
      selection,
      settings: { ...defaultFill, tolerance: 0 },
      request,
      signal: hold.signal,
      session,
      gpu,
      pool,
    })
  return { run, layer, layers, stats, src, canvas }
}

test('小选区只读取并暂存命中的图像或蒙版块，跨块、负偏移与清空都保留坐标', async () => {
  for (const mask of [false, true]) {
    const { run, stats, layer } = face(mask)
    layer.offset_x = -1
    await run({ color: '#000000', opacity: 1 }, rectangle(2048, 1024, 510, 700, 2))
    assert.deepEqual(stats.reads, ['0,1', '1,1'])
    assert.equal(stats.mode, 'patch')
    assert.deepEqual(
      stats.staged.map((t) => [t.tx, t.ty]),
      [
        [0, 1],
        [1, 1],
      ],
    )
  }
  const patch = face(true)
  await patch.run({ invert: true }, rectangle(2048, 1024, 512, 0, 512, 512))
  assert.deepEqual(patch.stats.removed, [{ tx: 1, ty: 0 }])
  assert.equal(patch.stats.staged.length, 0)
  const all = face(true, 16, 16)
  const op = await all.run({ invert: true }, null)
  assert.deepEqual(op, { op: 'set_mask_pixels', id: 'layer', manifest_root_id: '' })
  assert.equal(all.stats.mode, '')
})

test('选区拷贝可读取像素锁图层，仍拒绝全锁、空选区和在源图上涂色', async () => {
  const { run, stats, layer } = face(false, 768, 64)
  const selected = rectangle(768, 64, 520, 2)
  layer.locked_pixels = true
  const op = await run({ copy: true }, selected)
  assert.equal(op?.op, 'set_layer_pixels')
  assert.equal(stats.mode, 'full')
  assert.deepEqual(stats.reads, ['1,0'])
  await assert.rejects(run({ invert: true }, selected), /锁定/)
  await assert.rejects(run({ copy: true }, { ...selected, max: 0 }), /选区为空/)
  layer.locked_all = true
  await assert.rejects(run({ copy: true }, selected), /全部锁定/)
})

test('油漆桶在选区外零读取，连续模式只触碰连通区域及其边界块', async () => {
  for (const mask of [false, true]) {
    const tiny = face(mask)
    const seed = { x: 22, y: 22 }
    const cmd = { seed, color: '#000000', opacity: 1 }
    assert.equal(await tiny.run(cmd, rectangle(2048, 1024, 0, 0)), null)
    assert.equal(tiny.stats.loaded, 0)
    assert.equal(tiny.stats.jobs, 0)
    await tiny.run(cmd, rectangle(2048, 1024, 20, 20, 5, 5))
    assert.deepEqual(tiny.stats.reads, ['0,0'])
    assert.equal(tiny.stats.staged.length, 1)
    const closed = face(mask)
    closed.src.get('0,0')![(seed.y * 512 + seed.x) * (mask ? 1 : 4)] = 80
    await closed.run(cmd, null)
    assert.deepEqual(closed.stats.reads, ['0,0'])
    assert.equal(closed.stats.staged.length, 1)
  }
})

test('油漆桶可中断正在计算的 Worker 或单独取消尚未运行的任务', { timeout: 2000 }, async () => {
  let terminated = 0
  const pool = new TileWorkerPool(
    1,
    () =>
      ({
        postMessage() {},
        terminate() {
          terminated++
        },
      }) as unknown as Worker,
  )
  const input: BucketInput = {
    width: 1,
    height: 1,
    channels: 1,
    seed: { x: 0, y: 0 },
    tolerance: 0,
    defaultValue: 0,
    contiguous: true,
    selection: null,
    tiles: new Map(),
  }
  const a = new AbortController(),
    b = new AbortController()
  const busy = pool.bucket(input, a.signal)
  const queued = pool.bucket(input, b.signal)
  b.abort()
  await assert.rejects(queued)
  assert.equal(terminated, 0)
  a.abort()
  await assert.rejects(busy)
  assert.equal(terminated, 1)
  pool.dispose()
})

test('分块油漆桶与整图参照一致，允许路径绕出一块再从另一侧进入', async () => {
  const width = 519,
    height = 516
  const weights = new Uint8Array(512 * 512).fill(180)
  for (let x = 0; x < 512; x++) weights[200 * 512 + x] = 0
  const selection = { width, height, max: 255, background: 255, outline: '', tiles: new Map([[0, weights]]) }
  for (const channels of [1, 4] as const) {
    const tiles = new Map<number, Uint8Array>()
    for (const [id, n] of [
      [0, 512 * 512],
      [1, 7 * 512],
      [64, 512 * 4],
      [65, 7 * 4],
    ])
      tiles.set(id, new Uint8Array(n * channels).fill(140))
    for (const i of [1, 2, 3, 4]) tiles.get(1)![i * channels] = 0
    for (const contiguous of [true, false])
      for (const tolerance of [5, 255]) {
        const input = {
          width,
          height,
          channels,
          selection,
          defaultValue: 0,
          seed: { x: 0, y: 20 },
          tolerance,
          contiguous,
        }
        const expected = bucketCoverage({ ...input, tiles })
        const actual = await bucketByTile(
          input,
          async ({ x, y }) => tiles.get((y >> 9) * 64 + (x >> 9))!.slice(),
          async (task) => bucketCoverage(task),
          new AbortController().signal,
        )
        for (const k of expected.keys()) assert.deepEqual(actual.get(k), expected.get(k))
        assert.equal(actual.size, expected.size)
        assert.equal(actual.get(0)?.[210 * 512], 180)
      }
  }
})

test('稀疏补丁不会丢失旧网格或修改未变化的瓦片', async () => {
  const legacy = face(false, 512, 512, 256)
  await legacy.run({ invert: true }, rectangle(512, 512, 511, 511))
  assert.equal(legacy.stats.mode, 'full')
  assert.equal(legacy.stats.reads.length, 4)
  const offset = face(true, 1024, 512)
  offset.layer.offset_x = 60
  await offset.run({ line: { start: { x: 1, y: 2 }, end: { x: 2, y: 2 } } }, rectangle(1024, 512, 64, 8))
  assert.equal(offset.stats.mode, 'patch')
  assert.deepEqual(offset.stats.reads, ['0,0'])
  const unchanged = face(true)
  unchanged.src.get('1,0')![0] = 0
  await unchanged.run({ color: '#000000', opacity: 1 }, rectangle(2048, 1024, 511, 0, 2))
  assert.deepEqual(
    unchanged.stats.staged.map((t) => t.tx),
    [0],
  )
})

test('选区复制及锁组子层预检在读取像素前阻止不允许的操作', async () => {
  const selected = rectangle(64, 64, 12, 12)
  for (const mask of [false, true]) {
    const { layer, layers, run, stats } = face(mask, 64, 64)
    await assert.rejects(run({ copy: true }, null), /选区/)
    if (mask) await assert.rejects(run({ copy: true }, selected), /选区/)
    layers.push({ ...layer, id: 'g', kind: 'group', locked_all: true })
    layer.parent_id = 'g'
    const requests: PaintRequest[] = [
      { color: '#ffffff', opacity: 1 }, { invert: true }, { color: '#ffffff', opacity: 1, seed: { x: 12, y: 12 } },
      { line: { start: { x: 12, y: 12 }, end: { x: 32, y: 32 } } },
    ]
    if (!mask) requests.push({ copy: true })
    for (const request of requests) await assert.rejects(run(request, selected), /锁定/)
    assert.equal(stats.loaded, 0)
  }
})
