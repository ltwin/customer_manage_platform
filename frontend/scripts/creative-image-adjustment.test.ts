import assert from 'node:assert/strict'
import test from 'node:test'
import type { ImageDocument, ImageLayer, ImageState } from '../src/creative-image/api.ts'
import { defaultAdjustment, isAdjustment } from '../src/creative-image/state/adjustment.ts'
import { applyImageOps, applyUnitViewPatch, touchedUnitsForOps, writtenUnitsForOps, type ImageOperation } from '../src/creative-image/state/apply.ts'
import { planLayerMerge, canClip, clipToggleError, insertLayer, planDrop } from '../src/creative-image/state/layerStack.ts'
import { LayerFocusHistory, reconcileFocus, singleLayer } from '../src/creative-image/state/layerFocus.ts'
import { buildInverseOps } from '../src/creative-image/state/undo.ts'

import { ApiError } from '../src/api/transport.ts'
import { setAuthenticated, setAnonymous } from '../src/auth/session.ts'
import { commandImageDocument } from '../src/creative-image/api.ts'
import { ImageSession, type ImageSessionTransport } from '../src/creative-image/state/session.ts'
import { pixelDraftStore } from '../src/creative-image/state/pixelDraft.ts'
import { patchRaster, type PixelDraft } from '../src/creative-image/state/localPixels.ts'

const photo: ImageLayer = {
  id: 'a', name: '底片', order: 0, kind: 'pixel', parent_id: null, visible: true,
  color_tag: 'none', blend_mode: 'normal', opacity: 1, fill_opacity: 1,
  locked_position: false, locked_all: false, offset_x: 0, offset_y: 0,
  pixel_bounds: { x: 0, y: 0, width: 0, height: 0 },
}
const tune: ImageLayer = {
  ...photo, id: 'c', name: '曲线', order: 2, kind: 'adjustment', adjustment: defaultAdjustment('curves'),
  mask: { default_fill: 'black', manifest_root_id: 'mask', enabled: true, density: 1, feather: 0 },
}
const image: ImageState = {
  schema_version: 1, canvas: { width: 512, height: 512, ppi: 72, color_space: 'srgb8' },
  layers: [photo, tune],
}
function edit(y: number): ImageOperation {
  const adjustment = defaultAdjustment('curves')
  adjustment.settings.red[0]![1] = y
  return { op: 'update_layers', layers: [{ id: 'c', adjustment }] }
}
const duplicate = insertLayer(image.layers, tune, { ...tune, id: 'd' }, true)

test('adjustment projection, duplicate and history own their settings and never acquire pixel units', () => {
  for (const key of ['curves', 'levels', 'hue_saturation', 'color_balance', 'brightness_contrast'] as const) {
    const a = defaultAdjustment(key)
    assert.ok(isAdjustment(a))
    assert.ok(!isAdjustment({ ...a, version: 2 }))
    assert.ok(!isAdjustment({ ...a, settings: {} }))
  }
  const changed = applyImageOps(image, [edit(22)])
  const undo = buildInverseOps(image, [edit(22)])!
  const copy = applyImageOps(changed, [duplicate]).layers[2]!.adjustment
  assert.ok(copy?.type === 'curves')
  copy.settings.red[0]![1] = 60
  assert.equal(copy.settings.blue[0]![1], 0)
  assert.deepEqual(changed, applyImageOps(image, [edit(22)]))
  assert.deepEqual(applyImageOps(changed, undo.inverseOps).layers[1], tune)
  assert.deepEqual(touchedUnitsForOps(image, [edit(1)]), ['layer:c'])
  assert.deepEqual(touchedUnitsForOps(image, [duplicate]), ['canvas', 'layer:c', 'layer:c:mask', 'layers'])
  assert.deepEqual(writtenUnitsForOps(image, [duplicate]), ['layers'])
  assert.deepEqual(touchedUnitsForOps(image, [insertLayer([], null, tune)]), ['canvas', 'layers'])
})

test('incremental property views require settings, change no mask roots and preserve channel independence', () => {
  const adjustment = defaultAdjustment('curves')
  adjustment.settings.blue[1]![1] = 84
  const after = applyUnitViewPatch(image, [], { 'layer:c': { adjustment } })
  assert.deepEqual(after.layers[1]!.adjustment, adjustment)
  assert.notEqual(after.layers[1]!.adjustment, adjustment)
  assert.deepEqual(after.layers[1]!.mask, tune.mask)
  assert.throws(() => applyUnitViewPatch(image, [], { 'layer:c': { name: 'lost' } }))
  assert.throws(() => applyUnitViewPatch({ ...image, layers: [] }, [], { layers: [tune] }))
})

test('insert above clip chain and reject implicit retargeting, floating bases and incomplete merges', () => {
  const b = { ...photo, id: 'b', order: 1 }
  const c = { ...tune, clipped: true }
  const layers = [photo, b, c]
  const extra = { ...tune, id: 'd' }
  const add = insertLayer(layers, b, extra)
  assert.ok(add.op === 'add_layers' && add.layers[0]!.order > c.order)
  assert.equal(canClip(layers, b), false)
  assert.equal(canClip(layers, c), true)
  assert.match(clipToggleError([photo, tune, { ...b, order: 3 }], { ...b, order: 3 })!, /不能作为剪贴基底/)
  assert.match(clipToggleError(layers, b)!, /改变上方调整图层的剪贴基底.*先释放/)
  assert.match(clipToggleError(layers, photo)!, /没有可用/)
  assert.equal(clipToggleError(layers, c), null)
  assert.equal(clipToggleError([photo, b], b), null)
  assert.throws(() => planDrop(layers, ['b'], { id: 'a', position: 'below' }), /剪贴/)
  assert.throws(() => applyImageOps({ ...image, layers }, [{ op: 'remove_layers', ids: ['b'] }]), /剪贴/)
  assert.equal(planLayerMerge(layers, ['b', 'c']).error, null)
  assert.equal(planLayerMerge(layers, ['a', 'b', 'c']).error, null)
  assert.match(planLayerMerge(layers, ['a', 'b']).error!, /剪贴/)
})

test('合并向下以相邻像素为底，多选或合并可见图层跳过隐藏层', () => {
  const b = { ...photo, id: 'b', order: 1 }
  const hidden = { ...b, visible: false, locked_all: true, mask: undefined }
  const down = planLayerMerge([tune, photo, b], ['c'])
  assert.equal(down.error, null)
  assert.deepEqual(down.ids, ['b','c'])
  assert.equal(down.order, b.order)
  assert.match(planLayerMerge([photo, hidden, tune], ['c']).error!, /可见/)
  for (const selection of [['a','b','c'], ['c','a'], null]) {
    const plan = planLayerMerge([tune, hidden, photo], selection)
    assert.equal(plan.error, null)
    assert.deepEqual(plan.ids, ['a', 'c'])
    assert.deepEqual(plan.render, [photo, tune])
    const op = { op: 'merge_layers' as const, ids: plan.ids, layer: { ...photo, id:'m' } }
    const before = { ...image, layers: [photo,hidden,tune] }
    const after = applyImageOps(before, [op])
    assert.deepEqual(after.layers[0], hidden)
    assert.deepEqual(applyImageOps(after, buildInverseOps(before, [op])!.inverseOps).layers
      .sort((a,b) => a.order - b.order), [{ ...photo, mask: undefined }, hidden, tune])
  }
  assert.match(planLayerMerge([photo, tune, { ...b, order:3 }], ['b']).error!, /像素/)
  assert.match(planLayerMerge([photo, { ...tune, locked_all:true }], null).error!, /锁/)
  assert.match(planLayerMerge([photo, hidden, { ...tune, clipped:true }], null).error!, /可见/)
})

