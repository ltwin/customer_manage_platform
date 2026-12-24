import assert from 'node:assert/strict'
import test from 'node:test'
import type { ImageManifest } from '../src/creative-image/api.ts'
import {
  accumulateChanges, finishPaintTile, resolvePixels, resolvePixelFace,
  type PixelFacePlan, type PixelFaceIO, type PixelMerge,
} from '../src/creative-image/workers/pixelResolution.ts'

test('画擦抵消恢复原有透明像素的隐藏颜色，可见像素的擦除仍保留', () => {
  const before = Uint8Array.of(17, 26, 38, 0, 64, 80, 90, 255)
  const wiped = Uint8Array.of(234, 55, 88, 0, 22, 24, 30, 0)
  for (const coverage of [undefined, Uint8Array.of(255, 255), Uint8Array.of(127, 255)]) {
    const out = finishPaintTile(before, wiped.slice(), false, coverage)
    assert.deepEqual([...out], [17, 26, 38, 0, 22, 24, 30, 0])
  }
  const thin = Uint8Array.of(22, 30, 40, 1, 0, 0, 0, 0)
  assert.deepEqual(finishPaintTile(before, thin, false, Uint8Array.of(1, 0)), before)
  assert.deepEqual([...before], [17, 26, 38, 0, 64, 80, 90, 255])
  assert.deepEqual([...finishPaintTile(Uint8Array.of(0), Uint8Array.of(255), true, Uint8Array.of(128))], [128])
})

// Slow reference deliberately compares complete tuples, including hidden RGB.
function reference({ format, base, proposal, head, protectedMask }: PixelMerge) {
  const channels = format === 'rgba8' ? 4 : 1
  const pixels = head.slice()
  const conflicts = new Uint8Array(head.length / channels)
  for (let pixel = 0; pixel < conflicts.length; pixel++) {
    const start = pixel * channels
    const read = (bytes: Uint8Array) => [...bytes.slice(start, start + channels)].join(',')
    if (read(proposal) === read(base) || read(proposal) === read(head)) continue
    if (read(head) !== read(base) || protectedMask?.[pixel]) conflicts[pixel] = 255
    else pixels.set(proposal.slice(start, start + channels), start)
  }
  return { pixels, conflicts, conflictPixels: conflicts.filter(x => x > 0).length }
}

test('正向、反向及被保护的完整 RGBA 和 R8 与慢速参照一致，不撕裂半透明像素', () => {
  const width = 17, height = 23
  for (const format of ['rgba8', 'r8'] as const) {
    const n = width * height, stride = format === 'rgba8' ? 4 : 1
    const a = new Uint8Array(n * stride).fill(128), b = a.slice(), head = a.slice()
    const protectedMask = new Uint8Array(n)
    for (let i = 0; i < n; i++) {
      if (i % 2) b[i * stride] = 42
      if (i % 3) head[(i + 1) * stride - 1] = 77
      if (i % 5 === 0) head.set(b.slice(i * stride, (i+1) * stride), i * stride)
      if (i % 7 === 0) protectedMask[i] = 1
    }
    for (const [base, proposal] of [[a,b],[b,a]] as const) {
      const input = { width, height, format, base, proposal, head, protectedMask }
      const snapshot = structuredClone(input)
      assert.deepEqual(resolvePixels(input), reference(input))
      assert.deepEqual(input, snapshot)
    }
  }
})

