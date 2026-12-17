import assert from 'node:assert/strict'
import test from 'node:test'
import { ApiError } from '../src/api/transport.ts'
import type { ImageDocument, ImageLayer, ImageMask, ImageState } from '../src/creative-image/api.ts'
import { applyImageOps, applyUnitViewPatch, touchedUnitsForOps, type ImageOperation } from '../src/creative-image/state/apply.ts'
import { resolveImportTiles } from '../src/creative-image/state/importTiles.ts'
import { localRaster, patchRaster, mapPixelRoots, readBlock, trimPixelCache, type PixelDraft, type LocalPublisher } from '../src/creative-image/state/localPixels.ts'
import { pixelDraftStore } from '../src/creative-image/state/pixelDraft.ts'
import { ImageSession, sessionForImage, warmImageSnapshot, type ImageSessionTransport } from '../src/creative-image/state/session.ts'
import { buildInverseOps } from '../src/creative-image/state/undo.ts'
import { decodeLti1Sync, encodeLti1Sync } from '../src/creative-image/workers/lti1.ts'

const bounds = { x: 0, y: 0, width: 2, height: 2 }
const r8 = { tx: 0, ty: 0, width: 2, height: 2, pixels: Uint8Array.of(0, 32, 128, 255) }
const mask: ImageMask = { default_fill: 'black', enabled: true, density: 1, feather: 0 }
const photo: ImageLayer = {
  id: 'photo', kind: 'pixel', name: '底片', order: 0, parent_id: null, visible: true,
  color_tag: 'none', blend_mode: 'normal', opacity: 1, fill_opacity: 1, locked_all: false,
  locked_position: false, offset_x: 10, offset_y: -2, pixel_bounds: bounds, manifest_root_id: 'pix',
  mask: { ...mask, manifest_root_id: 'before-mask' },
}
const canvas: ImageState['canvas'] = { width: 256, height: 256, ppi: 72, color_space: 'srgb8' }
const image: ImageState = { schema_version: 1, canvas, layers: [photo] }
const maskPixels = (root: string): ImageOperation => ({ op: 'set_mask_pixels', id: 'photo', manifest_root_id: root })
const setMask = (value: ImageMask | null): ImageOperation => ({ op: 'set_layer_mask', id: 'photo', mask: value })
const documentBase: ImageDocument = {
  id: 'doc', type_key: 'layered_image', title: '文档', revision: '1', content_revision_id: 'rev1',
  unit_revs: { layers: '1', canvas: '1', 'layer:photo': '1', 'layer:photo:pixels': '1', 'layer:photo:mask': '1' },
  created_at: '', updated_at: '', trashed_at: null, image,
}

test('R8 and RGBA with identical bytes do not alias, only R8 misses upload, and no source fallback', async () => {
  const rgba = await localRaster({ ...bounds, width: 1, height: 1 }, [{ ...r8, width: 1, height: 1 }], 512, [])
  const a = await localRaster(bounds, [r8], 512, [rgba], 'r8')
  const duplicate = await localRaster(bounds, [r8], 512, [a], 'r8')
  assert.equal(a.tiles[0]!.block.hash, rgba.tiles[0]!.block.hash)
  assert.notEqual(a.tiles[0]!.block, rgba.tiles[0]!.block)
  assert.equal(a.tiles[0]!.block, duplicate.tiles[0]!.block)
  assert.equal(a.tiles[0]!.format, 'r8')
  assert.deepEqual(trimPixelCache([a, duplicate, rgba], 100), { logical: 12, unique: 8, resident: 8, limit: 100 })
  a.source = { blob: new Blob([r8.pixels], { type: 'image/png' }), revision: 'source' }
  const slots = await resolveImportTiles(a, {
    pool: { workerCount: 1, async compressTile(bytes, width, height, format) {
      assert.equal(format, 'r8')
      return encodeLti1Sync(bytes, width, height, format)
    } },
    async lookup(items) {
      assert.deepEqual(items, [{ pixel_format: 'r8', tile_hash: a.tiles[0]!.block.hash, width: 2, height: 2 }])
      return { items: [{ status: 'missing' }], source_formats: ['image/png'] }
    },
    importSource: async () => assert.fail('mask never imports original image'),
    async upload(tiles) {
      assert.equal(tiles[0]!.format, 'r8')
      assert.deepEqual(decodeLti1Sync(tiles[0]!.wire).pixels, r8.pixels)
      return ['server-mask-tile']
    },
    check() {}, status() {},
  })
  assert.deepEqual(slots, [{ tx: 0, ty: 0, tile_id: 'server-mask-tile' }])
  assert.deepEqual(mapPixelRoots([maskPixels('local-a')], () => 'ready'), [maskPixels('ready')])
})