test('组内合并保留父组；合并可见图层保留隐藏子树并读取组蒙版', () => {
  const group: ImageLayer = { ...photo, kind:'group', id:'g', order:1, mask:tune.mask }
  const b = { ...photo, id:'b', parent_id:'g' }
  const c = { ...tune, parent_id:'g' }
  const hidden = { ...b, id:'h', order:1, visible:false }
  const layers = [photo, group, c, hidden, b]
  const within = planLayerMerge(layers, ['b','c'])
  assert.equal(within.error, null)
  assert.equal(within.parent, 'g')
  assert.deepEqual(within.ids, ['b','c'])
  const all = planLayerMerge(layers, null)
  assert.equal(all.error, null)
  assert.deepEqual(all.render, [photo,group,b,c])
  assert.deepEqual(all.ids, ['a','b','c'])
  const op = { op:'merge_layers' as const, ids:all.ids, layer:{ ...photo, id:'m' } }
  const before = { ...image, layers }
  assert.deepEqual(applyImageOps(before,[op]).layers.map(l => l.id), ['g','h','m'])
  assert.ok(touchedUnitsForOps(before,[op]).includes('layer:g:mask'))
  assert.ok(!writtenUnitsForOps(before,[op]).includes('layer:g'))
  assert.match(planLayerMerge([photo, { ...group, visible:false }, b,c], null).error!, /可见/)
  assert.match(planLayerMerge([photo, { ...group, visible:false }, b,c], ['c']).error!, /可见/)
})

const doc: ImageDocument = {
  id: 'doc', type_key: 'layered_image', title: '调整', revision: '1', content_revision_id: 'rev1',
  unit_revs: { layers: '1', canvas: '1', 'layer:a': '1', 'layer:a:pixels': '1', 'layer:c': '1', 'layer:c:mask': '1' },
  created_at: '', updated_at: '', trashed_at: null, image,
}
function sessionFor(command: ImageSessionTransport['command'], options: {
  noDraft?: boolean
  server?: ImageDocument
  read?: () => Promise<PixelDraft | null>
  write?: (draft: PixelDraft) => Promise<void>
  online?: () => boolean
} = {}) {
  return new ImageSession({
    documentID: 'doc', accountID: 'a', tabSessionID: 'tab',
    clock: { now: Date.now, setTimeout: () => 0, clearTimeout() {}, online: options.online ?? (() => true) },
    transport: {
      readDocument: async () => structuredClone(options.server ?? doc),
      command,
      readRevisions: async () => ({ next_cursor: null, items: [] }),
      readRevision: async () => assert.fail('unexpected read'),
      batchGetManifests: async () => ({}),
    },
    publishRaster: async (raster) => ({ id: 'uploaded-' + raster.manifest.pixel_format, manifest: raster.manifest }),
    draftStore: options.noDraft ? undefined : { read: options.read ?? (async () => null), write: async (_, draft) => options.write?.(draft) },
  })
}
async function waitFor(predicate: () => boolean) {
  for (let i = 0; i < 60; i++) {
    if (predicate()) return
    await new Promise<void>((resolve) => setImmediate(resolve))
  }
  assert.fail('session stalled')
}
const receipt = (revision: number, changed_units: string[], removed_units: string[] = []) => ({
  revision: String(revision), changed_units, removed_units, annotated_units: [], reset_required: false,
})
const maskOp: ImageOperation = { op: 'set_mask_pixels', id: 'c', manifest_root_id: 'new-mask' }

test('late mask ACK and consecutive adjustment gestures preserve distinct history and outbox steps', async () => {
  const gate = Promise.withResolvers<void>()
  const expected: unknown[] = []
  const session = sessionFor(async (_, _id, _date, payload) => {
    expected.push(payload.expected)
    await gate.promise
    return receipt(expected.length + 1, [expected.length === 1 ? 'layer:c:mask' : 'layer:c'])
  })
  await session.start()
  await session.commitOps({ label: '蒙版', ops: [maskOp] })
  await waitFor(() => expected.length === 1)
  for (const y of [20, 41, 41]) await session.commitOps({ label: '调色', ops: [edit(y)] })
  gate.resolve()
  await waitFor(() => !session.hasUnsaved)
  assert.deepEqual(expected, [
    { canvas: '1', 'layer:c': '1', 'layer:c:mask': '1' }, { 'layer:c': '1' }, { 'layer:c': '3' },
  ])
  for (const y of [20, 0]) {
    assert.ok((await session.undo()).applied)
    await waitFor(() => !session.hasUnsaved)
    assert.deepEqual(session.snapshot().projected!.layers[1], applyImageOps(image, [maskOp, edit(y)]).layers[1])
  }
  session.dispose()
})

test('合并保留的组蒙版在另一标签页变化后不能重做旧像素', async () => {
  const server = structuredClone(doc)
  const group: ImageLayer = { ...photo, id: 'g', kind: 'group', mask: tune.mask }
  server.image.layers = [group, { ...photo, parent_id: 'g' }, { ...tune, parent_id: 'g' },
    { ...photo, parent_id: 'g', id: 'hidden', order: 1, visible: false }]
  Object.assign(server.unit_revs, { 'layer:g': '1', 'layer:g:mask': '1', 'layer:hidden': '1', 'layer:hidden:pixels': '1' })
  const removed = ['layer:a', 'layer:a:pixels', 'layer:c', 'layer:c:mask']
  const added = ['layer:m', 'layer:m:pixels']
  let count = 0
  const session = sessionFor(async (_, _id, _date, body) => {
    server.revision = server.unit_revs.layers = String(++count + 1)
    if (count === 1) {
      assert.equal(body.expected?.['layer:g:mask'], '1')
      return receipt(2, ['layers', ...added], removed)
    }
    for (const u of removed) server.unit_revs[u] = '3'
    return receipt(3, ['layers', ...removed], added)
  }, { server })
  await session.start()
  await session.commitOps({ label: '合并可见图层', ops: [{ op: 'merge_layers', ids: ['a', 'c'], layer: { ...photo, id: 'm', order: 1 } }] })
  await waitFor(() => !session.hasUnsaved)
  assert.equal((await session.undo()).applied, true)
  await waitFor(() => !session.hasUnsaved)
  server.revision = server.unit_revs['layer:g:mask'] = '4'
  await session.start()
  assert.equal((await session.redo()).skipped, true)
  assert.equal(count, 2)
  session.dispose()
})

