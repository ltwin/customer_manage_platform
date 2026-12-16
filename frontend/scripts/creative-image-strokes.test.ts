import assert from 'node:assert/strict'
import { setImmediate } from 'node:timers/promises'
import test from 'node:test'
import type { CommandReceipt, ImageDocument, ImageLayer, ImageManifest, RevisionPage } from '../src/creative-image/api.ts'
import type { PixelDraft, LocalPublisher, LocalTile } from '../src/creative-image/state/localPixels.ts'
import { ImageSession, type ImageSessionTransport } from '../src/creative-image/state/session.ts'
import { MAX_PENDING_STROKES, type StrokePatch } from '../src/creative-image/state/strokes.ts'

const empty = { x: 0, y: 0, width: 0, height: 0 }
const photo: ImageLayer = {
  id: 'photo', kind: 'pixel', name: '底片', order: 0, parent_id: null, visible: true,
  color_tag: 'none', blend_mode: 'normal', opacity: 1, fill_opacity: 1, locked_all: false,
  locked_position: false, offset_x: -10, offset_y: -7, pixel_bounds: empty,
  mask: { enabled: true, density: 1, feather: 0, default_fill: 'white' },
}
const base: ImageDocument = {
  id: 'doc', type_key: 'layered_image', title: '文档', revision: '1', content_revision_id: 'rev1',
  unit_revs: { layers: '1', canvas: '1', 'layer:photo': '1', 'layer:photo:pixels': '1', 'layer:photo:mask': '1' },
  created_at: '', updated_at: '', trashed_at: null, image: {
    schema_version: 1, layers: [photo], canvas: { width: 1024, height: 1024, ppi: 72, color_space: 'srgb8' },
  },
}
type Setup = {
  layer?: ImageLayer
  manifests?: Record<string, ImageManifest>
  transport?: Partial<ImageSessionTransport>
  saved?: PixelDraft
  online?: boolean
  publish?: LocalPublisher
  write?: (draft: PixelDraft) => Promise<void>
}
async function fixture(options: Setup = {}) {
  const timers = new Map<unknown, () => void>()
  const journal: PixelDraft[] = []
  let saved = 0
  const doc = structuredClone(base)
  if (options.layer) doc.image.layers = [structuredClone(options.layer)]
  const session = new ImageSession({
    accountID: 'a', documentID: 'doc', tabSessionID: 'tab',
    clock: {
      now: Date.now, online: () => !!options.online,
      setTimeout(fn) { timers.set(fn, fn); return fn },
      clearTimeout(handle) { timers.delete(handle) },
    },
    transport: {
      readDocument: async () => structuredClone(doc),
      readRevisions: async () => ({ next_cursor: null, items: [] }),
      readRevision: async () => assert.fail('unexpected incremental read'),
      command: async () => assert.fail('unexpected upload'),
      batchGetManifests: async () => options.manifests ?? {},
      ...options.transport,
    },
    publishRaster: options.publish ?? (async ({ manifest }) => ({ id: 'saved-' + ++saved, manifest: {
      ...manifest, tiles: manifest.tiles.map((slot, i) => ({ ...slot, tile_id: 'tile-' + saved + '-' + i })),
    } })),
    draftStore: { read: async () => options.saved ?? null, write: async (_, draft) => {
      await options.write?.(draft)
      journal.push(draft)
    } },
  })
  await session.start()
  session.attach()
  const tick = () => {
    for (const [id, fn] of [...timers]) if (timers.delete(id)) fn()
  }
  const layer = () => session.snapshot().projected!.layers[0]!
  const local = async (mask = false) => {
    const tiles: LocalTile[] = []
    const l = layer()
    const root = mask ? l.mask!.manifest_root_id! : l.manifest_root_id!
    const manifests = await session.pixelsForRead([l], (id, t) => {
      if (session.snapshot().manifests.get(root)?.tiles.some((s) => s.tile_id === id)) tiles.push(t)
    })
    return { tiles, manifest: manifests.get(root)! }
  }
  return { session, tick, journal, layer, local }
}
const slice = (value: number, tx = 0, ty = 0, mask = false, edge = 256) => {
  const pixels = new Uint8Array(edge * edge * (mask ? 1 : 4))
  if (mask) pixels.fill(255)
  pixels[0] = value
  return { tx, ty, width: edge, height: edge, pixels }
}
const mark = (value: number): StrokePatch => ({ x: 0, y: 0, edge: 256, tiles: [slice(value)] })
async function waitFor(done: () => boolean) {
  for (let n = 0; n < 100 && !done(); n++) await setImmediate()
  assert.ok(done(), 'session stalled')
}
const receipt = (revision: string, unit: string): CommandReceipt => ({
  revision, changed_units: [unit], removed_units: [], annotated_units: [], reset_required: false,
})