test('default mask, property patch, face-only write, clipping and removal have distinct effects', () => {
  const group = { ...photo, id: 'group', order: 1, kind: 'group' as const, manifest_root_id: undefined }
  const initial = { ...image, layers: [photo, group], source_origin: undefined }
  const ops: ImageOperation[] = [
    { op: 'resize_canvas', canvas: { ...canvas, width: 100 }, shift_x: -15, shift_y: 3 },
    { op: 'set_layer_pixels', id: 'photo', manifest_root_id: 'after-pix', pixel_bounds: bounds },
    maskPixels('after-mask'),
  ]
  assert.deepEqual(touchedUnitsForOps(initial, ops), ['canvas', 'layer:group', 'layer:photo', 'layer:photo:mask', 'layer:photo:pixels'])
  const after = applyImageOps(initial, ops)
  assert.equal(after.layers[1]!.offset_x, -5)
  assert.equal(after.layers[0]!.mask?.manifest_root_id, 'after-mask')
  assert.deepEqual(applyImageOps(after, buildInverseOps(initial, ops)!.inverseOps), initial)
  const params: ImageOperation[] = [{ op: 'update_layers', layers: [{ id: 'photo',
    locked_pixels: true, locked_transparency: true, mask_properties: { density: 0.6, feather: 3 },
  }] }]
  assert.deepEqual(touchedUnitsForOps(initial, params), ['layer:photo'])
  const changed = applyImageOps(initial, params)
  assert.equal(changed.layers[0]!.mask?.manifest_root_id, 'before-mask')
  assert.equal(changed.layers[0]!.mask?.density, 0.6)
  assert.equal(applyImageOps(changed, [maskPixels('')]).layers[0]!.mask?.manifest_root_id, undefined)
  assert.equal(applyImageOps(changed, [ops[1]!]).layers[0]!.manifest_root_id, 'pix')
  const undo = applyImageOps(changed, buildInverseOps(initial, params)!.inverseOps).layers[0]!
  assert.equal(undo.mask?.density, 1)
  assert.ok(!undo.locked_pixels && !undo.locked_transparency)
  assert.deepEqual(touchedUnitsForOps(initial, [{ op: 'update_layers', layers: [{ id: 'group', clipped: true }] }]), ['layer:group', 'layers'])
  const gone = applyImageOps(initial, [setMask(null)])
  assert.ok(touchedUnitsForOps(initial, [setMask(null)]).includes('layers'))
  assert.deepEqual(touchedUnitsForOps(gone, [setMask(mask)]), ['canvas', 'layer:photo', 'layers'])
  assert.deepEqual(touchedUnitsForOps(initial, [maskPixels('after-mask')]), ['canvas', 'layer:photo', 'layer:photo:mask'])
})

test('incremental updates handle reversed mask/property order and omitted false lock flags', () => {
  const initial: ImageState = { ...image, layers: [{ ...photo, locked_pixels: true, mask: undefined }] }
  const next = applyUnitViewPatch(initial, [], {
    'layer:photo:mask': { manifest_root_id: 'next' },
    'layer:photo': { mask: { ...mask, feather: 5 } },
  })
  assert.equal(next.layers[0]!.mask?.manifest_root_id, 'next')
  assert.ok(!next.layers[0]!.locked_pixels)
  const uniform = applyUnitViewPatch(next, [], { 'layer:photo:mask': { manifest_root_id: '' } })
  assert.equal(uniform.layers[0]!.mask?.manifest_root_id, undefined)
  assert.equal(uniform.layers[0]!.mask?.feather, 5)
  assert.equal(applyUnitViewPatch(uniform, ['layer:photo:mask'], {}).layers[0]!.mask, undefined)
})


test('mixed-format OPFS checkpoint retains bytes, rejects incompatible metadata and recovers after interrupted index replacement', async (t) => {
  const files = new Map<string, File>()
  let fail = false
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
          close: async () => {
            if (fail && name === 'pending.json') throw new DOMException('full', 'QuotaExceededError')
            files.set(name, staged)
          },
          abort: async () => {},
        }
      },
    }),
  }
  Object.defineProperty(navigator, 'storage', { configurable: true, value: { getDirectory: async () => dir } })
  t.after(() => { Reflect.deleteProperty(navigator, 'storage') })
  const store = pixelDraftStore('account', 'doc')
  const a = await localRaster(bounds, [r8], 512, [], 'r8')
  const b = await localRaster({ ...bounds, width: 1, height: 1 }, [{ ...r8, width: 1, height: 1 }], 512, [a])
  const draft: PixelDraft = {
    commands: [{
      operationID: 'edit-mask', createdAt: 't', label: '蒙版渐变', ops: [maskPixels('local-a')],
      expected: { canvas: '1', 'layer:photo': '1', 'layer:photo:mask': '1' },
      state: 'pending', local: true, beforeState: image, isPixel: true,
    }],
    rasters: new Map([['local-a', a], ['local-b', b]]),
  }
  await store.write('tab', draft)
  assert.equal(store.usage!().bytes, 8)
  const index = JSON.parse(await files.get('pending.json')!.text())
  assert.equal(index.version, 5)
  assert.equal(trimPixelCache(draft.rasters.values(), 0).resident, 0)
  fail = true
  await assert.rejects(store.write('tab', { ...draft, rasters: new Map() }), /full/)
  const saved = await pixelDraftStore('account', 'doc').read('tab')
  const tile = saved!.rasters.get('local-a')!.tiles[0]!
  assert.equal(tile.format, 'r8')
  assert.deepEqual(await readBlock(tile.block), r8.pixels)
  assert.notEqual(tile.block, saved!.rasters.get('local-b')!.tiles[0]!.block)
  assert.deepEqual(saved!.commands, draft.commands)
  index.assets['local-a'].manifest.pixel_format = 'rgba8'
  files.set('pending.json', new File([JSON.stringify(index)], 'pending.json'))
  await assert.rejects(pixelDraftStore('account', 'doc').read('tab'), /清单/)

  fail = false
  const base = {
    bounds: { ...bounds, width: 514 }, tile_edge: 512 as const, pixel_format: 'r8' as const,
    tiles: [{ tx: 0, ty: 0, tile_id: 'server-only' }],
  }
  const edit = await patchRaster(base, [], [{ ...r8, tx: 1 }], [], [])
  await store.write('tab', { ...draft, rasters: new Map([['local-a', edit]]) })
  const patch = JSON.parse(await files.get('pending.json')!.text())
  assert.equal(patch.version, 6)
  assert.equal(patch.bytes, 4)
  const recovered = (await pixelDraftStore('account', 'doc').read('tab'))!.rasters.get('local-a')!
  assert.deepEqual(recovered.manifest, edit.manifest)
  assert.equal(recovered.tiles.length, 1)
  assert.deepEqual(await readBlock(recovered.tiles[0]!.block), r8.pixels)
  patch.assets['local-a'].manifest.tiles[1].tile_id = 'local-missing'
  files.set('pending.json', new File([JSON.stringify(patch)], 'pending.json'))
  await assert.rejects(pixelDraftStore('account', 'doc').read('tab'), /清单/)
})