test('redo cannot raise an old selection or duplicate read dependency to the current revision', async () => {
  for (const changed of ['canvas', 'layer:c', 'layer:c:mask']) {
    const server = structuredClone(doc)
    let count = 0
    const units = ['layer:d', 'layer:d:mask']
    const session = sessionFor(async () => {
      server.revision = server.unit_revs.layers = String(++count + 1)
      return count === 1 ? receipt(2, ['layers', ...units]) : receipt(3, ['layers'], units)
    }, { server })
    await session.start()
    const op = changed === 'canvas' ? insertLayer(image.layers, tune, { ...tune, id: 'd' }) : duplicate
    await session.commitOps({ label: '建层', ops: [op] })
    await waitFor(() => !session.hasUnsaved)
    assert.equal((await session.undo()).applied, true)
    await waitFor(() => !session.hasUnsaved)
    server.revision = server.unit_revs[changed] = '4'
    await session.start()
    assert.equal((await session.redo()).skipped, true)
    assert.equal(count, 2)
    session.dispose()
  }
})

test('adjustment mask conflicts require an isolated checkpoint, unchanged canvas and full clipping context', async () => {
  for (const problem of ['none', 'canvas', 'disk']) {
    const server = structuredClone(doc)
    server.image.layers[1]!.clipped = true
    let attempts = 0, checkpointed = false
    const session = sessionFor(async (_, _id, _date, payload) => {
      if (++attempts === 1) {
        server.revision = server.unit_revs[problem === 'canvas' ? 'canvas' : 'layer:c:mask'] = '2'
        throw new ApiError(409, 'creative_document_conflict', '冲突')
      }
      assert.ok(checkpointed)
      assert.deepEqual(payload.expected, { canvas: '1', layers: '1' })
      const [op] = payload.operations as ImageOperation[]
      assert.ok(op?.op === 'add_layers')
      const [group, base, adjustment] = op.layers
      assert.ok(group?.kind === 'group' && !group.visible && group.blend_mode === 'normal')
      assert.equal(base?.parent_id, group.id)
      assert.ok(adjustment?.parent_id === group.id && adjustment.clipped)
      assert.equal(adjustment.mask?.manifest_root_id, 'new-mask')
      return receipt(3, ['layers'])
    }, { server, async write(draft) {
      if (!draft.commands[0]?.conflictCopy) return
      if (problem === 'disk') throw new Error('full')
      checkpointed = true
    } })
    await session.start()
    await session.commitOps({ label: '蒙版', ops: [maskOp] })
    if (problem === 'none') {
      await waitFor(() => !session.hasUnsaved)
      assert.equal(attempts, 2)
    } else {
      await waitFor(() => !!session.snapshot().localSave?.conflict)
      await assert.rejects(session.resolveLocalConflict('copy'), /画布|草稿|full/)
      assert.equal(attempts, 1)
      assert.equal(session.snapshot().projected!.layers[1]!.mask?.manifest_root_id, 'new-mask')
    }
    session.dispose()
  }
})

test('an old legacy-pixel request reuses its frozen identity, then blocks on 426 without a canvas baseline', async () => {
  const ops: ImageOperation[] = [{ op: 'set_layer_pixels', id: 'a', pixel_bounds: photo.pixel_bounds, manifest_root_id: 'ours' }]
  const draft: PixelDraft = { commands: [{
    operationID: 'old', createdAt: 't', label: '旧稿', ops, wireOps: ops, expected: { 'layer:a:pixels': '1' },
    state: 'pending', local: true, beforeState: { ...image, layers: [photo] }, isPixel: true,
  }], rasters: new Map() }
  let count = 0
  const session = sessionFor(async (_, id, date, payload) => {
    count++
    assert.equal(id, 'old')
    assert.equal(date, 't')
    assert.deepEqual(payload, { operations: ops, expected: draft.commands[0]!.expected })
    throw new ApiError(426, 'image_reader_upgrade', '升级')
  }, { read: async () => structuredClone(draft) })
  await session.start()
  await waitFor(() => !!session.snapshot().localSave?.error)
  session.retryLocal()
  session.networkChanged()
  await new Promise<void>((resolve) => setImmediate(resolve))
  assert.equal(count, 1)
  assert.ok(session.snapshot().localSave?.conflict)
  session.dispose()
})

function mockDraftFiles(t: import('node:test').TestContext) {
  const files = new Map<string, File>()
  const dir = {
    getDirectoryHandle: async () => dir,
    async *entries() { for (const key of files.keys()) yield [key, { kind: 'file' }] },
    async removeEntry(key: string) { files.delete(key) },
    getFileHandle: async (name: string) => ({
      getFile: async () => files.get(name),
      createWritable: async () => {
        let staged: File
        return {
          write: async (data: BlobPart) => { staged = new File([data], name) },
          close: async () => { files.set(name, staged) },
          abort: async () => {},
        }
      },
    }),
  }
  Object.defineProperty(navigator, 'storage', { configurable: true, value: { getDirectory: async () => dir } })
  t.after(() => { Reflect.deleteProperty(navigator, 'storage') })
  return files
}

test('v7 guards sparse masks and adjustment settings from legacy readers and future versions stay on disk', async (t) => {
  const files = mockDraftFiles(t)
  const store = pixelDraftStore('account', 'doc')
  const base = {
    bounds: { x: 0, y: 0, width: 514, height: 2 }, tile_edge: 512 as const, pixel_format: 'r8' as const,
    tiles: [{ tx: 0, ty: 0, tile_id: 'server-only' }],
  }
  const tile = { tx: 1, ty: 0, width: 2, height: 2, pixels: Uint8Array.of(1, 2, 3, 4) }
  const sparse = await patchRaster(base, [], [tile], [], [])
  const draft: PixelDraft = { commands: [{
    operationID: 'edit', createdAt: 't', label: '曲线', ops: [edit(50)],
    expected: { 'layer:c': '1' }, state: 'pending', local: true, beforeState: image, isPixel: false,
  }], rasters: new Map([['local-a', sparse]]) }
  await store.write('tab', draft)
  const index = JSON.parse(await files.get('pending.json')!.text())
  assert.equal(index.version, 7)
  const restored = await pixelDraftStore('account', 'doc').read('tab')
  assert.deepEqual(restored!.commands, draft.commands)
  assert.equal(restored!.rasters.get('local-a')!.manifest.tiles[1]!.tile_id, 'server-only')
  draft.commands[0]!.wireReader = 'paint-v1'
  await store.write('tab', draft)
  const paint = JSON.parse(await files.get('pending.json')!.text())
  assert.equal(paint.version, 10)
  assert.deepEqual((await store.read('tab'))!.commands, draft.commands)
  files.set('pending.json', new File([JSON.stringify({ ...paint, version: 9 })], 'pending.json'))
  await assert.rejects(store.read('tab'), /绘画图层/)
  draft.commands[0]!.wireReader = 'composite-v1'
  await store.write('tab', draft)
  const composite = JSON.parse(await files.get('pending.json')!.text())
  assert.equal(composite.version, 11)
  assert.deepEqual((await store.read('tab'))!.commands, draft.commands)
  draft.commands[0]!.beforeState = { ...image, composition: { version: 1, materials: {
    ref: { name: '仅在工程素材中', content_revision_id: 'ccrv_fixture', description: '不进笔迹日志' },
  } } }
  await store.write('tab', draft)
  assert.ok(!(await files.get('pending.json')!.text()).includes('仅在工程素材中'))
  const drawing = await store.read('tab')
  assert.equal(drawing?.commands[0]?.wireReader, 'composite-v1')
  assert.deepEqual(drawing?.commands[0]?.beforeState, image)
  files.set('pending.json', new File([JSON.stringify({ ...composite, version: 10 })], 'pending.json'))
  await assert.rejects(store.read('tab'), /工程素材/)
  const future = new File([JSON.stringify({ ...index, version: 12 })], 'pending.json')
  files.set('pending.json', future)
  await assert.rejects(store.read('tab'), /版本/)
  assert.equal(files.get('pending.json'), future)
})