test('three overlapping strokes admit in order with one local undo per pen-up even before disk or ACK', async () => {
  const { session, layer, local, journal } = await fixture()
  const results = [1, 2, 3].map(() => Promise.withResolvers<StrokePatch>())
  const done = results.map((r, i) => {
    const stroke = session.beginStroke('photo', false)
    assert.equal(stroke.sequence, i + 1)
    return stroke.seal(r.promise)
  })
  results[2]!.resolve(mark(3))
  results[1]!.resolve(mark(2))
  await setImmediate()
  assert.equal(session.historyCursor(), null)
  assert.equal(session.pendingStrokes, 3)
  assert.equal(session.snapshot().localSave?.durable, false)
  const undo = session.undo()
  results[0]!.resolve(mark(1))
  await Promise.all(done)
  assert.ok((await undo).applied)
  const value = async () => (await local()).tiles[0]!.block.pixels![0]
  assert.equal(await value(), 2)
  assert.ok((await session.undo()).applied)
  assert.equal(await value(), 1)
  assert.ok((await session.undo()).applied)
  assert.equal(layer().manifest_root_id, undefined)
  for (const v of [1, 2, 3]) {
    assert.ok((await session.redo()).applied)
    assert.equal(await value(), v)
  }
  assert.equal(session.pendingStrokes, 0)
  await waitFor(() => !!session.snapshot().localSave?.durable)
  const saved = journal.at(-1)!
  assert.equal(saved.commands.length, 1)
  assert.equal(saved.commands[0]!.ops[0]!.op, 'set_layer_pixels')
  assert.doesNotMatch(JSON.stringify(saved.commands), /pressure|sequence|brush|preset|strokes/i)
  const restored = await fixture({ saved })
  assert.equal((await restored.local()).tiles[0]!.block.pixels![0], 3)
  assert.equal(restored.session.snapshot().canUndo, false)
})

test('in-flight heartbeat cannot replace a registered source, cancellation unblocks sync, no-op has no history', async () => {
  const gate = Promise.withResolvers<RevisionPage & { reset_required: boolean }>()
  let reads = 0
  const remote = structuredClone(base)
  remote.revision = '2'
  remote.image.layers[0]!.manifest_root_id = 'newer'
  const { session, tick, layer, journal } = await fixture({ online: true, transport: {
    readDocument: async () => structuredClone(reads ? remote : base),
    readRevisions: async () => { reads++; return gate.promise },
  } })
  const pending = session.syncFromServer()
  const stroke = session.beginStroke('photo', false)
  assert.throws(() => session.beginStroke('photo', false))
  const task = Promise.withResolvers<StrokePatch | null>()
  const done = stroke.seal(task.promise)
  stroke.cancel()
  gate.resolve({ items: [], next_cursor: null, reset_required: true })
  assert.equal(await pending, 'unchanged')
  assert.equal(await session.syncFromServer(), 'unchanged')
  assert.equal(layer().manifest_root_id, undefined)
  assert.equal(reads, 1)
  task.resolve(null)
  await done
  const cancelled = session.beginStroke('photo', false)
  cancelled.cancel()
  await cancelled.settled
  assert.equal(session.hasUnsaved, false)
  assert.equal(session.historyCursor(), null)
  assert.equal(journal.length, 0)
  tick()
  await waitFor(() => layer().manifest_root_id === 'newer')
})