function createSession(
  command: ImageSessionTransport['command'],
  readDocument = async () => structuredClone(documentBase),
  publishRaster: LocalPublisher = async (raster) => ({ id: 'ready', manifest: raster.manifest }),
) {
  return new ImageSession({
    documentID: 'doc', accountID: 'a', tabSessionID: 'tab',
    clock: { now: Date.now, setTimeout: () => 0, clearTimeout() {}, online: () => true },
    transport: {
      readDocument, command,
      readRevisions: async () => ({ next_cursor: null, items: [] }),
      readRevision: async () => assert.fail('unexpected incremental read'),
      batchGetManifests: async () => ({}),
    },
    draftStore: { read: async () => null, write: async () => {} },
    publishRaster,
  })
}

async function waitFor(predicate: () => boolean) {
  for (let i = 0; i < 60; i++) {
    if (predicate()) return
    await new Promise<void>((resolve) => setImmediate(resolve))
  }
  assert.fail('session stalled')
}

test('mask writes protect positioning but do not own layer or canvas in local history', async () => {
  const sends: unknown[] = []
  const session = createSession(async (_, _id, _date, body) => {
    sends.push(body.expected)
    return { revision: String(sends.length + 1), changed_units: ['layer:photo:mask'], removed_units: [], annotated_units: [], reset_required: false }
  })
  await session.start()
  const root = await session.stageMask(bounds, [r8])
  await session.commitOps({ label: '编辑蒙版', operationID: 'first', ops: [maskPixels(root)] })
  const adopted: string[] = []
  await session.pixelsForRead(session.snapshot().projected!.layers, (_id, tile) => adopted.push(tile.format!))
  assert.deepEqual(adopted, ['r8'])
  assert.equal(session.historyCursor(), 'first')
  await waitFor(() => !session.hasUnsaved)
  assert.equal(session.snapshot().projected!.layers[0]!.mask!.manifest_root_id, 'ready')
  assert.equal((await session.undo()).applied, true)
  assert.equal(session.historyCursor(), 'first')
  await waitFor(() => !session.hasUnsaved)
  assert.equal(session.historyCursor(), null)
  assert.equal(session.snapshot().projected!.layers[0]!.mask!.manifest_root_id, 'before-mask')
  assert.equal((await session.redo()).applied, true)
  assert.equal(session.historyCursor(), null)
  await waitFor(() => !session.hasUnsaved)
  assert.equal(session.historyCursor(), 'first')
  assert.deepEqual(sends, ['1', '2', '3'].map((rev) => ({ canvas: '1', 'layer:photo': '1', 'layer:photo:mask': rev })))
})


test('one receipt for two faces and a translated crop, followed by one complete undo', async () => {
  const writes: unknown[] = []
  const session = createSession(async (_, _id, _created, payload) => {
    writes.push(payload.expected)
    assert.equal(payload.operations.length, 3)
    return { revision: String(writes.length + 1), changed_units: ['canvas', 'layer:photo', 'layer:photo:mask', 'layer:photo:pixels'],
      annotated_units: [], removed_units: [], reset_required: false }
  })
  await session.start()
  await session.commitOps({ label: '裁切', ops: [
    { op: 'resize_canvas', shift_x: -9, shift_y: 7, canvas: { ...canvas, width: 100 } },
    { op: 'set_layer_pixels', id: 'photo', manifest_root_id: 'pix-crop', pixel_bounds: bounds },
    maskPixels('mask-crop'),
  ] })
  await waitFor(() => !session.hasUnsaved)
  assert.equal(session.snapshot().projected!.layers[0]!.offset_x, 1)
  assert.ok((await session.undo()).applied)
  await waitFor(() => !session.hasUnsaved)
  assert.deepEqual(session.snapshot().projected!.layers[0], photo)
  assert.deepEqual(writes, ['1','2'].map((rev) => ({ canvas: rev, 'layer:photo': rev, 'layer:photo:mask': rev, 'layer:photo:pixels': rev })))
})

