import assert from 'node:assert/strict'
import test from 'node:test'
import { indexProtection, ReviewMask, visibleConflict, type PixelReviewPlan } from '../src/creative-image/state/pixelReview.ts'
import { comparisonBudget, comparisonBytes, resolvePixelFace, resolvePixels, type ResolutionCell } from '../src/creative-image/workers/pixelResolution.ts'
import { applySelection, coverageAt } from '../src/creative-image/state/selection.ts'

const plan: PixelReviewPlan = {
  format: 'rgba8', base: 'b', proposal: 'p', head: 'h', default: 0, intermediate: [],
  historyComplete: true, protections: [], offset_x: 7, offset_y: -2,
}
const bytes = (...v: number[]) => new Uint8Array(v)
test('局部合并对透明值保留精确字节，半透明先预乘后量化，只处理冲突处', () => {
  const region = bytes(0, 255, 128, 128, 255, 0)
  const input = {
    format: 'rgba8' as const, width: 6, height: 1, region, base: new Uint8Array(24),
    head: bytes(1,2,3,0, 1,2,3,0, 1,2,3,0, 255,0,0,128, 255,0,0,255, 0,0,0,0),
    proposal: bytes(4,5,6,0, 4,5,6,0, 4,5,6,0, 0,0,255,64, 0,0,0,0, 1,2,3,4),
  }
  const copy = structuredClone(input)
  const manual = resolvePixels(input)
  assert.deepEqual(manual.pixels, bytes(1,2,3,0, 4,5,6,0, 1,2,3,0, 170,0,85,96, 255,0,0,255, 1,2,3,4))
  assert.deepEqual(manual.conflicts, bytes(255,255,255,255,0,0))
  assert.deepEqual(input, copy)
  const worker = resolvePixels(copy, true)
  assert.deepEqual(worker, manual)
  assert.equal(worker.conflicts.buffer, copy.region.buffer)
})
test('蒙版按单通道覆盖度插值，受保护的同色笔迹仍为冲突', () => {
  const input = {
    format: 'r8' as const, width: 4, height: 1, base: bytes(255,255,255,255), head: bytes(127,127,127,255),
    proposal: bytes(1,1,1,1), protectedMask: bytes(0,0,0,1), region: bytes(0,255,128,128),
  }
  assert.deepEqual(resolvePixels(input).pixels, bytes(127,1,64,128))
  assert.throws(() => resolvePixels({ ...input, region: bytes(0) }), /尺寸/)
  const mask = new Uint8Array(512 ** 2), tile = new Uint8Array(512 ** 2 * 4)
  assert.equal(comparisonBytes({ format: 'rgba8', width: 512, height: 512, base: tile, proposal: tile, head: tile,
    protectedMask: mask, region: mask }), comparisonBudget)
})
const cell: ResolutionCell = { format: 'rgba8', tx: 0, ty: 0, x: -8, y: 1, width: 5, height: 2 }
const canvas = { width: 3, height: 1 }
test('覆盖游程和涂抹均按带偏移的文档坐标，裁外保护，草稿可恢复和反向涂回', () => {
  const protect = indexProtection({ ...plan, protections: [btoa(String.fromCharCode(1,0,0,0,2,0))] }, canvas)
  assert.deepEqual(protect(cell), bytes(0,0,0,0,0, 0,0,255,255,0))
  assert.throws(() => indexProtection({ ...plan, protections: ['AA=='] }, canvas), /记录/)
  assert.equal(indexProtection({ ...plan, protections: ['/w=='] }, canvas)(cell), 'all')
  const prepare = () => {
    const mask = new ReviewMask()
    const tile = visibleConflict(cell, new Uint8Array(10).fill(255), plan, canvas)!
    mask.add(cell, tile)
    return mask
  }
  const edit = prepare()
  edit.begin({ x: 0.5, y: 0.5 }, 1, false)
  edit.move({ x: 2.5, y: 0.5 })
  edit.end()
  const full = bytes(0,0,0,0,0, 0,255,255,255,0)
  assert.deepEqual(edit.region(cell), full)
  edit.begin({ x: 1.5, y: 0.5 }, 1, true)
  edit.end()
  edit.history(false)
  assert.deepEqual(edit.region(cell), full)
  edit.history(true)
  const restored = prepare()
  restored.restore(JSON.stringify(edit.past))
  assert.deepEqual(restored.region(cell), bytes(0,0,0,0,0, 0,255,0,255,0))
  const r8 = applySelection(null, canvas, { type: 'mask', op: 'replace', background: 0, tiles: restored.selected() })
  assert.deepEqual([0,1,2].map(x => coverageAt(r8, x, 0)), [255,0,255])
  assert.throws(() => restored.restore('[{"diameter":0}]'), /草稿/)
})
test('跨块软笔尖的边缘不重复羽化，安全像素永远不会进入范围', () => {
  const mask = new ReviewMask()
  const size = { width: 520, height: 1 }
  for (const [tx, width] of [512,8].entries()) {
    const c = { ...cell, tx, x: tx * 512 - plan.offset_x, y: -plan.offset_y, width, height: 1 }
    const conflicts = new Uint8Array(width).fill(255)
    if (tx === 1) conflicts[0] = 0
    mask.add(c, visibleConflict(c, conflicts, plan, size)!)
  }
  const p = { x: 511.5, y: .5 }
  for (let i = 0; i < 3; i++) { mask.begin(p, 4, false); mask.end() }
  const r8 = applySelection(null, size, { type: 'mask', op: 'replace', background: 0, tiles: mask.selected() })
  assert.deepEqual([509,510,511,512,513].map(x => coverageAt(r8, x, 0)), [128,255,255,0,128])
})