test('a sealed readback survives detach past grace and a retry never skips an earlier failed stroke', async () => {
  const { session, tick, local } = await fixture()
  const gate = Promise.withResolvers<StrokePatch>()
  const first = session.beginStroke('photo', false)
  const one = first.seal(gate.promise, async () => mark(5))
  const two = session.beginStroke('photo', false).seal(Promise.resolve(mark(6)))
  const cancelled = session.beginStroke('photo', false)
  session.detach()
  tick()
  await cancelled.settled
  assert.equal(session.isDisposed, false)
  assert.equal(session.hasUnsaved, true)
  session.attach()
  gate.reject(new Error('设备已丢失'))
  await assert.rejects(one, /设备已丢失/)
  await assert.rejects(session.flushStrokes(), /设备已丢失/)
  assert.equal(session.historyCursor(), null)
  assert.match(session.snapshot().localSave!.error!, /设备已丢失/)
  session.retryLocal()
  await Promise.all([session.flushStrokes(), first.settled, two])
  assert.equal((await local()).tiles[0]!.block.pixels![0], 6)
  await session.undo()
  assert.equal((await local()).tiles[0]!.block.pixels![0], 5)
})

test('stale readback from a disposed account cannot publish to a new session', async () => {
  const { session, journal } = await fixture()
  const gate = Promise.withResolvers<StrokePatch>()
  const ticket = session.beginStroke('photo', false)
  const done = ticket.seal(gate.promise)
  session.dispose()
  await ticket.settled
  gate.resolve(mark(8))
  await assert.rejects(done, /关闭/)
  await setImmediate()
  assert.equal(journal.length, 0)
  assert.equal(session.historyCursor(), null)
})

test('legacy grid expands by whole cells at the left, retains clipped source slots and widens only touched edge strides', async () => {
  const bounds = { x: 320, y: -40, width: 259, height: 256 }
  const old: ImageManifest = { bounds, tile_edge: 256, pixel_format: 'rgba8', tiles: [
    { tx: 0, ty: 0, tile_id: 'clipped' }, { tx: 1, ty: 0, tile_id: 'border' },
  ] }
  const { session, layer, local } = await fixture({
    layer: { ...photo, manifest_root_id: 'source', pixel_bounds: bounds },
    manifests: { source: old },
  })
  const reads: string[] = []
  const patch: StrokePatch = {
    x: 320, y: -40, edge: 256, tiles: [slice(21, -1), slice(22, 2)],
    read: async (id) => { reads.push(id); return new Uint8Array(3 * 256 * 4).fill(8) },
  }
  const first = session.beginStroke('photo', false).seal(Promise.resolve(patch))
  const second = session.beginStroke('photo', false).seal(Promise.resolve({ ...patch, tiles: [slice(23, -1)] }))
  await Promise.all([first, second])
  assert.equal(layer().offset_x, -10)
  assert.equal(layer().pixel_bounds.x, 64)
  assert.equal(layer().pixel_bounds.height, 256)
  const { manifest, tiles } = await local()
  assert.equal(manifest.tile_edge, 256)
  assert.deepEqual(manifest.tiles.at(-1), { tx: 1, ty: 0, tile_id: 'clipped' })
  assert.deepEqual(reads, ['border'])
  const edge = tiles.find((t) => t.tx === 2)!
  assert.equal(edge.width, 256)
  assert.equal(edge.block.pixels![256 * 4], 8)
  assert.equal(edge.block.pixels![3 * 4], 0)
  assert.equal(tiles.find((t) => t.tx === 0)!.block.pixels![0], 23, 'transparent RGB survives')
  assert.equal(tiles.find((t) => t.tx === 3)!.block.pixels![0], 22)
  assert.deepEqual(old.tiles[0], { tx: 0, ty: 0, tile_id: 'clipped' })
})