test('mask conflict preserves original local image and positioning in a hidden copy without overwriting the remote face', async () => {
  let remote = structuredClone(documentBase)
  const operations: string[] = []
  const session = createSession(async (_, _id, _created, payload) => {
    const op = payload.operations[0]!
    operations.push(op.op)
    if (op.op === 'set_mask_pixels') {
      remote = structuredClone(documentBase)
      remote.revision = '2'
      remote.unit_revs['layer:photo:mask'] = '2'
      remote.unit_revs['layer:photo'] = '2'
      remote.image.layers[0]!.mask!.manifest_root_id = 'other-mask'
      remote.image.layers[0]!.manifest_root_id = 'other-image'
      remote.image.layers[0]!.offset_x = 80
      throw { code: 'creative_document_conflict' }
    }
    assert.equal(op.op, 'add_layers')
    assert.deepEqual(payload.expected, { layers: '1' })
    return { revision: '3', changed_units: ['layers'], annotated_units: [], removed_units: [], reset_required: false }
  }, async () => structuredClone(remote))
  await session.start()
  await session.commitOps({ label: '渐变', ops: [maskPixels(await session.stageMask(bounds, [r8]))] })
  await waitFor(() => !session.hasUnsaved)
  const [original, saved] = session.snapshot().projected!.layers
  assert.deepEqual(operations, ['set_mask_pixels','add_layers'])
  assert.equal(original!.mask!.manifest_root_id, 'other-mask')
  assert.equal(original!.manifest_root_id, 'other-image')
  assert.equal(saved!.name, '未合并的改动')
  assert.equal(saved!.visible, false)
  assert.equal(saved!.mask!.manifest_root_id, 'ready')
  assert.equal(saved!.manifest_root_id, 'pix')
  assert.equal(saved!.offset_x, 10)
  assert.notEqual(original!.id, saved!.id)
})

test('concurrent clipping-chain edits are refreshed but never reinterpreted on the new base', async () => {
  const initial = structuredClone(documentBase)
  initial.image.layers.push({ ...photo, id: 'B', order: 1 }, { ...photo, id: 'C', order: 2 })
  initial.unit_revs['layer:B'] = '1'
  initial.unit_revs['layer:C'] = '1'
  const fresh = structuredClone(initial)
  fresh.revision = fresh.unit_revs.layers = fresh.unit_revs['layer:B'] = '2'
  fresh.image.layers[1]!.clipped = true
  let attempts = 0
  const session = createSession(async (_, _id, _created, payload) => {
    attempts++
    assert.deepEqual(payload.expected, { 'layer:C': '1', layers: '1' })
    throw { code: 'creative_document_conflict' }
  }, async () => structuredClone(attempts ? fresh : initial))
  await session.start()
  await session.commitOps({ label: '剪贴', ops: [{ op: 'update_layers', layers: [{ id: 'C', clipped: true }] }] })
  await waitFor(() => !session.hasUnsaved)
  assert.equal(attempts, 1)
  assert.equal(session.snapshot().projected!.layers[1]!.clipped, true)
  assert.ok(!session.snapshot().projected!.layers[2]!.clipped)
  assert.match(session.snapshot().notice!, /剪贴基底/)
})

test('distinct gestures keep their own cursors after compaction', async () => {
  const session = createSession(async () => assert.fail('debounced only'))
  await session.start()
  const write = (offset_x: number) => session.commitOps({ label: '移动', ops: [
    { op: 'update_layers', layers: [{ id: 'photo', offset_x }] },
  ] })
  await write(50)
  const first = session.historyCursor()
  await write(60)
  const second = session.historyCursor()
  assert.notEqual(first, second)
  assert.equal(session.snapshot().pendingCount, 1)
  await session.undo()
  assert.equal(session.historyCursor(), first)
  await session.redo()
  assert.equal(session.historyCursor(), second)
  session.dispose()
})


test('undo of a submitted merge restores layers once, including when queued before ACK and after redo', async () => {
  const doc = structuredClone(documentBase)
  doc.image.layers.push({ ...photo, id: 'clipped', order: 1, clipped: true })
  const inputUnits = ['photo', 'clipped'].flatMap((id) => ['layer:' + id, 'layer:' + id + ':mask', 'layer:' + id + ':pixels'])
  for (const key of inputUnits) doc.unit_revs[key] = '1'
  const merged = { ...photo, id: 'joined', mask: undefined, manifest_root_id: 'combined' }
  let release!: () => void
  const gate = new Promise<void>((resolve) => { release = resolve })
  const calls: Parameters<ImageSessionTransport['command']>[3][] = []
  const mergeUnits = ['layer:joined', 'layer:joined:pixels']
  const session = createSession(async (_, _id, _time, body) => {
    calls.push(body)
    if (calls.length === 1) await gate
    const isMerge = body.operations[0]?.op === 'merge_layers'
    return { revision: String(calls.length + 1), reset_required: false, annotated_units: [],
      changed_units: ['layers', ...(isMerge ? mergeUnits : inputUnits)],
      removed_units: isMerge ? inputUnits : mergeUnits }
  }, async () => structuredClone(doc))
  await session.start()
  await session.commitOps({ label: '合并', ops: [{ op: 'merge_layers', ids: ['photo', 'clipped'], layer: merged }] })
  await waitFor(() => calls.length === 1)
  assert.equal((await session.undo()).applied, true)
  release()
  await waitFor(() => !session.hasUnsaved)
  assert.deepEqual(calls[1], { history_source_revision: '2', expected: { layers: '2', 'layer:joined': '2', 'layer:joined:pixels': '2' },
    operations: [{ op: 'restore_units', from_revision: '1', units: ['layers'] }] })
  assert.equal(session.snapshot().projected!.layers[1]!.mask!.manifest_root_id, 'before-mask')
  assert.equal(session.snapshot().projected!.layers[1]!.clipped, true)
  assert.equal((await session.redo()).applied, true)
  await waitFor(() => !session.hasUnsaved)
  assert.equal((await session.undo()).applied, true)
  await waitFor(() => !session.hasUnsaved)
  assert.deepEqual(calls.map(call => call.history_source_revision), [undefined, '2', '3', '4'])
  assert.deepEqual(calls[3]!.operations, [{ op: 'restore_units', from_revision: '3', units: ['layers'] }])
})


