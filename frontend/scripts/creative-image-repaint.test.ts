import assert from 'node:assert/strict'
import test from 'node:test'
import type { ImageDocument, ImageLayer, ImageState, PaintSource } from '../src/creative-image/api.ts'
import { applyImageOps, applyUnitViewPatch, touchedUnitsForOps, writtenUnitsForOps } from '../src/creative-image/state/apply.ts'
import { localRoots, mapPixelRoots } from '../src/creative-image/state/localPixels.ts'
import { ImageSession, type ImageSessionTransport } from '../src/creative-image/state/session.ts'
import { buildInverseOps } from '../src/creative-image/state/undo.ts'
import { repaintBlock, snapParameter, type RepaintOp } from '../src/creative-image/state/repaint.ts'

const bounds = { x: 0, y: 0, width: 64, height: 64 }
const layer: ImageLayer = {
  id: 'a', kind: 'pixel', name: '逆光', parent_id: null, order: 0, visible: false,
  color_tag: 'red', fill_opacity: 0.5, blend_mode: 'screen', opacity: 0.75,
  locked_all: false, locked_position: false, offset_x: 2, offset_y: -5,
  manifest_root_id: 'photo', pixel_bounds: bounds,
  paint_source: { source_id: 'source', params: { gain: 0.5 }, clean: true },
  mask: { density: 0.9, enabled: false, feather: 1, manifest_root_id: 'mask', default_fill: 'white',
    paint_source: { source_id: 'matte', params: { gain: 0.6 }, clean: true } },
}
const state: ImageState = { source_origin: undefined, schema_version: 1, canvas: { width: 64, height: 64, ppi: 72, color_space: 'srgb8' }, layers: [layer] }
const doc: ImageDocument = {
  id: 'doc', title: '重画', type_key: 'layered_image', content_revision_id: 'rev1',
  created_at: '', updated_at: '', trashed_at: null, image: state,
  revision: '1', unit_revs: { layers: '1', canvas: '1', 'layer:a': '1', 'layer:a:mask': '1', 'layer:a:pixels': '1' },
}
const op: RepaintOp = { op: 'repaint_layer', id: 'a', face: 'image', manifest_root_id: 'local-1',
  output_key: 'glow', output_group_id: 'group', params: { gain: 0.9 }, pixel_bounds: bounds }
const mask: RepaintOp = { op: 'repaint_layer', id: 'a', face: 'mask', manifest_root_id: 'local-2',
  output_key: 'glow', output_group_id: 'group', params: { gain: 0.9 } }
const meta: PaintSource = {
  layer_id: 'a', face: 'image', output_key: 'glow', output_group_id: 'group',
  outputs: [{ layer_id: 'a', key: 'glow', mask: true }], version: 1, code: '', seed: 12, rng_version: 1,
  clean: true, base: { x: 2, y: -5 }, canvas: state.canvas, brushes: [],
  params: { gain: 0.5 }, initial_params: { gain: 0.3 }, params_schema: { gain: { min: 0.1, max: 0.95, step: 0.1 } },
}

test('调参仅写图像与蒙版面，恢复逐面参数与根，混合和蒙版属性保持不变', () => {
  const ops = [op, mask]
  assert.deepEqual(localRoots(ops), new Set(['local-1','local-2']))
  assert.equal(localRoots(mapPixelRoots(ops, () => 'remote')).size, 0)
  assert.deepEqual(touchedUnitsForOps(state, ops), Object.keys(doc.unit_revs).sort())
  assert.deepEqual(writtenUnitsForOps(state, ops), ['layer:a:mask', 'layer:a:pixels'])
  const after = applyImageOps(state, ops)
  assert.equal(after.layers[0]?.mask?.paint_source?.params.gain, 0.9)
  assert.equal(after.layers[0]?.paint_source?.params.gain, 0.9)
  const inverse = buildInverseOps(state, ops)!
  assert.deepEqual(applyImageOps(after, inverse.inverseOps), state)
  assert.equal(snapParameter(1, meta.params_schema.gain!), 0.9)
  assert.equal(snapParameter(0.32, meta.params_schema.gain!), 0.3)
})

test('手修保护独立于属性和另一面，增量同步不覆盖来源', () => {
  const painted = applyImageOps(state, [{ op: 'set_mask_pixels', id: 'a', manifest_root_id: 'brush' }])
  assert.equal(repaintBlock(painted, meta), null)
  assert.match(repaintBlock(painted, { ...meta, face: 'mask' })!, /手修/)
  assert.match(repaintBlock({ ...state, layers: [{ ...layer, offset_x: 4 }] }, meta)!, /位置/)
  const changed = applyUnitViewPatch(painted, [], {
    'layer:a:mask': { manifest_root_id: 'new-mask', paint_source: layer.mask!.paint_source },
    'layer:a': { name: '已改名', mask: { density: 0.8, feather: 0, enabled: true, default_fill: 'white' } },
    'layer:a:pixels': { manifest_root_id: 'new-photo', pixel_bounds: bounds, paint_source: { ...layer.paint_source, clean: false } },
  })
  assert.equal(changed.layers[0]?.mask?.paint_source?.clean, true)
  assert.equal(changed.layers[0]?.paint_source?.clean, false)
  assert.equal(state.layers[0]?.paint_source?.clean, true)
})