test('white and black mask defaults remove the last tile without affecting the image surface', async () => {
  for (const default_fill of ['white', 'black'] as const) {
    const value = default_fill === 'white' ? 255 : 0
    const { session, layer, local } = await fixture({ layer: { ...photo, mask: { ...photo.mask!, default_fill } } })
    const paint = async (byte: number) => {
      const tile = slice(byte, 0, 0, true, 512)
      tile.pixels.fill(value, 1)
      await session.beginStroke('photo', true).seal(Promise.resolve({ x: 0, y: 0, edge: 512, tiles: [tile] }))
    }
    await paint(127)
    const { manifest, tiles } = await local(true)
    assert.equal(manifest.pixel_format, 'r8')
    assert.equal(tiles[0]!.block.pixels![0], 127)
    await paint(value)
    assert.equal(layer().mask!.manifest_root_id, undefined)
    assert.equal(layer().manifest_root_id, undefined)
    assert.ok((await session.undo()).applied)
    assert.equal((await local(true)).tiles[0]!.block.pixels![0], 127)
  }
})

test('sampling bake is consumed exactly once and shared with its first edit in history', async () => {
  const bounds = { x: 0, y: 0, width: 512, height: 256 }
  const source = {
    manifest_root_id: 'source', pixel_bounds: bounds, scale_x: 1, scale_y: 1, rotation_rad: 0.1,
    sampling: { origin_x: 0, origin_y: 0, left: 0, top: 0 },
  }
  const { session, layer, local } = await fixture({
    layer: { ...photo, transform_source: source, manifest_root_id: 'source', pixel_bounds: bounds },
    manifests: { source: { bounds, tile_edge: 256, pixel_format: 'rgba8', tiles: [] } },
  })
  const patch = { ...mark(4), baked: [slice(1), slice(2, 1)] }
  await session.beginStroke('photo', false).seal(Promise.resolve({ ...patch, tiles: [] }))
  assert.deepEqual(layer().transform_source, source)
  await session.beginStroke('photo', false).seal(Promise.resolve(patch))
  assert.ok(!layer().transform_source)
  const next = await local()
  assert.equal(next.tiles.find((t) => t.tx === 1)!.block.pixels![0], 2)
  await session.undo()
  assert.deepEqual(layer().transform_source, source)
  assert.equal(layer().manifest_root_id, 'source')
})

test('a skipped ACK reconciles the other face, but retains the original projection on same-face, movement, lock or canvas conflicts', async () => {
  for (const mode of ['other', 'same', 'movement', 'lock', 'canvas']) {
    const gate = Promise.withResolvers<CommandReceipt>()
    let calls = 0
    const fresh = structuredClone(base)
    const current = fresh.image.layers[0]!
    fresh.revision = '3'
    fresh.unit_revs['layer:photo:mask'] = '3'
    current.mask!.manifest_root_id = 'our-mask'
    if (mode === 'same') {
      current.manifest_root_id = 'remote'
      fresh.unit_revs['layer:photo:pixels'] = '2'
    }
    if (mode === 'movement' || mode === 'lock') {
      if (mode === 'movement') current.offset_x += 1
      else current.locked_pixels = true
      fresh.unit_revs['layer:photo'] = '2'
    }
    if (mode === 'canvas') {
      fresh.image.canvas.width++
      fresh.unit_revs.canvas = '2'
    }
    const { session, layer, local, journal } = await fixture({ online: true, transport: {
      command: async (_d, _id, _date, payload) => {
        calls++
        if (calls === 1) return gate.promise
        assert.equal(payload.operations[0]!.op, mode === 'other' ? 'set_layer_pixels' : 'add_layers')
        return receipt('4', mode === 'other' ? 'layer:photo:pixels' : 'layers')
      },
      readDocument: async () => structuredClone(calls ? fresh : base),
    } })
    await session.commitOps({ label: '蒙版', ops: [{ op: 'set_mask_pixels', id: 'photo', manifest_root_id: 'our-mask' }] })
    session.flushPending()
    await waitFor(() => calls === 1)
    const stroke = session.beginStroke('photo', false)
    const pixels = Promise.withResolvers<StrokePatch>()
    const done = stroke.seal(pixels.promise)
    gate.resolve(receipt('3', 'layer:photo:mask'))
    await waitFor(() => session.snapshot().base!.revision === '3' && !session.snapshot().pendingCount)
    assert.equal(layer().manifest_root_id, undefined)
    pixels.resolve(mark(15))
    await done
    assert.equal((await local()).tiles[0]!.block.pixels![0], 15)
    assert.equal(layer().mask!.manifest_root_id, 'our-mask')
    assert.equal(layer().offset_x, photo.offset_x)
    if (mode !== 'other') {
      assert.equal(session.snapshot().localSave?.conflict, true, mode)
      assert.equal(calls, 1)
      await waitFor(() => journal.at(-1)?.commands[0]?.versionConflict === true)
      await session.resolveLocalConflict('copy')
    } else session.flushPending()
    await waitFor(() => !session.hasUnsaved)
    assert.equal(calls, 2)
    if (mode === 'same') assert.equal(layer().manifest_root_id, 'remote')
  }
})