test('offline adjustment reopening and an unknown ACK preserve the operation and the next gesture', async () => {
  let journal: PixelDraft | null = null
  const options = {
    async read() { return structuredClone(journal) },
    async write(draft: PixelDraft) { journal = structuredClone(draft) },
  }
  const saved = sessionFor(async () => assert.fail('offline'), { ...options, online: () => false })
  await saved.start()
  await saved.commitOps({ label: '一', operationID: 'first', ops: [edit(15)] })
  await saved.commitOps({ label: '二', operationID: 'second', ops: [edit(30)] })
  await waitFor(() => !saved.snapshot().localSave?.error && journal?.commands.length === 2)
  saved.dispose()
  let server = structuredClone(doc)
  let firstWire: unknown
  const lost = sessionFor(async (_, id, date, body) => {
    firstWire = structuredClone({ id, date, body })
    server = { ...server, image: applyImageOps(image, [edit(15)]), revision: '2',
      unit_revs: { ...server.unit_revs, 'layer:c': '2' } }
    throw new TypeError('offline')
  }, options)
  await lost.start()
  await waitFor(() => !!firstWire && !!journal?.commands[0]?.wireOps)
  lost.dispose()
  const sent: string[] = []
  const reopened = sessionFor(async (_, id, date, body) => {
    sent.push(id)
    if (id === 'first') {
      assert.deepEqual({ id, date, body }, firstWire)
      return receipt(2, ['layer:c'])
    }
    assert.deepEqual(body.expected, { 'layer:c': '2' })
    return receipt(3, ['layer:c'])
  }, { ...options, server })
  await reopened.start()
  await waitFor(() => !reopened.hasUnsaved)
  assert.deepEqual(sent, ['first', 'second'])
  assert.deepEqual(reopened.snapshot().projected!.layers[1]!.adjustment, applyImageOps(image, [edit(30)]).layers[1]!.adjustment)
  reopened.dispose()
})

test('a gap ACK disclosing a deleted adjustment never erases a later local candidate or replays it into the remote tree', async () => {
  const server = structuredClone(doc)
  const gate = Promise.withResolvers<void>()
  let count = 0
  const session = sessionFor(async () => {
    if (++count !== 1) throw new ApiError(400, 'validation_failed', '目标已删除')
    await gate.promise
    server.revision = '4'
    server.unit_revs.layers = '4'
    delete server.unit_revs['layer:c']
    delete server.unit_revs['layer:c:mask']
    server.image.layers.pop()
    return receipt(3, ['layer:c'])
  }, { server })
  await session.start()
  await session.commitOps({ label: '一', ops: [edit(16)] })
  await waitFor(() => count === 1)
  await session.commitOps({ label: '二', ops: [edit(70)] })
  gate.resolve()
  await waitFor(() => !!session.snapshot().localSave?.conflict)
  assert.equal(count, 1)
  assert.deepEqual(session.snapshot().projected!.layers[1]!.adjustment, applyImageOps(image, [edit(70)]).layers[1]!.adjustment)
  session.dispose()
})

test('undoing a merge recreates a masked adjustment with its frozen canvas expectation', async () => {
  const server = structuredClone(doc)
  const requests: unknown[] = []
  const session = sessionFor(async (_, _id, _date, body) => {
    requests.push(body)
    if (requests.length === 1) {
      return receipt(2, ['layers', 'layer:m', 'layer:m:pixels'], ['layer:c', 'layer:c:mask', 'layer:a', 'layer:a:pixels'])
    }
    return receipt(3, ['layers', 'layer:c', 'layer:c:mask', 'layer:a', 'layer:a:pixels'], ['layer:m', 'layer:m:pixels'])
  }, { server })
  await session.start()
  await session.commitOps({ label: '合并', ops: [{ op: 'merge_layers', ids: ['a', 'c'], layer: { ...photo, id: 'm' } }] })
  await waitFor(() => !session.hasUnsaved)
  assert.equal((await session.undo()).applied, true)
  await waitFor(() => !session.hasUnsaved)
  assert.deepEqual(requests[1], {
    history_source_revision: '2',
    expected: { layers: '2', canvas: '1', 'layer:m': '2', 'layer:m:pixels': '2' },
    operations: [{ op: 'restore_units', from_revision: '1', units: ['layers'] }],
  })
  session.dispose()
})

test('copying a source edited earlier in the same command is refused before projection', () => {
  assert.throws(() => applyImageOps(image, [edit(120), duplicate]), /复制/)
  assert.throws(() => applyImageOps(image, [maskOp, duplicate]), /复制/)
})

test('a missing adjustment unit triggers a full read instead of moving the revision past stale settings', async () => {
  let reads = 0
  const server = { ...doc, revision: '2', image: applyImageOps(image, [edit(90)]),
    unit_revs: { ...doc.unit_revs, 'layer:c': '2' } }
  const item = {
    revision: '2', title: doc.title, actor_kind: 'photographer' as const, run_id: null, restored_from: null,
    changed_units: ['layer:c'], annotated_units: [], removed_units: [], created_at: '',
  }
  const session = new ImageSession({
    documentID: 'doc', accountID: 'a', tabSessionID: 'tab',
    clock: { now: Date.now, setTimeout: () => 0, clearTimeout() {}, online: () => true },
    transport: {
      readDocument: async () => structuredClone(reads++ ? server : doc),
      command: async () => assert.fail('read-only'),
      readRevisions: async () => ({ next_cursor: null, items: [item] }),
      readRevision: async () => ({ ...item, unit_revs: server.unit_revs, view: { image_units: {} } }),
      batchGetManifests: async () => ({}),
    },
  })
  await session.start()
  assert.equal(await session.syncFromServer(), 'full')
  assert.deepEqual(session.snapshot().projected, server.image)
  assert.equal(reads, 2)
  session.dispose()
})