test('另建整组在同级剪贴链上方，并按原始基底恢复坐标，撤销保留手修', () => {
  const base = { ...state, layers: [layer, { ...layer, id: 'b', order: 1, clipped: true }, { ...layer, id: 'c', order: 2 }] }
  const ops = [op,mask].map(o => ({ ...o, new_layer_id: 'copy', local_origin: { x: -1, y: 5, default: 0 } }))
  const next = applyImageOps(base, ops)
  const copy = next.layers.find(l => l.id === 'copy')!
  assert.equal(copy.order, 2)
  assert.equal(copy.offset_x, -1)
  assert.equal(copy.mask?.default_fill, 'black')
  assert.equal(copy.mask?.manifest_root_id, 'local-2')
  assert.deepEqual(writtenUnitsForOps(base, ops), ['layers'])
  assert.deepEqual(applyImageOps(next, buildInverseOps(base, ops)!.inverseOps), base)
})

function open(command: ImageSessionTransport['command'], server = doc) {
  return new ImageSession({ documentID: doc.id, accountID: 'a', tabSessionID: 'tab',
    clock: { now: Date.now, setTimeout: () => 0, clearTimeout() {}, online: () => true },
    draftStore: { read: async () => null, async write() {} },
    transport: {
      readDocument: async () => structuredClone(server), command,
      readRevisions: async () => ({ next_cursor: null, items: [] }),
      readRevision: async () => assert.fail('unexpected read'), batchGetManifests: async () => ({}),
    } })
}

async function settle(session: ImageSession) {
  session.flushPending()
  for (let i=0; i<80 && session.hasUnsaved; i++) await new Promise<void>(resolve => setImmediate(resolve))
  assert.equal(session.snapshot().localSave?.error, undefined)
  assert.equal(session.hasUnsaved, false)
}

test('一次确认一版，个人历史重放使用保存的像素，无需加载或再执行代码', async () => {
  let revision = 1
  const requests: unknown[] = []
  const session = open(async (_, __, ___, payload) => {
    requests.push(payload.operations)
    return { revision: String(++revision), changed_units: ['layer:a:pixels','layer:a:mask'],
      removed_units: [], annotated_units: [], reset_required: false }
  })
  await session.start()
  const ops = mapPixelRoots([op, mask], root => 'uploaded-' + root)
  await session.commitOps({ label: '按参数重画', ops })
  await settle(session)
  assert.ok((await session.undo()).applied)
  await settle(session)
  assert.deepEqual(session.snapshot().projected, state)
  assert.ok((await session.redo()).applied)
  await settle(session)
  assert.deepEqual(requests, [ops, buildInverseOps(state, ops)!.inverseOps, ops])
  session.dispose()
})

test('手修后撤销由服务端恢复原始来源，不允许普通命令注入', async () => {
  const server = structuredClone(doc)
  const requests: unknown[] = []
  const session = open(async (_, __, ___, payload) => {
    requests.push(payload.operations)
    server.revision = server.unit_revs['layer:a:pixels'] = String(requests.length+1)
    return { revision: server.revision, changed_units: ['layer:a:pixels'],
      removed_units: [], annotated_units: [], reset_required: false }
  }, server)
  await session.start()
  await session.commitOps({ label: '手修', ops: [{ op: 'set_layer_pixels', id: 'a', manifest_root_id: 'edit', pixel_bounds: bounds }] })
  await settle(session)
  assert.equal(session.snapshot().projected?.layers[0]?.paint_source?.clean, false)
  assert.ok((await session.undo()).applied)
  await settle(session)
  assert.deepEqual(requests[1], [{ op: 'restore_units', from_revision: '1', units: ['layer:a:pixels'] }])
  assert.equal(session.snapshot().projected?.layers[0]?.paint_source?.clean, true)
  session.dispose()
})

test('副本利用空位或越过完整的锁定剪贴链，撤销不改变水印', () => {
  for (const parent_id of [null, 'group']) for (const order of [1, 5]) {
    const base = { ...state, layers: [{ ...layer, parent_id },
      { ...layer, id: 'watermark', parent_id, order, locked_position: true },
      { ...layer, id: 'clip', parent_id, order: order + 1, clipped: true }] }
    const ops = [{ ...op, new_layer_id: 'copy' }]
    const next = applyImageOps(base, ops)
    assert.equal(next.layers.find(l => l.id === 'copy')?.order, order === 1 ? 3 : 1)
    assert.deepEqual(next.layers.slice(0, 3), base.layers)
    assert.deepEqual(applyImageOps(next, buildInverseOps(base, ops)!.inverseOps), base)
  }
})