test('an outstanding extension inherits local edge bytes across publication, even when the cache is released', async () => {
  const gate = Promise.withResolvers<CommandReceipt>()
  let writes = 0
  const { session, local } = await fixture({ online: true, transport: {
    command: async () => { writes++; return gate.promise },
  } })
  const first = session.beginStroke('photo', false)
  await first.seal(Promise.resolve(mark(12)))
  session.flushPending()
  await waitFor(() => writes === 1)
  const read = Promise.withResolvers<StrokePatch>()
  const second = session.beginStroke('photo', false).seal(read.promise)
  const third = session.beginStroke('photo', false).seal(Promise.resolve({ ...mark(1), tiles: [slice(43, 2)] }))
  gate.resolve(receipt('2', 'layer:photo:pixels'))
  await waitFor(() => !session.snapshot().pendingCount)
  session.releasePixelCache()
  read.resolve({ ...mark(1), tiles: [slice(17, 1)] })
  await Promise.all([second, third])
  const { tiles } = await local()
  assert.deepEqual([0, 1, 2].map((tx) => tiles.find((t) => t.tx === tx)?.block.pixels![0]), [12, 17, 43])
  assert.equal(writes, 1)
  assert.ok((await session.undo()).applied)
  assert.equal((await local()).tiles.length, 2)
})

test('sealing before a version rejection keeps both local strokes in the conflict copy', async () => {
  const gate = Promise.withResolvers<CommandReceipt>()
  const remote = structuredClone(base)
  remote.revision = '2'
  remote.image.layers[0]!.manifest_root_id = 'changed'
  remote.unit_revs['layer:photo:pixels'] = '2'
  let calls = 0
  const { session, journal, layer, local } = await fixture({ online: true, transport: {
    command: async (_d, _id, _time, payload) => {
      calls++
      if (calls === 1) return gate.promise
      assert.equal(payload.operations.length, 1)
      assert.equal(payload.operations[0]!.op, 'add_layers')
      return receipt('3', 'layers')
    },
    readDocument: async () => structuredClone(calls ? remote : base),
  } })
  await session.beginStroke('photo', false).seal(Promise.resolve(mark(42)))
  session.flushPending()
  await waitFor(() => calls === 1)
  const next = Promise.withResolvers<StrokePatch>()
  const two = session.beginStroke('photo', false).seal(next.promise)
  gate.reject({ code: 'creative_revision_conflict' })
  await waitFor(() => !!session.snapshot().localSave?.conflict)
  const copy = session.resolveLocalConflict('copy')
  assert.equal(session.snapshot().localSave?.durable, false)
  next.resolve(mark(91))
  await two
  await copy
  await waitFor(() => !session.hasUnsaved)
  assert.equal(layer().manifest_root_id, 'changed')
  assert.equal(calls, 2)
  const copied = journal.find((d) => d.commands[0]?.conflictCopy)
  assert.ok(copied)
  assert.equal([...copied.rasters.values()][0]!.tiles[0]!.block.pixels![0], 91)
  assert.equal((await local()).tiles.length, 0)
})

test('a new sparse layer can reach the last column at the platform limit without padding it past 20k', async () => {
  const { session, local } = await fixture()
  const tile = slice(0, 39, 0, false, 512)
  tile.pixels[4 * 31 + 3] = 255
  await session.beginStroke('photo', false).seal(Promise.resolve({
    x: 0, y: 0, edge: 512, tiles: [slice(12, 0, 0, false, 512), tile],
  }))
  assert.equal((await local()).manifest.bounds.width, 20_000)
})