for (const change of ['add mask', 'mask pixels', 'mask properties', 'layer properties']) {
  test('gap ACK deleting an adjustment preserves the local copy including ' + change, async () => {
    const server = structuredClone(doc)
    if (change === 'add mask') {
      delete server.unit_revs['layer:c:mask']
      delete server.image.layers[1]!.mask
    }
    const gate = Promise.withResolvers<void>()
    const requests: ImageOperation[] = []
    const journal: PixelDraft[] = []
    const session = sessionFor(async (_, _id, _date, body) => {
      const op = body.operations[0] as ImageOperation
      requests.push(op)
      if (requests.length === 1) {
        await gate.promise
        server.unit_revs['layer:a'] = '3'
        server.image.layers[0]!.name = '底片已命名'
        server.revision = server.unit_revs.layers = '4'
        delete server.unit_revs['layer:c']
        delete server.unit_revs['layer:c:mask']
        server.image.layers.pop()
        return receipt(3, ['layer:a'])
      }
      if (op.op !== 'add_layers') throw new ApiError(400, 'validation_failed', '目标已删除')
      return receipt(5, ['layers'])
    }, { server, async write(draft) { journal.push(structuredClone(draft)) } })
    await session.start()
    await session.commitOps({ label: '改名', ops: [{ op: 'update_layers', layers: [{ id: 'a', name: '底片已命名' }] }] })
    session.flushPending()
    await waitFor(() => requests.length === 1)
    const pixels = Uint8Array.of(18, 20, 128, 241)
    const root = change === 'add mask' || change === 'mask pixels'
      ? await session.stageMask({ x: 0, y: 0, width: 2, height: 2 }, [{ tx: 0, ty: 0, width: 2, height: 2, pixels }])
      : undefined
    const second: ImageOperation = change === 'add mask'
      ? { op: 'set_layer_mask', id: 'c', mask: { ...tune.mask!, manifest_root_id: root } }
      : change === 'mask pixels' ? { op: 'set_mask_pixels', id: 'c', manifest_root_id: root! }
        : change === 'mask properties' ? { op: 'update_layers', layers: [{ id: 'c', mask_properties: { density: 0.25 } }] }
          : { op: 'update_layers', layers: [{ id: 'c', opacity: 0.41 }] }
    await session.commitOps({ label: change, ops: [second] })
    const accepted = structuredClone(session.snapshot().projected!.layers[1]!)
    session.flushPending()
    gate.resolve()
    await waitFor(() => !!session.snapshot().localSave?.error)
    assert.ok(session.snapshot().localSave?.conflict)
    const projected = session.snapshot().projected!.layers[1]
    await session.resolveLocalConflict('copy')
    await waitFor(() => !session.hasUnsaved)
    const op = requests.at(-1)!
    assert.ok(op.op === 'add_layers')
    const [group, copyPhoto, copied] = op.layers
    assert.ok(copied, 'manual recovery must not discard the missing adjustment')
    assert.deepEqual(projected, accepted)
    assert.equal(requests.length, 2, 'never send a stale command for the deleted adjustment')
    assert.equal(group?.visible, false)
    assert.equal(group?.blend_mode, 'normal')
    assert.equal(copyPhoto?.parent_id, group?.id)
    assert.equal(copyPhoto?.name, '底片已命名')
    assert.equal(copied.parent_id, group?.id)
    assert.deepEqual(copied.adjustment, accepted.adjustment)
    assert.equal(copied.opacity, accepted.opacity)
    assert.equal(copied.mask?.density, accepted.mask?.density)
    assert.equal(copied.mask?.manifest_root_id, root ? 'uploaded-r8' : 'mask')
    if (root) {
      const copyJournal = journal.find((draft) => draft.commands[0]?.conflictCopy)
      assert.deepEqual(copyJournal?.rasters.get(root)?.tiles[0]?.block.pixels, pixels)
    }
    session.dispose()
  })
}

test('400 before the revision check preserves the local merged result when another tab hid its input', async () => {
  for (const changed of [true, false]) {
    const server = structuredClone(doc)
    const requests: ImageOperation[] = []
    const session = sessionFor(async (_, _id, _date, body) => {
      const op = body.operations[0] as ImageOperation
      requests.push(op)
      if (op.op === 'merge_layers') {
        if (changed) {
          server.image.layers[1]!.visible = false
          server.revision = server.unit_revs['layer:c'] = '2'
        }
        throw new ApiError(400, 'validation_failed', '合并的图层不可见')
      }
      return receipt(3, ['layers'])
    }, { server })
    await session.start()
    const merged = { ...photo, id: 'm', name: '已合并', manifest_root_id: 'merged-result' }
    await session.commitOps({ label: '合并', ops: [{ op: 'merge_layers', ids: ['a', 'c'], layer: merged }] })
    await waitFor(() => !!session.snapshot().localSave?.error)
    assert.equal(session.snapshot().localSave?.conflict, changed)
    assert.equal(session.snapshot().projected!.layers[0]!.manifest_root_id, merged.manifest_root_id)
    assert.equal(requests.length, 1)
    if (changed) {
      await session.resolveLocalConflict('copy')
      await waitFor(() => !session.hasUnsaved)
      const saved = requests[1]
      assert.ok(saved?.op === 'add_layers')
      assert.equal(saved.layers[0]?.visible, false)
      assert.equal(saved.layers[1]?.manifest_root_id, merged.manifest_root_id)
    }
    session.dispose()
  }
})

test('layer and UTF-8 snapshot limits reject the edit before it can consume a selection or enter history', async () => {
  for (const limit of ['layers', 'bytes']) {
    const server = structuredClone(doc)
    const count = limit === 'layers' ? 512 : 320
    server.image.layers = Array.from({ length: count }, (_, order) => ({ ...photo, id: 'layer' + order, order }))
    const session = sessionFor(async () => assert.fail('must not submit'), { server })
    await session.start()
    const layers = Array.from({ length: limit === 'layers' ? 1 : 180 }, (_, i) => ({
      ...tune, id: 'tune' + i, order: count + i, name: '人'.repeat(200),
      adjustment: defaultAdjustment('curves'),
    }))
    if (limit === 'bytes') {
      for (const l of layers) {
        for (const channel of Object.values(l.adjustment.settings)) {
          channel.splice(1, 0, ...Array.from({ length: 14 }, (_, i): [number, number] => [100 + i, 130]))
        }
      }
      for (const l of server.image.layers) l.name = '人'.repeat(200)
      await session.start()
    }
    await assert.rejects(session.commitOps({ label: '新建调整', ops: [{ op: 'add_layers', layers }] }),
      limit === 'layers' ? /512 层/ : /512 KiB/)
    assert.equal(session.snapshot().projected!.layers.length, count)
    assert.equal(session.hasUnsaved, false)
    assert.equal(session.historyCursor(), null)
    session.dispose()
  }
})