test('atomic transform omits an unchanged symmetric mask on save, undo and redo', async () => {
  const doc = structuredClone(documentBase)
  doc.image.layers[0]!.mask!.manifest_root_id = 'ready'
  const calls: Parameters<ImageSessionTransport['command']>[3][] = []
  const session = createSession(async (_, _id, _time, body) => {
    calls.push(body)
    return { revision: String(calls.length + 1), changed_units: ['layer:photo:pixels'],
      removed_units: [], annotated_units: [], reset_required: false }
  }, async () => structuredClone(doc))
  await session.start()
  const root = await session.stageMask(bounds, [r8])
  await session.commitOps({ label: '翻转', ops: [
    { op: 'set_layer_pixels', id: 'photo', manifest_root_id: 'new', pixel_bounds: bounds }, maskPixels(root),
  ] })
  await waitFor(() => !session.hasUnsaved)
  assert.deepEqual(calls[0]!.operations.map((op) => op.op), ['set_layer_pixels'])
  assert.ok((await session.undo()).applied)
  session.flushPending()
  await waitFor(() => !session.hasUnsaved)
  assert.ok((await session.redo()).applied)
  session.flushPending()
  await waitFor(() => !session.hasUnsaved)
  assert.deepEqual(calls.map((p) => p.operations.map((op) => op.manifest_root_id)), [['new'], ['pix'], ['new']])
})


test('mask ACK after a disjoint pixel edit catches up and undo leaves the newer image and attributes intact', async () => {
  let server = structuredClone(documentBase)
  let writes = 0
  const session = createSession(async (_, _id, _time, body) => {
    writes++
    if (writes === 1) {
      assert.deepEqual(body.expected, { canvas: '1', 'layer:photo': '1', 'layer:photo:mask': '1' })
      server = structuredClone(documentBase)
      server.revision = '4'
      server.unit_revs['layer:photo:pixels'] = '2'
      server.unit_revs['layer:photo:mask'] = '3'
      server.unit_revs['layer:photo'] = '4'
      const layer = server.image.layers[0]!
      layer.manifest_root_id = 'new-other-image'
      layer.mask!.manifest_root_id = 'our-mask'
      layer.name = '其他标签命名'
    } else {
      assert.deepEqual(body.expected, { canvas: '1', 'layer:photo': '4', 'layer:photo:mask': '3' })
    }
    return { revision: writes === 1 ? '3' : '5', changed_units: ['layer:photo:mask'],
      removed_units: [], annotated_units: [], reset_required: false }
  }, async () => structuredClone(server))
  await session.start()
  await session.commitOps({ label: '蒙版', ops: [maskPixels('our-mask')] })
  await waitFor(() => !session.hasUnsaved)
  assert.equal(session.snapshot().base!.revision, '4')
  assert.ok((await session.undo()).applied)
  await waitFor(() => !session.hasUnsaved)
  const current = session.snapshot().projected!.layers[0]!
  assert.equal(current.manifest_root_id, 'new-other-image')
  assert.equal(current.name, '其他标签命名')
  assert.equal(current.mask!.manifest_root_id, 'before-mask')
})


test('a deleted mask rejected during structural validation permits explicit recovery only after a verified version change', async () => {
  for (const changed of [false, true]) {
    const fresh = structuredClone(documentBase)
    let attempts = 0
    const session = createSession(async () => {
      attempts++
      if (changed) {
        fresh.revision = fresh.unit_revs.layers = fresh.unit_revs['layer:photo'] = '2'
        delete fresh.unit_revs['layer:photo:mask']
        delete fresh.image.layers[0]!.mask
      }
      throw new ApiError(400, 'validation_failed', 'invalid target')
    }, async () => structuredClone(fresh))
    await session.start()
    await session.commitOps({ label: '蒙版', ops: [maskPixels('unsubmitted-mask')] })
    await waitFor(() => !!session.snapshot().localSave?.error)
    assert.equal(session.snapshot().localSave!.conflict, changed)
    assert.equal(session.snapshot().projected!.layers[0]!.mask!.manifest_root_id, 'unsubmitted-mask')
    assert.equal(attempts, 1, 'a validation error alone never triggers an automatic rewrite')
    session.dispose()
  }
})

test('render guard rejects an old mask or canvas even if another tab changes it during readback',async()=>{
  const server=structuredClone(documentBase)
  const session=createSession(async()=>assert.fail('no command'),async()=>structuredClone(server))
  await session.start()
  const guard=session.guardRender(['photo'])
  guard()
  server.unit_revs['layer:photo:mask']='2'
  server.revision='2'
  await session.start()
  assert.throws(guard,/已变化/)
  const after=session.guardRender(['photo'])
  server.unit_revs.canvas='3'
  server.revision='3'
  await session.start()
  assert.throws(after,/已变化/)
  session.dispose()
})