test('queue pressure rejects only new input, then a reentrant undo observes the last admitted stroke', async () => {
  const { session, layer } = await fixture()
  const gate = Promise.withResolvers<StrokePatch>()
  const done = [session.beginStroke('photo', false).seal(gate.promise)]
  assert.ok(MAX_PENDING_STROKES >= 100)
  for (let i = 1; i < MAX_PENDING_STROKES; i++) done.push(session.beginStroke('photo', false).seal(Promise.resolve(null)))
  assert.throws(() => session.beginStroke('photo', false), /笔迹过多/)
  let undo: ReturnType<ImageSession['undo']> | undefined
  const unsubscribe = session.subscribe((snap) => {
    if (snap.pendingCount) {
      unsubscribe()
      undo = session.undo()
    }
  })
  gate.resolve(mark(82))
  await Promise.all(done)
  assert.ok((await undo)?.applied)
  assert.equal(layer().manifest_root_id, undefined)
  session.beginStroke('photo', false).cancel()
})

test('one recovery replays dependent failed readbacks in sequence and successful bytes only once', async () => {
  const { session, local } = await fixture()
  const retried: number[] = []
  const sealed = [1, 2, 3].map((v) => session.beginStroke('photo', false).seal(
    v === 3 ? Promise.resolve(mark(v)) : Promise.reject(new Error('device lost')),
    async () => { retried.push(v); return mark(v) },
  ))
  await assert.rejects(sealed[0]!, /device lost/)
  session.retryLocal()
  await Promise.all([session.flushStrokes(), ...sealed.slice(1)])
  assert.deepEqual(retried, [1, 2])
  assert.equal((await local()).tiles[0]!.block.pixels![0], 3)
})

test('a previous no-op publication can retire its marker before the next stroke finishes', async () => {
  const mask: ImageManifest = { pixel_format: 'r8', tile_edge: 256, bounds: {
    x: 0, y: 0, width: 1, height: 1,
  }, tiles: [{ tile_id: 'black', tx: 0, ty: 0 }] }
  const lock = Promise.withResolvers<void>()
  const { session, local } = await fixture({
    layer: { ...photo, mask: { ...photo.mask!, manifest_root_id: 'same' } },
    online: true, manifests: { same: mask },
    publish: async () => { await lock.promise; return { id: 'same', manifest: mask } },
  })
  const root = await session.stageMask(mask.bounds, [{ ...slice(0), width: 1, height: 1, pixels: Uint8Array.of(0) }], 256)
  await session.commitOps({ label: '蒙版', ops: [{ op: 'set_mask_pixels', id: 'photo', manifest_root_id: root }] })
  const ticket = session.beginStroke('photo', false)
  lock.resolve()
  await waitFor(() => !session.snapshot().pendingCount)
  await ticket.seal(Promise.resolve(mark(9)))
  assert.equal((await local()).tiles[0]!.block.pixels![0], 9)
  assert.ok((await session.undo()).applied)
  assert.equal(session.historyCursor(), null)
})

test('commands behind a sealed gesture wait for its history but never the journal write', async () => {
  const disk = Promise.withResolvers<void>()
  const read = Promise.withResolvers<StrokePatch>()
  const { session, layer } = await fixture({ write: () => disk.promise })
  const pen = session.beginStroke('photo', false).seal(read.promise)
  const next = session.commitOps({ label: '移动', ops: [{ op: 'update_layers', layers: [{ id: 'photo', offset_y: 71 }] }] })
  assert.equal(layer().offset_y, -7)
  read.resolve(mark(15))
  await Promise.all([pen, next])
  assert.equal(layer().offset_y, 71)
  const root = layer().manifest_root_id
  assert.ok(root)
  assert.equal(session.snapshot().localSave?.durable, false)
  await session.undo()
  assert.equal(layer().manifest_root_id, root)
  assert.equal(layer().offset_y, -7)
  disk.resolve()
  await waitFor(() => !!session.snapshot().localSave?.durable)
})

