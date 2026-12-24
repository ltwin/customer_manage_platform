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
  hasPending?: (tab: string) => Promise<boolean>
  tabLocks?: ConstructorParameters<typeof ImageSession>[0]['tabLocks']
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
    accountID: 'a', documentID: 'doc', tabSessionID: 'tab', tabLocks: options.tabLocks,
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
    draftStore: { hasPending: options.hasPending, read: async () => options.saved ?? null, write: async (_, draft) => {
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

test('same colour pen persists without history or raster publication, then replays the frozen protection only', async () => {
  const { session, journal } = await fixture()
  const patch: StrokePatch = { ...mark(0), tiles: [], coverage: { encoded: 'AAAAAAEA', unchanged: true } }
  await session.beginStroke('photo', false).seal(Promise.resolve(patch))
  session.beginStroke('photo', false).cancel()
  await session.beginStroke('photo', false).seal(Promise.resolve(null))
  assert.equal(session.historyCursor(), null)
  await waitFor(() => !!journal.at(-1)?.commands.length)
  const saved = journal.at(-1)!
  assert.equal(saved.commands.length, 1)
  assert.equal(saved.rasters.size, 0)
  const cmd = saved.commands[0]!
  assert.deepEqual(cmd.ops, [])
  const sent: string[] = []
  const restored = await fixture({ saved, online: true, transport: {
    stageEvidence: async (doc, key, created, target, evidence) => {
      assert.equal(doc, 'doc')
      assert.equal(target, cmd.operationID)
      assert.equal(key, cmd.evidence?.stageID)
      assert.equal(created, cmd.createdAt)
      assert.equal(evidence.sessionID, 'tab')
      assert.equal(evidence.readRevision, '1')
      assert.equal(evidence.face, 'image')
      assert.equal(evidence.encoded, 'AAAAAAEA')
      sent.push('stage')
      return 'proof'
    },
    protectStroke: async (_, key, created, evidence) => {
      assert.equal(key, cmd.operationID)
      assert.equal(created, cmd.createdAt)
      assert.equal(evidence.inputID, 'proof')
      sent.push('protect')
    },
  } })
  await waitFor(() => restored.journal.at(-1)?.commands.length === 0)
  assert.deepEqual(sent, ['stage', 'protect'])
  assert.equal(restored.session.historyCursor(), null)
  assert.equal(restored.session.snapshot().base?.revision, '1')
  const lost = restored.journal.find(d => d.commands[0]?.evidence?.inputID === 'proof')!
  assert.ok(lost)
  const replay = await fixture({ saved: lost, online: true, transport: {
    protectStroke: async (_, key, created, evidence) => {
      assert.equal(key, cmd.operationID)
      assert.equal(created, cmd.createdAt)
      assert.equal(evidence.inputID, 'proof')
    },
  } })
  await waitFor(() => replay.journal.at(-1)?.commands.length === 0)
})

test('a mixed stroke carries additive coverage only on its wire operation, with no extra protection event', async () => {
  const sent: string[] = []
  const { session, tick } = await fixture({ online: true, transport: {
    stageEvidence: async (_id, _key, _time, target, e) => {
      assert.equal(e.layerID, 'photo')
      sent.push(target)
      return 'proof'
    },
    command: async (_, key, _created, payload) => {
      assert.deepEqual(sent, [key])
      assert.equal(payload.operations[0]!.evidence_id, 'proof')
      sent.push('write')
      return receipt('2', 'layer:photo:pixels')
    },
  } })
  await session.beginStroke('photo', false).seal(Promise.resolve({ ...mark(2), coverage: { encoded: 'AAAAAAIA', unchanged: true } }))
  tick()
  await waitFor(() => sent.length === 2)
  assert.equal(session.historyCursor(), sent[0])
})

test('out of order clipped and overlapping coverage keeps document coordinates, sign bit and same-colour pixels', async () => {
  const { CoverageRecorder, coverageBytes, combineCoverage } = await import('../src/creative-image/state/strokeCoverage.ts')
  const c = new CoverageRecorder({ width: 34, height: 2 })
  const blank = new Uint8Array(32)
  c.add({ x: 30, y: 0, width: 32, height: 1 }, Uint32Array.of(0xff), blank, blank, 1)
  c.add({ x: -1, y: 0, width: 32, height: 1 }, Uint32Array.of(0xc0000001), blank, blank, 1)
  const changed = new Uint8Array(32)
  changed[0] = 17
  const d = new CoverageRecorder({ width: 34, height: 2 })
  d.add({ x: 0, y: 1, width: 32, height: 1 }, Uint32Array.of(1), changed, blank, 1)
  assert.equal(d.finish()?.unchanged, false)
  assert.equal(c.finish()?.unchanged, true)
  const joined = combineCoverage(c.finish()!.encoded, d.finish()!.encoded, 34)
  assert.deepEqual([...coverageBytes(joined)], [29, 0, 0, 0, 5, 0, 34, 0, 0, 0, 1, 0])
  assert.equal(combineCoverage(joined, joined, 34), joined)
  const none = new CoverageRecorder({ width: 34, height: 2 })
  none.add({ x: -32, y: 0, width: 32, height: 1 }, Uint32Array.of(0xffffffff), blank, blank, 1)
  assert.equal(none.finish(), undefined)
})

test('a late protection stays recoverable, never converts to a pixel write or reports success', async () => {
  const { ApiError } = await import('../src/api/transport.ts')
  let sent = 0
  const { session, journal } = await fixture({ online: true, transport: {
    stageEvidence: async () => 'proof',
    protectStroke: async () => {
      sent++
      throw new ApiError(409, 'image_resolution_stale', '记录已过期')
    },
  } })
  await session.beginStroke('photo', true).seal(Promise.resolve({
    ...mark(0), tiles: [], coverage: { encoded: 'AAAAAAEA', unchanged: true },
  }))
  await waitFor(() => !!journal.at(-1)?.commands[0]?.versionConflict)
  assert.equal(journal.at(-1)?.commands[0]?.evidence?.face, 'mask')
  assert.equal(sent, 1)
  assert.equal(session.snapshot().base?.revision, '1')
  assert.match(session.snapshot().localSave!.error!, /未能同步/)
  assert.equal(session.snapshot().canUndo, false)
})

test('ten coalesced pens retain the exact earlier coverage when undoing unsent work and redoing it', async () => {
  const { session, journal } = await fixture()
  const gestures: string[] = []
  const span = (x: number, size: number) => btoa(String.fromCharCode(x, 0, 0, 0, size, 0))
  for (let i = 0; i < 10; i++) {
    const ticket = session.beginStroke('photo', false)
    await ticket.seal(Promise.resolve({ ...mark(i + 1), coverage: { encoded: span(i, 1), unchanged: true } }))
    gestures.push(session.historyCursor()!)
  }
  const check = async (expected: number) => {
    await waitFor(() => !!session.snapshot().localSave?.durable || !session.snapshot().pendingCount)
    await setImmediate()
    assert.equal(session.historyCursor(), gestures[expected - 1] ?? null)
    const pending = journal.at(-1)!.commands
    assert.equal(pending.length, expected ? 1 : 0)
    if (expected) {
      assert.ok(!('sampleRevision' in pending[0]!.evidence!))
      assert.equal(pending[0]!.evidence?.encoded, span(0, expected))
    }
  }
  await check(10)
  for (let i = 9; i >= 0; i--) {
    assert.ok((await session.undo()).applied)
    await check(i)
  }
  for (let i = 1; i <= 10; i++) {
    assert.ok((await session.redo()).applied)
    await check(i)
  }
})

test('late tenth ACK never flashes the withdrawn pixels, one compensation, assistant revision stays outside the cursor', async () => {
  const ack = Promise.withResolvers<CommandReceipt>()
  const writes: string[] = []
  const unit = 'layer:photo:pixels'
  const agent = {
    revision: '4', title: '文档', actor_kind: 'agent' as const, run_id: 'run', restored_from: null,
    changed_units: [unit], annotated_units: [], removed_units: [], created_at: '',
  }
  const { session, layer } = await fixture({
    online: true,
    publish: async raster => ({ id: 'paint-' + raster.tiles[0]!.block.pixels![0], manifest: raster.manifest }),
    transport: {
      stageEvidence: async () => 'proof',
      command: async (_, key, _at, body) => {
        writes.push(key)
        if (writes.length === 1) return ack.promise
        assert.equal(body.history_source_revision, '2')
        return receipt('3', unit)
      },
      readRevisions: async () => ({ items: [agent], next_cursor: null }),
      readRevision: async () => ({ ...agent, unit_revs: { ...base.unit_revs, [unit]: '4' }, view: {
        image_units: { [unit]: { manifest_root_id: 'assistant', pixel_bounds: { x: 0, y: 0, width: 1, height: 1 } } },
      } }),
      batchGetManifests: async () => ({ assistant: { pixel_format: 'rgba8', tile_edge: 256, tiles: [],
        bounds: { x: 0, y: 0, width: 1, height: 1 } } }),
    },
  })
  const ids = []
  for (let i = 1; i <= 10; i++) {
    await session.beginStroke('photo', false).seal(Promise.resolve({
      ...mark(i), coverage: { encoded: 'AAAAAAEA', unchanged: false },
    }))
    ids.push(session.historyCursor())
  }
  session.flushPending()
  await waitFor(() => writes.length === 1)
  assert.equal(writes[0], ids[9])
  assert.ok((await session.undo()).applied)
  const candidate = layer().manifest_root_id
  const projected: (string | undefined)[] = []
  const stop = session.subscribe(() => projected.push(layer().manifest_root_id))
  session.flushPending()
  assert.equal(writes.length, 1)
  ack.resolve(receipt('2', unit))
  await waitFor(() => !session.hasUnsaved)
  stop()
  assert.equal(new Set(writes).size, 2)
  assert.equal(writes.length, 2)
  assert.ok(projected.every(id => id === candidate || id === 'paint-9'))
  assert.equal(layer().manifest_root_id, 'paint-9')
  assert.equal(session.historyCursor(), ids[8])
  await session.syncFromServer()
  assert.equal(layer().manifest_root_id, 'assistant')
  assert.equal(session.historyCursor(), ids[8])
  assert.equal((await session.undo()).applied, false)
  assert.equal(session.snapshot().blockedHistory?.id, ids[8])
  session.clearNotice()
  assert.equal((await session.redo()).applied, false)
  assert.equal(session.snapshot().blockedHistory?.id, ids[9])
  assert.equal(writes.length, 2)
  session.dispose()
})

test('undo removes an unsent pen even when followed by a protection-only gesture', async () => {
  const { session, journal } = await fixture()
  await session.beginStroke('photo', false).seal(Promise.resolve({
    ...mark(1), coverage: { encoded: 'AAAAAAEA', unchanged: false },
  }))
  await session.beginStroke('photo', false).seal(Promise.resolve({
    ...mark(0), tiles: [], coverage: { encoded: 'AQAAAAEA', unchanged: true },
  }))
  await setImmediate()
  const protection = journal.at(-1)!.commands[1]!
  assert.ok((await session.undo()).applied)
  await setImmediate()
  const saved = journal.at(-1)!
  assert.deepEqual(saved.commands.map(c => c.operationID), [protection.operationID])
  assert.equal(saved.commands[0]!.beforeState.layers[0]!.manifest_root_id, undefined)
  assert.equal(saved.rasters.size, 0)
  const calls: string[] = []
  const replay = await fixture({ online: true, saved, transport: {
    stageEvidence: async () => 'proof',
    protectStroke: async (_, id) => { calls.push(id) },
  } })
  await waitFor(() => !replay.session.hasUnsaved)
  assert.deepEqual(calls, [protection.operationID])
  replay.session.dispose()
  session.dispose()
})

test('different colours coalesce without losing individual undo or redo pixels', async () => {
  const { session, journal, local } = await fixture()
  for (const value of [119, 20]) {
    await session.beginStroke('photo', false).seal(Promise.resolve({
      ...mark(value), coverage: { encoded: 'AAAAAAEA', unchanged: false },
    }))
  }
  assert.ok((await session.undo()).applied)
  assert.equal((await local()).tiles[0]!.block.pixels![0], 119)
  assert.ok((await session.redo()).applied)
  assert.equal((await local()).tiles[0]!.block.pixels![0], 20)
  await setImmediate()
  assert.equal(journal.at(-1)!.commands.length, 1)
  assert.doesNotMatch(JSON.stringify(journal.at(-1)!.commands), /sampleRevision|sample_revision/)
  session.dispose()
})

test('an acknowledged pen undone and redone before debounce does not repaint or protect', async () => {
  const calls: string[] = []
  const { session } = await fixture({ online: true, transport: {
    command: async () => { calls.push('command'); return receipt('2', 'layer:photo:pixels') },
    stageEvidence: async () => { calls.push('stage'); return 'proof' },
    protectStroke: async () => { calls.push('protect') },
  } })
  await session.beginStroke('photo', false).seal(Promise.resolve({
    ...mark(1), coverage: { encoded: 'AAAAAAEA', unchanged: false },
  }))
  session.flushPending()
  await waitFor(() => !session.hasUnsaved)
  assert.ok((await session.undo()).applied)
  assert.ok((await session.redo()).applied)
  await waitFor(() => !session.hasUnsaved)
  assert.deepEqual(calls, ['command'])
  session.dispose()
})

test('expired evidence renews only after a definitive refusal of the frozen request', async () => {
  const { ApiError } = await import('../src/api/transport.ts')
  for (const same of [true, false]) {
    const { session, journal } = await fixture({ online: true, transport: {
      stageEvidence: async () => 'old-proof',
      protectStroke: async () => { throw new Error('connection dropped') },
      command: async () => { throw new Error('connection dropped') },
    } })
    await session.beginStroke('photo', false).seal(Promise.resolve({
      ...mark(1), ...(same && { tiles: [] }), coverage: { encoded: 'AAAAAAEA', unchanged: true },
    }))
    session.flushPending()
    await waitFor(() => !!session.snapshot().localSave?.error)
    const saved = journal.at(-1)!
    const original = saved.commands[0]!
    assert.equal(original.evidence!.inputID, 'old-proof')
    session.dispose()
    const calls: string[] = []
    const verify = (key: string, created: string, input: unknown) => {
      assert.equal(key, original.operationID)
      assert.equal(created, original.createdAt)
      calls.push(String(input))
      if (input === 'old-proof')
        throw new ApiError(409, 'image_resolution_stale', '过期', { evidence_expired: true })
    }
    const replay = await fixture({ saved, online: true, transport: {
      stageEvidence: async (_, key, created, target) => {
        assert.notEqual(key, original.evidence!.stageID)
        assert.equal(created, original.createdAt)
        assert.equal(target, original.operationID)
        calls.push('renew')
        return 'fresh-proof'
      },
      protectStroke: async (_, key, created, e) => verify(key, created, e.inputID),
      command: async (_, key, created, payload) => {
        verify(key, created, payload.operations[0]!.evidence_id)
        return receipt('2', 'layer:photo:pixels')
      },
    } })
    await waitFor(() => !replay.session.hasUnsaved || !!replay.session.snapshot().localSave?.error)
    assert.deepEqual(calls, ['old-proof', 'renew', 'fresh-proof'])
    assert.equal(replay.session.snapshot().base?.revision, same ? '1' : '2')
    replay.session.dispose()
  }
})

test('a cancelled offline layer insertion drops only the protections for the disappearing face', async () => {
  const { session, journal } = await fixture()
  await session.commitOps({ label: '新增', ops: [{ op: 'add_layers', layers: [{ ...photo, id: 'other', order: 1 }] }] })
  for (const id of ['photo', 'other']) {
    await session.beginStroke(id, false).seal(Promise.resolve({
      ...mark(0), tiles: [], coverage: { encoded: 'AAAAAAEA', unchanged: true },
    }))
  }
  assert.ok((await session.undo()).applied)
  await setImmediate()
  assert.deepEqual(journal.at(-1)!.commands.map(c => c.evidence?.layerID), ['photo'])
  session.dispose()
})

test('legacy colour metadata is ignored without replacing a stroke or an acknowledged input', async () => {
  for (const staged of [false, true]) {
    const { session, journal } = await fixture()
    await session.beginStroke('photo', true).seal(Promise.resolve({
      ...mark(0), tiles: [], coverage: { encoded: 'AAAAAAEA', unchanged: true },
    }))
    await waitFor(() => !!journal.at(-1)?.commands.length)
    const saved = structuredClone(journal.at(-1)!)
    session.dispose()
    const { evidence, operationID } = saved.commands[0]!
    const oldKey = evidence!.stageID
    Object.assign(evidence!, { sampleRevision: '1', inputID: staged ? 'original' : undefined })
    const stages: string[] = []
    const protectedStrokes: unknown[] = []
    const replay = await fixture({ saved, online: true, transport: {
      stageEvidence: async (_, key) => { stages.push(key); return 'new' },
      protectStroke: async (_, id, _created, proof) => {
        protectedStrokes.push([id, proof.face, proof.readRevision, proof.encoded, proof.inputID, 'sampleRevision' in proof])
      },
    } })
    await waitFor(() => !replay.session.hasUnsaved)
    assert.equal(stages.length, staged ? 0 : 1)
    assert.ok(!stages.includes(oldKey))
    assert.deepEqual(protectedStrokes, [[operationID, 'mask', '1', 'AAAAAAEA', staged ? 'original' : 'new', false]])
    replay.session.dispose()
  }
})

test('expiration retries at most once for a continuous replay, preserving a rejected draft', async () => {
  const { ApiError } = await import('../src/api/transport.ts')
  let attempts = 0
  const { session, journal } = await fixture({ online: true, transport: {
    stageEvidence: async () => 'proof-' + ++attempts,
    protectStroke: async () => {
      throw new ApiError(409, 'image_resolution_stale', '过期', { evidence_expired: true })
    },
  } })
  await session.beginStroke('photo', false).seal(Promise.resolve({
    ...mark(0), tiles: [], coverage: { encoded: 'AAAAAAEA', unchanged: true },
  }))
  await waitFor(() => !!journal.at(-1)?.commands[0]?.versionConflict)
  assert.equal(attempts, 2)
  assert.equal(journal.at(-1)?.commands[0]?.evidence?.inputID, 'proof-2')
  session.dispose()
})

test('same-revision protection keeps the published undo or redo step available for review', async () => {
  const { ApiError } = await import('../src/api/transport.ts')
  for (const direction of ['undo', 'redo'] as const) {
    const sources: (string | undefined)[] = []
    let saved = structuredClone(base)
    const { session } = await fixture({ online: true, transport: {
      readDocument: async () => structuredClone(saved),
      command: async (_doc, _key, _at, body) => {
        sources.push(body.history_source_revision)
        if (sources.length === (direction === 'undo' ? 2 : 3))
          throw new ApiError(409, 'image_resolution_stale', '后续保护')
        return receipt(String(sources.length + 1), 'layer:photo:pixels')
      },
    } })
    await session.beginStroke('photo', false).seal(Promise.resolve(mark(1)))
    session.flushPending()
    await waitFor(() => !session.hasUnsaved)
    const id = session.historyCursor()!
    if (direction === 'redo') {
      assert.ok((await session.undo()).applied)
      session.flushPending()
      await waitFor(() => !session.hasUnsaved)
    }
    saved = structuredClone(session.snapshot().base!)
    assert.ok((await session[direction]()).applied)
    session.flushPending()
    await waitFor(() => !!session.snapshot().blockedHistory)
    const conflict = session.snapshot().blockedHistory!
    assert.equal(conflict.direction, direction)
    assert.equal(conflict.id, id)
    assert.equal(conflict.sourceRevision, '2')
    assert.match(conflict.reason, /保护/)
    assert.deepEqual(sources, direction === 'undo' ? [undefined, '2'] : [undefined, '2', '3'])
    assert.deepEqual(session.snapshot().projected, saved.image)
    assert.equal(session.keepHistoryStep(direction, id), true)
    session.dispose()
  }
})

test('trial pens settle in order, stay out of the journal and transfer just one raster on double accept', async () => {
  const { session, layer, local, journal } = await fixture()
  session.startTrial('photo', false)
  const delayed = Promise.withResolvers<StrokePatch>()
  const a = session.beginStroke('photo', false).seal(delayed.promise)
  const b = session.beginStroke('photo', false).seal(Promise.resolve(mark(72)))
  delayed.resolve(mark(1))
  await Promise.all([a, b])
  assert.equal(session.historyCursor(), null)
  assert.equal(layer().manifest_root_id, undefined)
  assert.equal(journal.length, 0)
  const preview = () => session.brushState()!.layers[0]!.manifest_root_id
  const last = preview()
  assert.ok(last)
  session.viewTrial('original')
  assert.equal(preview(), undefined)
  assert.throws(() => session.beginStroke('photo', false))
  session.viewTrial('dark')
  session.viewTrial('undo')
  assert.notEqual(preview(), last)
  session.viewTrial('redo')
  assert.equal(preview(), last)
  await Promise.all([session.acceptTrial(), session.acceptTrial()])
  assert.equal(layer().manifest_root_id, last)
  assert.equal((await local()).tiles[0]!.block.pixels![0], 72)
  await waitFor(() => !!session.snapshot().localSave?.durable)
  assert.equal(journal.at(-1)!.commands.length, 1)
  assert.equal(journal.at(-1)!.rasters.size, 1)
  assert.ok((await session.undo()).applied)
  assert.equal(layer().manifest_root_id, undefined)
  assert.equal((await session.undo()).applied, false)
})

test('temporary masks, erasing, and losing a pen before switching documents leave the original local draft intact', async () => {
  const { session, layer, local } = await fixture()
  await session.beginStroke('photo', false).seal(Promise.resolve(mark(9)))
  const cursor = session.historyCursor()
  session.startTrial('photo', true)
  const paint = (n: number) => session.beginStroke('photo', true).seal(
    Promise.resolve({ ...mark(n), tiles: [slice(n, 0, 0, true)] }))
  await paint(90)
  const painted = session.brushState()!.layers[0]!.mask!.manifest_root_id
  assert.ok(painted)
  await paint(255)
  assert.equal(session.brushState()!.layers[0]!.mask!.manifest_root_id, undefined)
  session.viewTrial('undo')
  await session.acceptTrial()
  assert.equal(layer().mask!.manifest_root_id, painted)
  assert.ok((await session.undo()).applied)
  assert.equal(session.historyCursor(), cursor)
  session.startTrial('photo', false)
  const delayed = Promise.withResolvers<StrokePatch>()
  const interrupted = session.beginStroke('photo', false).seal(delayed.promise)
  session.detach()
  delayed.resolve(mark(12))
  await assert.rejects(interrupted)
  session.attach()
  assert.equal(session.snapshot().trial, undefined)
  assert.equal((await local()).tiles[0]!.block.pixels![0], 9)
  session.startTrial('photo', false)
  await assert.rejects(session.beginStroke('photo', false).seal(Promise.reject(new Error('device lost'))))
  session.discardTrial()
  await session.beginStroke('photo', false).seal(Promise.resolve(mark(21)))
  assert.equal((await local()).tiles[0]!.block.pixels![0], 21)
})

test('a same-face remote replacement blocks trial adoption without dropping the new original', async () => {
  let reads = 0
  const next = structuredClone(base)
  next.revision = '2'
  next.unit_revs['layer:photo:pixels'] = '2'
  next.image.layers[0]!.manifest_root_id = 'remote'
  const { session, layer } = await fixture({ online: true, transport: {
    readDocument: async () => structuredClone(reads++ ? next : base),
    readRevisions: async () => ({ items: [], next_cursor: null, reset_required: true }),
  } })
  session.startTrial('photo', false)
  await session.beginStroke('photo', false).seal(Promise.resolve(mark(3)))
  await session.syncFromServer()
  assert.equal(layer().manifest_root_id, 'remote')
  await assert.rejects(session.acceptTrial(), /变化/)
  assert.ok(session.snapshot().trial)
  session.discardTrial()
  assert.equal(layer().manifest_root_id, 'remote')
})

test('a bound trial waits for the target pen and its save, not unrelated strokes or a private undo', async () => {
  const { sessionForImage, waitForTrialInputs } = await import('../src/creative-image/state/session.ts')
  const { session } = await fixture({ online: true, transport: {
    command: async () => receipt('2', 'layer:photo:pixels'),
  } })
  sessionForImage(JSON.stringify(['a', 'doc']), () => session)
  const controller = new AbortController()
  const check = (ids: string[]) => waitForTrialInputs('a', 'doc', ids, controller.signal)
  const pen = session.beginStroke('photo', false)
  let passed = false
  const ready = check(['photo']).then(() => { passed = true })
  await check(['other'])
  await check([])
  assert.equal(passed, false)
  await pen.seal(Promise.resolve(mark(21)))
  assert.equal(passed, false)
  session.flushPending()
  await ready
  assert.equal(session.snapshot().base?.revision, '2')
  const next = session.beginStroke('photo', false)
  const pending = check(['photo'])
  controller.abort()
  await assert.rejects(pending)
  next.cancel()
  session.dispose()
})

test('a trial readiness request cannot consume a failed or offline local draft', async () => {
  const { sessionForImage, waitForTrialInputs } = await import('../src/creative-image/state/session.ts')
  const { session, local } = await fixture()
  sessionForImage(JSON.stringify(['a', 'doc']), () => session)
  await session.beginStroke('photo', false).seal(Promise.resolve(mark(25)))
  await assert.rejects(waitForTrialInputs('a', 'doc', ['photo'], new AbortController().signal), /未同步/)
  assert.equal((await local()).tiles[0]!.block.pixels![0], 25)
  session.dispose()
})

test('试画保留有效同色覆盖，撤回与放弃不发布候选证据', async () => {
  for (const mode of ['mixed','only','undo','discard','redo']) {
    const {session,journal}=await fixture()
    session.startTrial('photo',false)
    const stroke=(patch:StrokePatch)=>session.beginStroke('photo',false).seal(Promise.resolve(patch))
    if (mode!=='only') await stroke({...mark(16),coverage:{encoded:'AAAAAAEA',unchanged:false}})
    const same={...mark(0),tiles:[],coverage:{encoded:'AQAAAAEA',unchanged:true}}
    await stroke(same)
    assert.equal(session.snapshot().trial?.changed,true)
    assert.equal(journal.length,0)
    if (mode==='discard') {
      session.discardTrial()
      assert.equal(journal.length,0)
    } else {
      if (mode==='undo'||mode==='redo') session.viewTrial('undo')
      if (mode==='redo') session.viewTrial('redo')
      await session.acceptTrial()
      assert.equal(session.snapshot().trial,undefined)
      await waitFor(()=>!!journal.at(-1)?.commands.length)
      const {commands,rasters}=journal.at(-1)!
      assert.equal(commands.length,1)
      assert.equal(commands[0]!.evidence?.encoded,mode==='undo'?'AAAAAAEA':mode==='only'?'AQAAAAEA':'AAAAAAIA')
      assert.equal(commands[0]!.evidence?.unchanged,mode!=='undo')
      assert.equal(rasters.size,mode==='only'?0:1)
      if (mode==='only') assert.equal(session.historyCursor(),null)
    }
    session.dispose()
  }
})

test('试画撤销淘汰最早笔时保留窗口下界，后续画笔在下界上继续',async()=>{
  for(const small of [false,true]){
    const {session,local}=await fixture()
    if(small)session.setPixelBudget(8) // the fixture crops each mark to a single RGBA pixel
    session.startTrial('photo',false)
    const stroke=(value:number)=>session.beginStroke('photo',false).seal(Promise.resolve(mark(value)))
    const count=small?4:102
    for(let n=1;n<=count;n++)await stroke(n)
    for(let n=0;n<count;n++)session.viewTrial('undo')
    const trial=session.snapshot().trial!
    assert.equal(trial.changed,true)
    assert.equal(trial.canUndo,false)
    assert.equal(trial.canRedo,true)
    const root=session.brushState()!.layers[0]!.manifest_root_id
    assert.ok(root)
    await stroke(118)
    session.viewTrial('undo')
    assert.equal(session.brushState()!.layers[0]!.manifest_root_id,root)
    await session.acceptTrial()
    assert.equal((await local()).tiles[0]!.block.pixels![0],small?3:2)
    session.dispose()
  }
})

test('试画重开按草稿会话核对，失去原页后只接管已释放且无草稿的文档',async()=>{
  const { sessionForImage, waitForTrialInputs } = await import('../src/creative-image/state/session.ts')
  let live=true, dirty=true
  const {session}=await fixture({
    tabLocks:{ request:async (_name,_opts,check)=>check(live?null:{}) },
    hasPending:async (id)=>{assert.equal(id,'old');return dirty},
  })
  sessionForImage(JSON.stringify(['a','doc']),()=>session)
  const ready=(id:string)=>waitForTrialInputs('a','doc',['photo'],new AbortController().signal,id)
  await ready('tab')
  await assert.rejects(ready('old'),/未采用/)
  live=false
  await assert.rejects(ready('old'),/未采用/)
  dirty=false
  await ready('old')
  session.dispose()
  await assert.rejects(ready('old'),/打开/)
})