test('frozen pre-I4 requests use their original reader, then upgrade only after 426 with a verified baseline', async (t) => {
  const previous = globalThis.fetch
  setAuthenticated({ access_token: 'local', token_type: 'Bearer', expires_in: 600 }, {
    id: 'a', email: 'local@example.invalid', created_at: '2026-01-01T00:00:00Z', timezone: 'Asia/Shanghai',
  })
  t.after(() => { globalThis.fetch = previous; setAnonymous() })
  const command: ImageSessionTransport['command'] = (...args) => commandImageDocument('a', ...args)
  const ops: ImageOperation[] = [{ op: 'update_layers', layers: [{ id: 'a', name: '旧稿修改' }] }]
  const requests: { url: string; body: unknown; key: string | null }[] = []
  const url = '/api/v1/creative/documents/doc/commands?image_render='
  const old: PixelDraft = { commands: [{
    operationID: 'frozen', createdAt: 't', label: '旧稿', ops, wireOps: ops,
    expected: { 'layer:a': '1' }, state: 'pending', local: true, beforeState: { ...image, layers: [photo] }, isPixel: false,
  }], rasters: new Map() }
  for (const mode of ['plain', 'materials', 'changed']) {
    const changed = mode === 'changed'
    requests.length = 0
    const server = structuredClone(doc)
    if (mode === 'materials') {
      server.revision = server.unit_revs['cg:materials'] = '2'
      server.image.composition = { version: 1, materials: {} }
    }
    globalThis.fetch = async (input, init) => {
      requests.push({ url: String(input), body: init?.body, key: new Headers(init?.headers).get('Idempotency-Key') })
      if (requests.length === 1) {
        if (changed) server.revision = server.unit_revs['layer:a'] = '2'
        return Response.json({ error: { code: 'image_reader_upgrade', message: '升级' } }, { status: 426 })
      }
      return Response.json(receipt(2, ['layer:a']))
    }
    const session = sessionFor(command, { server, read: async () => structuredClone(old) })
    await session.start()
    await waitFor(() => !session.hasUnsaved || !!session.snapshot().localSave?.error)
    assert.equal(requests[0]!.url, url + 'masks-v1')
    assert.equal(requests[0]!.key, 'frozen')
    assert.equal(requests.length, changed ? 1 : 2)
    if (changed) assert.ok(session.snapshot().localSave?.conflict)
    else assert.deepEqual(requests[1], { ...requests[0], url: url + (mode === 'materials' ? 'composite-v1' : 'paint-v1') })
    session.dispose()
  }
  requests.length = 0
  globalThis.fetch = async (input, init) => {
    requests.push({ url: String(input), body: init?.body, key: new Headers(init?.headers).get('Idempotency-Key') })
    return Response.json(receipt(2, ['layer:a']))
  }
  const legacy: ImageOperation[] = [{ op: 'set_layer_pixels', id: 'a', pixel_bounds: photo.pixel_bounds, manifest_root_id: 'old' }]
  await commandImageDocument('a', 'doc', 'legacy', 't', { operations: legacy, expected: { 'layer:a:pixels': '1' } })
  assert.equal(requests[0]!.url, url + 'affine-v1')
  const plain = structuredClone(doc)
  plain.image.layers.pop()
  const frozen: PixelDraft[] = []
  const current = sessionFor(command, { server: plain, async write(draft) {
    if (draft.commands[0]?.wireOps) frozen.push(draft)
  } })
  await current.start()
  await current.commitOps({ label: '新稿改名', ops })
  current.flushPending()
  await waitFor(() => !current.hasUnsaved)
  assert.equal(requests[1]!.url, url + 'paint-v1')
  assert.ok(frozen.length)
  current.dispose()
  const resumed = sessionFor(command, { server: plain, read: async () => structuredClone(frozen[0]!) })
  await resumed.start()
  await waitFor(() => !resumed.hasUnsaved)
  assert.deepEqual(requests[2], requests[1])
  resumed.dispose()
})

function plainDocument() {
  const server = structuredClone(doc)
  server.image.layers.pop()
  delete server.unit_revs['layer:c']
  delete server.unit_revs['layer:c:mask']
  return server
}

const rename: ImageOperation = { op: 'update_layers', layers: [{ id: 'a', name: '本机' }] }
const addCurve: ImageOperation = { op: 'add_layers', layers: [
  { ...tune, mask: { enabled: true, density: 1, feather: 0, default_fill: 'white' } },
] }

for (const noDraft of [false, true]) {
  test('gap ACK with a new remote clipped adjustment stops the queued base deletion, draft=' + !noDraft, async () => {
    const server = plainDocument()
    server.image.layers.push({ ...photo, id: 'b', order: 1 })
    server.unit_revs['layer:b'] = server.unit_revs['layer:b:pixels'] = '1'
    const gate = Promise.withResolvers<void>()
    let sends = 0
    const session = sessionFor(async () => {
      if (++sends > 1) throw new ApiError(400, 'validation_failed', '剪贴基底改变')
      await gate.promise
      server.image.layers[0]!.name = '本机'
      server.image.layers.push({ ...tune, clipped: true })
      server.unit_revs.layers = server.unit_revs['layer:c'] = server.unit_revs['layer:c:mask'] = '2'
      server.revision = server.unit_revs['layer:a'] = '3'
      return receipt(3, ['layer:a'])
    }, { server, noDraft })
    await session.start()
    const first = session.commitOps({ label: '改名', ops: [rename] })
    session.flushPending()
    await waitFor(() => sends === 1)
    const second = session.commitOps({ label: '删除', ops: [{ op: 'remove_layers', ids: ['b'] }] })
    const stopped = noDraft ? assert.rejects(second, /图层/) : second
    gate.resolve()
    if (noDraft) assert.equal((await first)?.revision, '3')
    else {
      await first
      await waitFor(() => !!session.snapshot().localSave?.conflict)
      assert.deepEqual(session.snapshot().projected!.layers.map(l => l.id), ['a'])
      await session.resolveLocalConflict('discard')
    }
    await stopped
    assert.equal(sends, 1)
    assert.deepEqual(session.snapshot().projected, server.image)
    assert.equal(session.snapshot().pendingCount, 0)
    session.dispose()
  })
}