test('layer insertion, duplicate and grouping keep a single reversible tree revision even without integer gaps', async () => {
  const { groupLayers, insertLayer, ungroupLayers, siblings, planDrop } = await import('../src/creative-image/state/layerStack.ts')
  const base = { ...photo, id: 'base' }
  const second = { ...photo, id: 'second', order: 1 }
  const top = { ...photo, id: 'top', order: 2 }
  const group = { ...photo, id: 'group', kind: 'group', mask: undefined, manifest_root_id: undefined } as const
  const initial = { ...image, layers: [base, second, top] }
  const tree = (s: ImageState) => s.layers.map((l) => [l.id, l.parent_id, l.order]).sort()
  const roundtrip = (before: ImageState, op: ImageOperation) => {
    const after = applyImageOps(before, [op])
    const inverse = buildInverseOps(before, [op])!.inverseOps
    assert.equal(inverse.length, 1)
    assert.deepEqual(tree(applyImageOps(after, inverse)), tree(before))
    return after
  }
  for (const duplicate of [false, true]) {
    const op = insertLayer(initial.layers, base, { ...photo, id: 'new' }, duplicate)
    const after = roundtrip(initial, op)
    assert.deepEqual(siblings(after.layers, null).map((l) => l.id), ['base', 'new', 'second', 'top'])
  }
  const grouped = roundtrip(initial, groupLayers(initial.layers, ['second', 'base'], group))
  assert.deepEqual(siblings(grouped.layers, group.id).map((l) => l.id), ['base', 'second'])
  assert.deepEqual(tree(roundtrip(grouped, ungroupLayers(grouped.layers, group))), tree(initial))
  const into = planDrop(grouped.layers, ['top'], { id: group.id, position: 'inside' })
  const nested = roundtrip(grouped, { op: 'reparent_layers', layers: into })
  assert.deepEqual(siblings(nested.layers, group.id).map((l) => l.id), ['base', 'second', 'top'])
  const exit = planDrop(nested.layers, ['top'], { id: group.id, position: 'below' })
  assert.deepEqual(siblings(roundtrip(nested, { op: 'reparent_layers', layers: exit }).layers, null).map((l) => l.id), ['top', 'group'])
})

test('layer drag rejects cycles, locked destinations, missing clipping bases and partial chains', async () => {
  const { groupLayers, planDrop, stepDrop } = await import('../src/creative-image/state/layerStack.ts')
  const parent = { ...photo, id: 'g', kind: 'group', order: 2 } as const
  const child = { ...parent, id: 'nested', parent_id: 'g' }
  const clipped = { ...photo, id: 'clip', order: 1, clipped: true }
  const layers = [photo, clipped, parent, child]
  assert.throws(() => planDrop(layers, ['g'], { id: 'nested', position: 'inside' }), /子组/)
  assert.throws(() => planDrop(layers, ['photo'], { id: 'g', position: 'inside' }), /基底/)
  assert.throws(() => planDrop(layers, ['clip'], { id: 'photo', position: 'below' }), /基底/)
  assert.throws(() => groupLayers(layers, ['photo'], parent), /完整/)
  assert.throws(() => planDrop([photo, { ...parent, locked_all: true }], ['photo'], { id: 'g', position: 'inside' }), /锁定/)
  assert.throws(() => stepDrop([{ ...photo, locked_position: true }, parent], ['photo'], 'up'), /锁定/)
  assert.deepEqual(planDrop(layers, ['clip'], { id: 'photo', position: 'above' }), [])
})

test('imported thumbnails survive publication and reopen, keyed per face and projection, not per revision', async () => {
  const { LayerThumbnailCache, thumbnailPlan } = await import('../src/creative-image/state/thumbnailCache.ts')
  const disk = new Map<string, Uint8Array>()
  let writes = 0
  const store = {
    async get(key: string) {
      return disk.get(key)
    },
    async put(key: string, bytes: Uint8Array) {
      disk.set(key, bytes)
      writes++
    },
  }
  const local = { ...photo, offset_x: 0, offset_y: 0, manifest_root_id: 'local-first' }
  const doc = { ...image, canvas: { ...canvas, width: 2, height: 2 }, layers: [local] }
  const pixels = new Uint8Array(16).fill(137)
  const raster = await localRaster(bounds, [{ ...r8, pixels }], 512, [])
  const cache = new LayerThumbnailCache('a', 'd', store)
  cache.prepare(doc, new Map([['local-first', raster]]))
  cache.promote('local-first', 'published')
  const layer = { ...local, manifest_root_id: 'published' }
  const plan = thumbnailPlan(layer, doc.canvas, false)
  const initial = await cache.lookup(plan)
  assert.equal(initial?.pixels[0], 137)
  await cache.flush()
  assert.equal(writes, 1)
  const reopened = new LayerThumbnailCache('a', 'd', store)
  const hit = await reopened.lookup(plan)
  assert.equal(hit?.source, 'disk')
  assert.deepEqual(hit?.pixels, initial?.pixels)
  const get = (patch: Partial<ImageLayer>) =>
    reopened.lookup(thumbnailPlan({ ...layer, ...patch }, doc.canvas, false))
  assert.equal(
    (await get({ name: '改名', opacity: 0.2, order: 9, visible: false, mask: undefined }))?.source,
    'memory',
  )
  assert.equal(await get({ offset_x: 1 }), undefined)
  assert.equal(await get({ manifest_root_id: 'edited' }), undefined)
  assert.equal(await reopened.lookup(thumbnailPlan(layer, { ...doc.canvas, width: 5 }, false)), undefined)
  assert.equal(await reopened.lookup(thumbnailPlan(layer, doc.canvas, true)), undefined)
  assert.equal(await new LayerThumbnailCache('b', 'd', store).lookup(plan), undefined)
  assert.equal(await new LayerThumbnailCache('a', 'e', store).lookup(plan), undefined)
  assert.equal(writes, 1)
  for (const bytes of disk.values()) bytes[bytes.length - 1] ^= 1
  assert.equal(await new LayerThumbnailCache('a', 'd', store).lookup(plan), undefined)
})