test('a missing mask manifest cannot be mistaken for an empty mask', async () => {
  const { session, layer } = await fixture({ layer: { ...photo, mask: { ...photo.mask!, manifest_root_id: 'missing' } } })
  const pen = session.beginStroke('photo', true)
  const read = Promise.resolve({ ...mark(1), tiles: [slice(1, 0, 0, true)] })
  await assert.rejects(pen.seal(read), /清单/)
  assert.equal(layer().mask!.manifest_root_id, 'missing')
  assert.equal(session.historyCursor(), null)
  session.dispose()
})

test('undo issued between pen-ups targets A, even when B is already down or sealed', async () => {
  for (const held of [false, true]) {
    const { session, local, layer } = await fixture()
    const gate = Promise.withResolvers<StrokePatch>()
    const a = session.beginStroke('photo', false).seal(gate.promise)
    const undo = session.stepHistory(false)
    const b = session.beginStroke('photo', false)
    assert.ok(b.ready)
    const paint = async () => {
      await b.ready
      assert.equal(layer().manifest_root_id, undefined)
      return mark(42)
    }
    const done = held ? null : b.seal(paint())
    gate.resolve(mark(19))
    await a
    assert.equal((await undo).applied, true)
    await (done ?? b.seal(paint()))
    assert.equal((await local()).tiles[0]!.block.pixels![0], 42)
    assert.equal(session.snapshot().canRedo, false)
    await session.undo()
    assert.equal(layer().manifest_root_id, undefined)
    session.dispose()
  }
})

test('a selection made after pen-up is undone before that stroke, including fast undo and redo', async () => {
  const { session, layer } = await fixture()
  const gate = Promise.withResolvers<StrokePatch>()
  const pen = session.beginStroke('photo', false).seal(gate.promise)
  const selected = { width: 1, height: 1, tiles: new Map(), max: 255, background: 255, outline: '' }
  session.recordSelection(selected, null)
  const step = session.stepHistory(false)
  const pending = session.beginStroke('photo', false)
  gate.resolve(mark(31))
  await pen
  assert.equal((await step).selection, selected)
  await pending.ready
  assert.equal(pending.restoredSelection, selected)
  pending.cancel()
  assert.ok(layer().manifest_root_id)
  assert.equal((await session.stepHistory(true)).selection, null)
  assert.equal((await session.stepHistory(false)).selection, selected)
  await session.stepHistory(false)
  assert.equal(layer().manifest_root_id, undefined)
  session.dispose()
})

test('offline detach expires history after the last delayed pen without dropping the saved pixels', async () => {
  const { session, tick, local } = await fixture()
  await session.beginStroke('photo', false).seal(Promise.resolve(mark(1)))
  const gate = Promise.withResolvers<StrokePatch>()
  const done = session.beginStroke('photo', false).seal(gate.promise)
  session.detach()
  tick()
  gate.resolve(mark(2))
  await done
  session.attach()
  assert.equal(session.snapshot().canUndo, false)
  assert.equal(session.snapshot().pendingCount, 1)
  assert.equal((await local()).tiles[0]!.block.pixels![0], 2)
  session.dispose()
})

test('queued undo survives readback recovery and a stale pixel guard cannot pass while a pen is pending', async () => {
  const { session, layer, local } = await fixture()
  const guard = session.guardRender(['photo'], 'pixels')
  const gate = Promise.withResolvers<StrokePatch>()
  const a = session.beginStroke('photo', false).seal(gate.promise, async () => mark(55))
  const undo = session.stepHistory(false)
  const b = session.beginStroke('photo', false)
  const done = b.seal(b.ready!.then(() => {
    assert.equal(layer().manifest_root_id, undefined)
    return mark(87)
  }))
  assert.throws(guard, /编辑期间/)
  gate.reject(new Error('device lost'))
  await assert.rejects(a, /device lost/)
  assert.equal(session.pendingStrokes, 2)
  session.retryLocal()
  assert.equal((await undo).applied, true)
  await done
  assert.equal((await local()).tiles[0]!.block.pixels![0], 87)
  session.dispose()
})