test('局部解决删除最后一个分块时，与服务端保留相同的隐式空面', async () => {
  const explicit = (tile_id: string) => ({ tile_edge: 512 as const, pixel_format: 'r8' as const,
    bounds: { x: 0, y: 0, width: 1, height: 1 }, tiles: [{ tx: 0, ty: 0, tile_id }] })
  const roots = new Map([['h', explicit('head')], ['b', explicit('base')]])
  const result = await resolvePixelFace({ ...plan, format: 'r8', proposal: null, defaultFill: 0, manifests: roots }, {
    pool: { resolvePixels: async input => resolvePixels(input), accumulateChanges: async () => assert.fail() },
    load: async id => bytes(id === 'head' ? 1 : 2),
    stage: async (_, tile) => tile.pixels.some(Boolean) ? 'unexpected' : null,
    region: () => bytes(255),
  })
  assert.equal(result.conflictPixels, 1)
  assert.equal(result.manifest, null)
})

test('委托模式可选中未冲突发丝，手修眼睛和羽化上限保持不变', async () => {
  const size = { width: 2, height: 1 }
  const pixel = { ...plan, format: 'r8' as const, offset_x: 0, offset_y: 0 }
  const manifests = new Map(['b','p','h'].map(tile_id => [tile_id, {
    tile_edge: 512 as const, pixel_format: pixel.format, bounds: { x: 0, y: 0, ...size },
    tiles: [{ tx: 0, ty: 0, tile_id }],
  }]))
  const mask = new ReviewMask(applySelection(null, size, { type: 'mask', op: 'replace', background: 0,
    tiles: [{ ...size, x: 0, y: 0, pixels: bytes(0, 128) }] }))
  const input = { ...pixel, defaultFill: 0, manifests }
  const io = {
    pool: { resolvePixels: async (v: Parameters<typeof resolvePixels>[0]) => resolvePixels(v),
      accumulateChanges: async () => assert.fail() },
    load: async (id: string) => id === 'p' ? bytes(60, 220) : id === 'h' ? bytes(90, 0) : bytes(0, 0),
    protection: indexProtection(pixel, size, true),
  }
  const found = await resolvePixelFace(input, { ...io, async stage(c, v) {
    mask.add(c, visibleConflict(c, v.conflicts, pixel, size)!)
    return 'preview'
  } })
  assert.equal(found.conflictPixels, 2)
  assert.deepEqual(mask.selected()[0]!.pixels, bytes(0, 128))
  const merged = await resolvePixelFace(input, { ...io, region: mask.region, async stage(_, v) {
    assert.deepEqual(v.pixels, bytes(90, 110))
    return 'candidate'
  } })
  assert.equal(merged.conflictPixels, found.conflictPixels)
})