test('a pending online edit settles before a later local branch enters conflict recovery', async () => {
  const server = plainDocument()
  server.image.layers.push({ ...photo, id: 'b', order: 1 })
  server.unit_revs['layer:b'] = server.unit_revs['layer:b:pixels'] = '1'
  const gate = Promise.withResolvers<void>()
  let sends = 0
  const session = sessionFor(async () => {
    if (++sends === 1) {
      await gate.promise
      server.image.layers.push({ ...tune, clipped: true })
      server.unit_revs.layers = server.unit_revs['layer:c'] = server.unit_revs['layer:c:mask'] = '2'
      server.revision = server.unit_revs['layer:a'] = '3'
      server.image.layers[0]!.name = '本机'
      return receipt(3, ['layer:a'])
    }
    if (sends > 2) throw new ApiError(400, 'validation_failed', '剪贴基底改变')
    return receipt(4, ['layer:b'])
  }, { server, noDraft: true })
  await session.start()
  const first = session.commitOps({ label: '改名', ops: [rename] })
  const other = session.commitOps({ label: '不透明度', ops: [{ op: 'update_layers', layers: [{ id: 'b', opacity: 0.7 }] }] })
  await session.commitOps({ label: '删除', localEdit: true, ops: [{ op: 'remove_layers', ids: ['b'] }] })
  gate.resolve()
  assert.equal((await first)?.revision, '3')
  await waitFor(() => sends === 2)
  assert.equal((await other)?.revision, '4')
  assert.ok(session.snapshot().localSave?.conflict)
  assert.equal(session.snapshot().pendingCount, 1)
  assert.deepEqual(session.snapshot().projected!.layers.map(l => l.id), ['a'])
  session.dispose()
})

test('conflict copy preserves an adjustment added after a plain edit only on the original canvas', async () => {
  for (const moved of [false, true]) {
    const server = plainDocument()
    const gate = Promise.withResolvers<void>()
    const sent: ImageOperation[] = []
    const session = sessionFor(async (_, _id, _date, payload) => {
      sent.push(payload.operations[0] as ImageOperation)
      if (sent.length === 1) {
        await gate.promise
        server.image.layers[0]!.name = '云端'
        server.revision = server.unit_revs['layer:a'] = '2'
        if (moved) server.unit_revs.canvas = '2'
        throw new ApiError(409, 'creative_document_conflict', '冲突')
      }
      assert.deepEqual(payload.expected, { canvas: '1', layers: '1' })
      return receipt(3, ['layers'])
    }, { server })
    await session.start()
    await session.commitOps({ label: '改名', ops: [rename] })
    session.flushPending()
    await waitFor(() => sent.length === 1)
    await session.commitOps({ label: '新建曲线', ops: [addCurve] })
    gate.resolve()
    await waitFor(() => !!session.snapshot().localSave?.conflict)
    if (moved) {
      await assert.rejects(session.resolveLocalConflict('copy'), /画布/)
      assert.equal(sent.length, 1)
      assert.ok(session.snapshot().localSave?.conflict)
    } else {
      await session.resolveLocalConflict('copy')
      await waitFor(() => !session.hasUnsaved)
      const op = sent[1]
      assert.ok(op?.op === 'add_layers')
      const [group, pixel, adjustment] = op.layers
      assert.equal(group?.visible, false)
      assert.equal(group?.blend_mode, 'normal')
      assert.equal(pixel?.name, '本机')
      assert.equal(adjustment?.parent_id, group?.id)
      assert.deepEqual(adjustment?.adjustment, tune.adjustment)
    }
    session.dispose()
  }
})

test('older mixed queues can only copy with a consistent frozen canvas version', async () => {
  for (const version of ['1', undefined, '2']) {
    const server = plainDocument()
    const pending = { createdAt: 't', local: true, isPixel: false, state: 'pending' as const }
    const original: PixelDraft = {
      rasters: new Map(),
      commands: [
        { ...pending, operationID: 'one', label: '改名', beforeState: server.image, expected: { 'layer:a': '1' },
          versionConflict: true, ops: [rename] },
        { ...pending, operationID: 'two', label: '曲线', beforeState: applyImageOps(server.image, [rename]),
          expected: { layers: '1', ...(version && { canvas: version }) }, ops: [addCurve] },
      ],
    }
    let sends = 0
    const session = sessionFor(async () => {
      sends++
      return receipt(2, ['layers'])
    }, { server, read: async () => structuredClone(original) })
    await session.start()
    if (version === '1') {
      await session.resolveLocalConflict('copy')
      await waitFor(() => !session.hasUnsaved)
      assert.equal(sends, 1)
    } else {
      await assert.rejects(session.resolveLocalConflict('copy'), /画布/)
      assert.equal(sends, 0)
      assert.ok(session.snapshot().localSave?.conflict)
    }
    session.dispose()
  }
})

test('offline append and v7 reopen preserve each frozen request reader, including previously mixed journals', async t => {
  const files = mockDraftFiles(t)
  for (const legacy of [false, true]) {
    const server = plainDocument()
    const ops: ImageOperation[] = legacy ? [{ op: 'set_layer_pixels', id: 'a', pixel_bounds: photo.pixel_bounds, manifest_root_id: 'old' }] : [rename]
    const frozen = { operationID: 'old', createdAt: 't', label: '旧稿', ops, wireOps: ops,
      expected: { [legacy ? 'layer:a:pixels' : 'layer:a']: '1' }, local: true, state: 'pending',
      beforeState: server.image, isPixel: legacy }
    const put = (index: unknown) => files.set('pending.json', new File([JSON.stringify(index)], 'pending.json'))
    put({ version: legacy ? 4 : 6, commands: [frozen], assets: {}, bytes: 0, token: 'old' })
    const store = pixelDraftStore('a', 'doc')
    const session = sessionFor(async () => assert.fail('offline'), {
      server, read: () => store.read('tab'), online: () => false, write: draft => store.write('tab', draft),
    })
    await session.start()
    await session.commitOps({ label: '新建曲线', ops: [addCurve] })
    await waitFor(() => !!session.snapshot().localSave?.durable)
    session.dispose()
    const index = JSON.parse(await files.get('pending.json')!.text())
    const expected = legacy ? 'affine-v1' : 'masks-v1'
    assert.equal(index.version, 7)
    assert.equal(index.commands[0].wireReader, expected)
    delete index.commands[0].wireReader
    put(index)
    const restored = await pixelDraftStore('a', 'doc').read('tab')
    assert.equal(restored!.commands[0]!.wireReader, expected)
    assert.equal(restored!.commands[0]!.operationID, 'old')
    assert.deepEqual(restored!.commands[0]!.wireOps, ops)
    assert.equal(restored!.commands[1]!.wireReader, undefined)
  }
})


test('图层定位优先选同组下邻、上邻和父组，删除整组时沿父级回退', () => {
  const group: ImageLayer = { ...photo, kind: 'group', id: 'g', order: 1 }
  const low = { ...photo, id: 'b', parent_id: 'g' }
  const mid = { ...tune, parent_id: 'g' }
  const high = { ...low, id: 'd', order: 3 }
  const before = [photo, group, mid, high, low, { ...photo, id: 'top', order: 9 }]
  const without = (...ids: string[]) => before.filter(l => !ids.includes(l.id))
  const current = singleLayer(mid.id, true)
  assert.equal(reconcileFocus(current, without('c'), before).id, 'b')
  assert.equal(reconcileFocus(current, without('c', 'b'), before).id, 'd')
  assert.equal(reconcileFocus(current, without('c', 'b', 'd'), before).id, 'g')
  assert.equal(reconcileFocus(current, without('c', 'b', 'd', 'g'), before).id, 'a')
  assert.equal(reconcileFocus(current, before, before), current)
  assert.deepEqual(reconcileFocus(current, [], before), singleLayer(null))
})

