import test from 'node:test'
import assert from 'node:assert/strict'
import type { ImageLayer, ImageBounds } from '../src/creative-image/api.ts'
import type { DecodedTileSlice } from '../src/creative-image/state/imageDecode.ts'
import { defaultFill, paintFace } from '../src/creative-image/state/fill.ts'

async function copyBase(offset: number, clip: boolean, mask: boolean, preserveAlpha = false) {
  const canvas = { width: 3, height: 1 }
  const bounds = { x: 0, y: 0, width: 5, height: 1 }
  const layer: ImageLayer = {
    id: 'source', kind: 'pixel', parent_id: null, name: '逆光', order: 0, visible: true, locked_position: false,
    opacity: 1, fill_opacity: 1, locked_all: false, blend_mode: 'screen', color_tag: 'none', offset_x: offset, offset_y: 0,
    pixel_bounds: bounds, manifest_root_id: 'base', locked_transparency: preserveAlpha,
    mask: { default_fill: 'white', enabled: true, density: 1, feather: 0, manifest_root_id: 'base' },
  }
  const format = mask ? 'r8' : 'rgba8'
  const pixels = Uint8Array.from({ length: mask ? 5 : 20 }, (_, i) => i + 1)
  const staged: Array<{ bounds: ImageBounds; pixels: Uint8Array }> = []
  const stage = async (bounds: ImageBounds, tiles: readonly DecodedTileSlice[]) => {
    staged.push({ bounds, pixels: tiles[0].pixels })
    return 'copy'
  }
  const unavailable = async () => assert.fail('Unexpected read or patch')
  const result = await paintFace({
    layer, layers: [layer], canvas, mask, selection: null, settings: defaultFill,
    request: { color: '#000000', opacity: 0 }, signal: new AbortController().signal,
    clipBase: clip ? canvas : undefined,
    footprint: { x: 0, y: 0, width: 0, height: 0 },
    gpu: {
      adoptImportedTile() {}, renderDeferred: unavailable, colorTile: unavailable,
      readRawTile: async () => ({ pixels, width: 5, height: 1, format }),
    },
    pool: { bucket: unavailable },
    session: {
      pixelsForRead: async () => new Map([['base', { bounds, tile_edge: 256, pixel_format: format,
        tiles: [{ tx: 0, ty: 0, tile_id: 'tile' }] }]]),
      stageMask: stage, stagePixels: stage, stagePatch: unavailable,
    },
  })
  return { result, staged }
}

test('锁透明的来源另建副本也按新画幅裁边，保留相交像素原有 Alpha', async () => {
  for (const offset of [-1, 0, 2, 4]) {
    assert.deepEqual(await copyBase(offset, true, false, true), await copyBase(offset, true, false))
  }
  assert.deepEqual(await copyBase(-1, false, false, true), { result: null, staged: [] })
})

test('画幅变化时仅另建副本按原坐标裁边，RGBA 和 R8 不移动原网格', async () => {
  for (const mask of [false, true]) {
    const { result, staged } = await copyBase(-1, true, mask)
    assert.equal(result?.op, mask ? 'set_mask_pixels' : 'set_layer_pixels')
    assert.deepEqual(staged[0].bounds, { x: 1, y: 0, width: 3, height: 1 })
    assert.deepEqual([...staged[0].pixels], mask ? [2, 3, 4] : Array.from({ length: 12 }, (_, i) => i + 5))
    assert.deepEqual(await copyBase(-1, false, mask), { result: null, staged: [] })
    const outside = await copyBase(4, true, mask)
    assert.ok(outside.result?.op === 'set_layer_pixels' || outside.result?.op === 'set_mask_pixels')
    assert.equal(outside.result.manifest_root_id, '')
    assert.equal(outside.staged.length, 0)
  }
})