test('two layers and a mask share cached pixels across undo; only the modified face adds a cache entry', async () => {
  const { LayerThumbnailCache, thumbnailPlan } = await import('../src/creative-image/state/thumbnailCache.ts')
  const files = new Map<string, Uint8Array>()
  const writes: string[] = []
  const store = {
    async get(key: string) {
      return files.get(key)
    },
    async put(key: string, data: Uint8Array) {
      writes.push(key)
      files.set(key, data)
    },
  }
  const cache = new LayerThumbnailCache('test', 'edit', store)
  const rgba = async (n: number) =>
    localRaster(bounds, [{ ...r8, pixels: new Uint8Array(16).fill(n) }], 512, [])
  const a = {
    ...photo,
    offset_x: 0,
    offset_y: 0,
    manifest_root_id: 'local-a',
    mask: { ...mask, manifest_root_id: 'local-mask' },
  }
  const b = { ...a, id: 'other', order: 1, manifest_root_id: 'local-b', mask: undefined }
  const view = { ...image, canvas: { ...canvas, width: 2, height: 2 }, layers: [a, b] }
  const rasters = new Map([
    ['local-a', await rgba(10)],
    ['local-b', await rgba(90)],
    ['local-mask', await localRaster(bounds, [r8], 512, [], 'r8')],
  ])
  cache.prepare(view, rasters)
  for (const root of rasters.keys()) cache.promote(root, root.slice(6))
  await cache.flush()
  assert.equal(writes.length, 3)
  const oldA = thumbnailPlan({ ...a, manifest_root_id: 'a' }, view.canvas, false)
  const maskA = thumbnailPlan({ ...a, mask: { ...mask, manifest_root_id: 'mask' } }, view.canvas, true)
  const imageB = thumbnailPlan({ ...b, manifest_root_id: 'b' }, view.canvas, false)
  const edited = { ...a, manifest_root_id: 'local-c' }
  rasters.set('local-c', await rgba(150))
  cache.prepare({ ...view, layers: [edited, b] }, rasters, new Set(['local-c']))
  cache.promote('local-c', 'c')
  await cache.flush()
  assert.equal(writes.length, 4)
  const restored = new LayerThumbnailCache('test', 'edit', store)
  assert.equal((await restored.lookup(oldA))?.pixels[0], 10)
  assert.equal((await restored.lookup(maskA))?.pixels[0], 0)
  assert.equal((await restored.lookup(imageB))?.pixels[0], 90)
  assert.equal((await restored.lookup({ ...oldA, root: 'c' }))?.pixels[0], 150)
  assert.equal(writes.length, 4)
})

test('局部画笔复用同位置、同投影的缩略图采样，删除与移动不会残留旧像素', async () => {
  const { LayerThumbnailCache, thumbnailPlan } = await import('../src/creative-image/state/thumbnailCache.ts')
  const cache = new LayerThumbnailCache('test', 'partial')
  const size = { ...canvas, width: 768 }
  const old = { ...photo, offset_x: 0, offset_y: 0 }
  const plan = thumbnailPlan(old, size, false)
  const frozen = new Uint8ClampedArray(plan.w * plan.h * 4).fill(45)
  cache.save(plan, frozen)
  const base = {
    tile_edge: 256 as const, pixel_format: 'rgba8' as const,
    bounds: { x: 0, y: 0, width: 768, height: 256 },
    tiles: [0,1,2].map(tx => ({ tx, ty: 0, tile_id: 'id-' + tx })),
  }
  const manifest = new Map([['pix', base]])
  const before = { state: { ...image, canvas: size, layers: [old] }, manifests: manifest }
  const pixels = new Uint8Array(256 * 256 * 4).fill(91)
  const patch = await patchRaster(base, [], [{ tx: 1, ty: 0, width: 256, height: 256, pixels }], [{ tx: 2, ty: 0 }], [])
  const next = { ...old, manifest_root_id: 'local-patch' }
  const rasters = new Map([['local-patch', patch]])
  const update = (layer: ImageLayer) => {
    cache.prepare({ ...before.state, layers: [layer] }, rasters, new Set(['local-patch']), before)
    return cache.lookup(thumbnailPlan(layer, size, false))
  }
  const result = await update(next)
  assert.ok(result)
  assert.deepEqual([0, 44, 85].map(x => result.pixels[x*4]), [45, 91, 0])
  assert.ok(frozen.every(v => v===45))
  assert.equal(await update({ ...next, offset_x: 6 }), undefined)
})