const manifest = (tiles: string[], format: 'r8' | 'rgba8' = 'r8'): ImageManifest => ({
  pixel_format: format, tile_edge: 512, bounds: { x: -513, y: -4, width: 1027, height: 1 },
  tiles: tiles.flatMap((id, tx) => id ? [{ tx, ty: 0, tile_id: id }] : []),
})
const plan = (b: string[], p: string[], h: string[]): PixelFacePlan => ({
  base: 'b', proposal: 'p', head: 'h', format: 'r8', defaultFill: 255,
  manifests: new Map([['b',manifest(b)], ['p',manifest(p)], ['h',manifest(h)]]),
  historyComplete: true, intermediate: [],
})
const never: PixelFaceIO = {
  pool: { resolvePixels: async () => assert.fail('unnecessary merge'), accumulateChanges: async () => assert.fail('unnecessary diff') },
  load: async () => assert.fail('unnecessary decode'),
  stage: async () => assert.fail('unnecessary upload'),
}
const pool: PixelFaceIO['pool'] = {
  resolvePixels: async input => resolvePixels(input),
  accumulateChanges: async input => accumulateChanges(input),
}
test('相同根、分块差集无交集和空面直接复用，零解码', async () => {
  const input = plan(['A','B','C'], ['D','B',''], ['A','E','C'])
  const result = await resolvePixelFace(input, never)
  assert.deepEqual(result.manifest, manifest(['D','E']))
  assert.equal(result.comparedTiles, 0)
  assert.deepEqual((await resolvePixelFace({...input, proposal:'b'}, never)).manifest, input.manifests.get('h'))
  assert.equal((await resolvePixelFace({...input, proposal:null, head:'b'}, never)).manifest, null)
})
test('只有候选与当前、保护或中间变化相交才解码，负原点边块用白色蒙版默认值', async () => {
  const input = plan(['a','b'], ['d','b','p'], ['a','e'])
  const manifests = new Map(input.manifests).set('i', manifest(['a','b','temporary']))
  const protectedTiles = new Map([['2,0', new Uint8Array([0, 1, 0])]])
  const reads: string[] = []
  const result = await resolvePixelFace({...input, manifests, protectedTiles, intermediate: ['i','i','b']}, {
    pool,
    load: async (id, cell) => {
      reads.push(id)
      assert.deepEqual([cell.x,cell.y,cell.width,cell.height], [511,-4,3,1])
      return id === 'temporary' ? new Uint8Array([254,255,255]) : new Uint8Array([9,33,121])
    },
    stage: async (cell, tile) => {
      assert.equal(cell.tx, 2)
      assert.deepEqual([...tile.pixels], [255,255,121])
      assert.deepEqual([...tile.conflicts], [255,255,0])
      return 'combined'
    },
  })
  assert.deepEqual(reads.sort(), ['p','temporary'])
  assert.equal(result.comparedTiles, 1)
  assert.equal(result.conflictPixels, 2)
  assert.deepEqual(result.manifest, manifest(['d','e','combined']))
})
test('保护覆盖与历史改回不因头部等于基线而漏判，逐块等待暂存且支持取消', async () => {
  const input = plan([], ['x','y'], [])
  const ctl = new AbortController()
  const protectedTiles = new Map([['0,0', 'all'], ['1,0', 'all']] as const)
  let loads = 0
  await assert.rejects(resolvePixelFace({...input, protectedTiles}, {
    signal: ctl.signal, pool,
    load: async () => { loads++; return new Uint8Array(512) },
    stage: async (_, tile) => {
      assert.equal(loads, 1)
      assert.equal(tile.conflictPixels, 512)
      assert.ok(tile.pixels.every(x => x === 255))
      ctl.abort()
      return null
    },
  }), /abort/i)
  assert.equal(loads, 1)
})
test('缺历史、网格改变、掩码长度错误或超预算时拒绝整面试算', async () => {
  const input = plan([], ['p'], ['h'])
  await assert.rejects(resolvePixelFace({...input, intermediate:['absent']}, never), /历史/)
  await assert.rejects(resolvePixelFace({...input, historyComplete:false}, never), /历史/)
  await assert.rejects(resolvePixelFace({...input, intermediate:Array(5001).fill(null)}, never), /预算/)
  const changed = manifest(['h'])
  changed.bounds.x++
  await assert.rejects(resolvePixelFace({...input, manifests:new Map(input.manifests).set('h', changed)}, never), /网格/)
  await assert.rejects(resolvePixelFace({...input, protectedTiles:new Map([['0,0', new Uint8Array(1)]])}, never), /保护/)
  await assert.rejects(resolvePixelFace({...input, protectedTiles: new Map([['oops', 'all']] as const)}, never), /保护/)
  const large = new Uint8Array(512 ** 2 * 4)
  const merge = { format:'rgba8', width:512, height:512, base:large, head:large, proposal:large } as const
  assert.equal(resolvePixels(merge).conflicts.length, 512 ** 2)
  assert.throws(() => resolvePixels({...merge, width:4096, height:4096}), /预算/)
  assert.throws(() => resolvePixels({...merge, head:new Uint8Array(17)}), /尺寸/)
})

test('空保护零解码，显式空清单保留边界，非默认结果不能伪装为空面', async () => {
  const input = plan([], ['p'], [])
  const zero = new Map([['0,0',new Uint8Array(512)]])
  assert.deepEqual((await resolvePixelFace({...input, protectedTiles:zero}, never)).manifest, manifest(['p']))
  assert.deepEqual((await resolvePixelFace(plan(['b'],[],['b']),never)).manifest,manifest([]))
  const io: PixelFaceIO = {
    pool,
    load: async () => new Uint8Array(512).fill(21),
    stage: async () => null,
  }
  const masked = new Uint8Array(512)
  masked[0] = 1
  await assert.rejects(resolvePixelFace({...input, protectedTiles:new Map([['0,0', masked]])}, io), /暂存/)
})

test('256 旧网格跨两行 RGBA 边缘，保留透明 RGB 原始值并按行暂存', async () => {
  const manifests = new Map<string, ImageManifest>()
  const slots = [{tx:1,ty:1},{tx:0,ty:0},{tx:0,ty:1},{tx:1,ty:0}]
  for (const id of ['p', 'h']) manifests.set(id, {
    bounds:{x:-200,y:-300,width:259,height:257}, tile_edge:256, pixel_format:'rgba8',
    tiles:slots.map(cell => ({ ...cell, tile_id:id + cell.tx + cell.ty })),
  })
  const order:string[] = []
  let staged = 0
  const result = await resolvePixelFace({
    manifests, base:null, proposal:'p', head:'h', format:'rgba8', defaultFill:0, historyComplete:true, intermediate:[],
  }, {
    pool,
    load: async (id,cell) => {
      assert.equal(staged, order.length)
      const bytes = new Uint8Array(cell.width * cell.height * 4)
      bytes[id.startsWith('p') ? 0 : 2] = 51
      return bytes
    },
    stage: async (cell,tile) => {
      order.push([cell.x,cell.y,cell.width,cell.height].join(','))
      assert.deepEqual([...tile.pixels.slice(0,4)], [0,0,51,0])
      assert.equal(tile.conflictPixels, 1)
      await Promise.resolve()
      staged++
      return 'h' + cell.tx + cell.ty
    },
  })
  assert.deepEqual(order,['-200,-300,256,256','56,-300,3,256','-200,-44,256,1','56,-44,3,1'])
  assert.equal(result.comparedTiles,4)
  assert.equal(result.conflictPixels,4)
})