test('合并按实际历史项恢复多选，手动改选和蒙版目标不被覆盖', () => {
  const history = new LayerFocusHistory(100)
  const top = { ...photo, id: 'top', order: 9 }
  const merged = { ...photo, id: 'merged' }
  const before = [photo, tune, top]
  const after = [merged, top]
  const current = { id: 'c', ids: ['a', 'c'], mask: false }
  const op: ImageOperation = { op: 'merge_layers', ids: current.ids, layer: merged }
  const edit = { op, step: 'merge', before }
  const result = history.project(current, after, edit)
  assert.deepEqual(result, singleLayer('merged'))
  const undo = { ...edit, direction: 'undo' as const, before: after }
  assert.deepEqual(history.project(result, before, undo), current)
  const manual = singleLayer('top')
  assert.equal(history.project(manual, before, undo), manual)
  assert.equal(history.project(singleLayer('c', true), after, { ...edit, direction: 'redo' }).id, 'merged')
  const mask = singleLayer('c', true)
  const removal = { step: 'mask', before, op: { op: 'set_layer_mask' as const, id: 'c', mask: null } }
  const stripped = applyImageOps({ ...image, layers: before }, [removal.op]).layers
  const plain = history.project(mask, stripped, removal)
  assert.equal(plain.mask, false)
  assert.equal(plain.ids, mask.ids)
  assert.deepEqual(history.project(plain, before, { ...removal, before: stripped, direction: 'undo' }), mask)
  assert.equal(history.project(manual, before, { ...removal, before: stripped, direction: 'undo' }), manual)
})

test('extended settings require a v8 journal, including when a later patch removes them', async t => {
  const files = mockDraftFiles(t)
  const store = pixelDraftStore('account','doc')
  const effect = defaultAdjustment('gradient_map')
  effect.settings.stops.splice(1,0,[65,0xff0000])
  const draft: PixelDraft = {
    commands: [{
      operationID: 'extended', createdAt: 't', label: '渐变映射', state: 'pending', local: true, isPixel:false,
      beforeState: { ...image, layers: [photo,{ ...tune,adjustment:effect }] },
      ops: [{ op:'remove_layers', ids:['c'] }], expected: { layers:'1' },
    }],
    rasters: new Map(),
  }
  await store.write('tab',draft)
  const index = JSON.parse(await files.get('pending.json')!.text())
  assert.equal(index.version,8)
  assert.deepEqual((await store.read('tab'))!.commands,draft.commands)
  files.set('pending.json',new File([JSON.stringify({ ...index,version:7 })],'pending.json'))
  await assert.rejects(store.read('tab'),/版本/)
})

function lookupLayer(order: number): ImageLayer {
  const adjustment = defaultAdjustment('color_lookup')
  adjustment.settings.cube = Array(4913).fill(0xffffff)
  return { ...photo, id: 'lut' + order, order, kind: 'adjustment', adjustment }
}

test('large LUTs hit the byte limit before enqueue, duplicate or conflict copy, even under 128 layers', async () => {
  const server = plainDocument()
  server.image.layers.push(...Array.from({ length: 11 }, (_,i) => lookupLayer(i+1)))
  const session = sessionFor(async () => assert.fail('unexpected request'), { server })
  await session.start()
  const layers = server.image.layers
  for (const op of [
    insertLayer(layers, layers.at(-1)!,lookupLayer(12),true),
    insertLayer(layers, layers.at(-1)!,lookupLayer(12)),
  ]) {
    await assert.rejects(session.commitOps({ label: '颜色查找',ops: [op] }), /512 KiB/)
    assert.equal(session.snapshot().pendingCount,0)
    assert.equal(session.historyCursor(),null)
  }
  session.dispose()
  server.image.layers.length = 8
  const conflict: PixelDraft = { rasters: new Map(), commands: [{
    operationID:'conflict', label:'改名', state:'pending', local:true, isPixel:false, versionConflict:true,
    createdAt:'t', beforeState:server.image, expected:{'layer:a':'1'}, copyCanvas:'1', ops:[rename],
  }] }
  const copy = sessionFor(async () => assert.fail('must not send'), {
    server, read: async () => structuredClone(conflict), write: async () => assert.fail('must not overwrite'),
  })
  await copy.start()
  await assert.rejects(copy.resolveLocalConflict('copy'),/512 KiB/)
  assert.equal(copy.snapshot().pendingCount,1)
  assert.ok(copy.snapshot().localSave?.conflict)
  copy.dispose()
})

test('413 recovery retires only rejected edits or a matching inverse, preserving unrelated work and refusing dependencies', async () => {
  for (const mode of ['independent','inverse','dependent','disk']) {
    const server = plainDocument()
    const first: ImageOperation = { op:'add_layers',layers:[lookupLayer(1)] }
    const second: ImageOperation = mode === 'inverse' ? { op:'remove_layers',ids:['lut1'] } :
      mode === 'dependent' ? { op:'update_layers',layers:[{ id:'lut1',name:'我的查找表' }] } : rename
    const pending = { createdAt:'t', state:'pending' as const, local:true, isPixel:false }
    let draft: PixelDraft = { rasters:new Map(),commands:[
      { ...pending,operationID:'big',label:'颜色查找',wireOps:[first],wireReader:'adjustments-v2',ops:[first],
        beforeState:server.image,expected:{layers:'1',canvas:'1'} },
      { ...pending,operationID:'next',label:'后续编辑',ops:[second],
        beforeState:applyImageOps(server.image,[first]),expected:{'layer:a':'1'} },
    ] }
    const requests: string[] = []
    let diskError = false
    const session = sessionFor(async (_,id) => {
      requests.push(id)
      if (id === 'big') throw new ApiError(413,'creative_size_limit','文档超过大小上限')
      return receipt(2,['layer:a'])
    },{ server,read:async () => structuredClone(draft),write:async next => {
      if (diskError) throw new Error('磁盘已满')
      draft = structuredClone(next)
    } })
    await session.start()
    await waitFor(() => !!session.snapshot().localSave?.sizeRejected && !!draft.commands[0]?.sizeRejected)
    session.retryLocal()
    assert.deepEqual(requests,['big'])
    diskError = mode === 'disk'
    if (mode === 'dependent' || diskError) {
      await assert.rejects(session.resolveLocalConflict('undo-size'), /依赖|磁盘/)
      assert.equal(session.snapshot().pendingCount,2)
      assert.equal(draft.commands.length,2)
      assert.deepEqual(requests,['big'])
    } else {
      await session.resolveLocalConflict('undo-size')
      await waitFor(() => !session.hasUnsaved)
      assert.deepEqual(requests,mode === 'inverse' ? ['big'] : ['big','next'])
      assert.equal(session.snapshot().projected!.layers.length,1)
      if (mode === 'independent') assert.equal(session.snapshot().projected!.layers[0]!.name,'本机')
    }
    session.dispose()
  }
})