test('局部编辑沿用远程图块，连续编辑、删除和重新发布只处理本地差量', async () => {
  for (const format of ['rgba8', 'r8'] as const) {
    const base = {
      bounds: { x: -2, y: 3, width: 1537, height: 1 },
      pixel_format: format, tile_edge: 512 as const,
      tiles: [0, 1, 2, 3].map(tx => ({ tx, ty: 0, tile_id: 'remote-' + tx })),
    }
    const slice = (tx: number) => {
      const width = tx === 3 ? 1 : 512
      return { tx, ty: 0, width, height: 1, pixels: new Uint8Array(width * (format === 'r8' ? 1 : 4)).fill(tx + 1) }
    }
    const first = await patchRaster(base, [], [slice(1)], [{ tx: 2, ty: 0 }], [])
    assert.equal(first.tiles.length, 1)
    assert.deepEqual(first.manifest.tiles.slice(1), [base.tiles[0], base.tiles[3]])
    const next = await patchRaster(first.manifest, first.tiles, [slice(3)], [], [first])
    assert.equal(next.tiles.length, 2)
    assert.equal(next.tiles.find(t => t.tx === 1)!.block, first.tiles[0]!.block)
    const last = await patchRaster(next.manifest, next.tiles, [], [{ tx: 1, ty: 0 }], [first, next])
    assert.deepEqual(last.tiles.map(t => t.tx), [3])
    const resolved = await resolveImportTiles(last, {
      pool: { workerCount: 1, compressTile: async () => assert.fail('no compression') },
      lookup: async items => {
        assert.equal(items.length, 1)
        assert.equal(items[0]!.width, 1)
        assert.equal(items[0]!.pixel_format, format)
        return { items: [{ status: 'ready', tile_id: 'edited' }] }
      },
      importSource: async () => assert.fail('no source fallback'),
      upload: async () => assert.fail('no upload'),
      check() {}, status() {},
    })
    assert.deepEqual(resolved, [{ tx: 3, ty: 0, tile_id: 'edited' }, base.tiles[0]])
    assert.equal(base.tiles.length, 4)
    await assert.rejects(patchRaster(base, [], [slice(0)], [{ tx:0, ty:0 }], []))
    await assert.rejects(patchRaster(base, [], [slice(4)], [], []))
  }
})

test('混合根发布后按坐标映射 GPU 种子，远端重排时不覆盖未动的瓦片', async () => {
  const session = createSession(async () => ({
    revision: '2', changed_units: ['layer:photo:mask'], removed_units: [], annotated_units: [], reset_required: false,
  }), undefined, async ({ manifest }) => ({
    id: 'published-patch',
    manifest: { ...manifest, tiles: manifest.tiles.map(slot => ({
      ...slot, tile_id: slot.tx ? 'edited-edge' : 'untouched',
    })).reverse() },
  }))
  await session.start()
  session.registerManifest('before-mask', {
    tile_edge: 512, pixel_format: 'r8', bounds: { ...bounds, width: 514 },
    tiles: [{ tx: 0, ty: 0, tile_id: 'untouched' }],
  })
  const root = await session.stagePatch('before-mask', [{ ...r8, tx: 1 }], [])
  await session.commitOps({ label: '修改蒙版右缘', ops: [maskPixels(root)] })
  await waitFor(() => !session.hasUnsaved)
  const seen: string[] = []
  session.seedLocalPixels((id, tile) => {
    if (!id.startsWith('local-')) seen.push(id + '/' + tile.tx)
  })
  assert.deepEqual(seen, ['edited-edge/1'])
  session.dispose()
})

test('回执模式撤销期间不会提前消费选区，新选择不会被迟到的回执覆盖', async () => {
  const gate = Promise.withResolvers<void>()
  let n = 1
  const session = new ImageSession({
    documentID: 'doc', accountID: 'a', tabSessionID: 'test',
    clock: { now: Date.now, setTimeout: () => 0, clearTimeout() {}, online: () => true },
    transport: {
      readDocument: async () => structuredClone(documentBase),
      readRevisions: async () => ({ next_cursor: null, items: [] }),
      readRevision: async () => assert.fail('unexpected read'),
      batchGetManifests: async () => ({}),
      command: async () => {
        if (n === 2) await gate.promise
        return { revision: String(++n), changed_units: ['layer:photo'], annotated_units: [], removed_units: [], reset_required: false }
      },
    },
  })
  await session.start()
  const a = { width: 256, height: 256, max: 255, background: 255, tiles: new Map(), outline: '' }
  const b = { ...a, max: 0, background: 0 }
  session.recordSelection(null, a)
  await session.commitOps({ label: '隐藏', ops: [{ op: 'update_layers', layers: [{ id: 'photo', visible: false }] }] })
  session.pairSelection(a, null)
  const pending = session.undo()
  assert.equal(session.stepSelection(false), undefined)
  assert.equal((await session.undo()).applied, false)
  session.recordSelection(null, b)
  gate.resolve()
  const receipt = await pending
  assert.equal(receipt.applied, true)
  assert.equal(receipt.selection, undefined)
  assert.equal(session.snapshot().canRedo, false)
  assert.equal(session.stepSelection(false), null)
  session.dispose()
})

test('热重开只读本人同一文档的活跃快照，不为其他账号或已释放会话建立缓存', async () => {
  const key = JSON.stringify(['a', 'doc'])
  assert.equal(warmImageSnapshot('a', 'doc'), null)
  const session = sessionForImage(key, () => createSession(async () => assert.fail('read only')))
  try {
    await session.start()
    assert.equal(warmImageSnapshot('a', 'doc'), session.snapshot())
    assert.equal(warmImageSnapshot('a', 'other'), null)
    assert.equal(warmImageSnapshot('other', 'doc'), null)
  } finally {
    session.dispose()
  }
  assert.equal(warmImageSnapshot('a', 'doc'), null)
})
