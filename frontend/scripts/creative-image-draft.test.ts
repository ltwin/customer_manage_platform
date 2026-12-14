import assert from 'node:assert/strict'
import test from 'node:test'
import { localRaster, rasterBatches, trimPixelCache, readBlock, type PixelDraft } from '../src/creative-image/state/localPixels.ts'
import { pixelDraftStore } from '../src/creative-image/state/pixelDraft.ts'

const bounds = { x: 0, y: 0, width: 2, height: 1 }
const tile = (tx: number, n: number) => ({ tx, ty: 0, width: 1, height: 1, pixels: Uint8Array.of(n, 0, 0, 255) })
const commands = [{ label: '置入图片', ops: [] }] as PixelDraft['commands']

test('immutable content shares CPU bytes across roots and positions, changing one slot keeps the original', async () => {
  const first = await localRaster(bounds, [tile(0, 1), tile(1, 2)], 512, [])
  const next = await localRaster(bounds, [tile(0, 3), tile(1, 1)], 512, [first])
  assert.equal(next.tiles[1]!.block, first.tiles[0]!.block)
  assert.equal(next.manifest.tiles[1]!.tile_id, first.manifest.tiles[0]!.tile_id)
  assert.equal(first.tiles[1]!.block.pixels![0], 2)
  assert.deepEqual(trimPixelCache([first, next], 0), { logical: 16, unique: 12, resident: 12, limit: 0 })
})

// Minimal atomic-write fixture. Close publishes bytes, abort keeps the prior file.
function storageFixture(t: import('node:test').TestContext) {
  const files = new Map<string, File>()
  const writes: string[] = []
  let fail = ''
  const dir = (prefix: string): unknown => ({
    getDirectoryHandle: async (name: string) => dir(prefix + name + '/'),
    async *entries() {
      for (const path of files.keys()) if (path.startsWith(prefix)) yield [path.slice(prefix.length), { kind: 'file' }]
    },
    removeEntry: async (name: string, options?: { recursive?: boolean }) => {
      files.delete(prefix + name)
      if (options?.recursive) {
        for (const path of files.keys()) if (path.startsWith(prefix + name + '/')) files.delete(path)
      }
    },
    getFileHandle: async (name: string) => {
      const path = prefix + name
      return {
        getFile: async () => {
          const f = files.get(path)
          if (!f) throw new DOMException('missing', 'NotFoundError')
          return f
        },
        createWritable: async () => {
          let staged: File
          return {
            write: async (data: BlobPart) => { staged = new File([data], name) },
            close: async () => {
              if (fail && name.startsWith(fail)) throw new DOMException('full', 'QuotaExceededError')
              files.set(path, staged)
              writes.push(name)
            },
            abort: async () => {},
          }
        },
      }
    },
  })
  Object.defineProperty(navigator, 'storage', { configurable: true, value: {
    getDirectory: async () => dir(''), estimate: async () => ({ usage: 100, quota: 150 }),
  } })
  t.after(() => { Reflect.deleteProperty(navigator, 'storage') })
  return { files, writes, fail: (name: string) => { fail = name } }
}

test('atomic index, incremental disk bytes, quota warning, cold upload, corruption checks and GC', async (t) => {
  const fs = storageFixture(t)
  const store = pixelDraftStore('a', 'doc')
  const first = await localRaster(bounds, [tile(0, 1), tile(1, 2)], 512, [])
  const next = await localRaster(bounds, [tile(0, 1), tile(1, 3)], 512, [first])
  const rasters = new Map([['local-a', first]])
  await store.write('tab', { commands, rasters })
  assert.deepEqual(store.usage!(), { bytes: 8, lowSpace: true })
  rasters.set('local-b', next)
  fs.fail('block-')
  await assert.rejects(store.write('tab', { commands, rasters }), /full/)
  assert.equal(trimPixelCache([first, next], 0).resident, 4, 'unsaved block must stay pinned')
  fs.fail('pending.json')
  await assert.rejects(store.write('tab', { commands, rasters }), /full/)
  const before = await pixelDraftStore('a', 'doc').read('tab')
  assert.deepEqual([...before!.rasters.keys()], ['local-a'])
  assert.equal(await pixelDraftStore('b', 'doc').read('tab'), null)
  assert.equal(await pixelDraftStore('a', 'other').read('tab'), null)
  assert.equal(await pixelDraftStore('a', 'doc').read('other'), null)
  fs.fail('')
  await store.write('tab', { commands, rasters })
  assert.equal(fs.writes.filter((n) => n.startsWith('block-')).length, 3)
  assert.equal(store.usage!().bytes, 12)
  assert.equal(trimPixelCache(rasters.values(), 0).resident, 0)
  const saved = await pixelDraftStore('a', 'doc').read('tab')
  assert.equal(saved!.rasters.get('local-a')!.tiles[0]!.block, saved!.rasters.get('local-b')!.tiles[0]!.block)
  for await (const batch of rasterBatches(next)) assert.deepEqual(batch.tiles.map((x) => x.pixels[0]), [1, 3])
  rasters.delete('local-a')
  await store.write('tab', { commands, rasters })
  assert.equal(fs.files.size, 3)
  const key = [...fs.files.keys()].find((k) => k.endsWith(next.tiles[0]!.block.hash))!
  fs.files.set(key, new File([tile(0, 9).pixels], 'corrupt'))
  await assert.rejects(pixelDraftStore('a', 'doc').read('tab'), /校验/)
  await assert.rejects(readBlock(next.tiles[0]!.block), /校验/)
  await store.write('tab', { commands: [], rasters: new Map() })
  assert.equal(fs.files.size, 1)
  assert.equal(await store.read('tab'), null)
})

test('legacy full raster remains recoverable until replacement index commits', async (t) => {
  const fs = storageFixture(t)
  const prefix = 'creative-image/draft-v1/a/doc/tab/'
  const { pixels, ...rect } = tile(0, 7)
  const manifest = { bounds, tile_edge: 256, tiles: [{ tx: 0, ty: 0, tile_id: 'local-a/0' }] }
  const legacy = { version: 1, commands, assets: { 'local-a': { manifest, tiles: [rect] } } }
  fs.files.set(prefix + 'pending.json', new File([JSON.stringify(legacy)], 'pending.json'))
  fs.files.set(prefix + 'local-a', new File([pixels], 'local-a'))
  const store = pixelDraftStore('a', 'doc')
  const draft = (await store.read('tab'))!
  assert.equal(draft.rasters.get('local-a')!.manifest.tile_edge, 256)
  fs.fail('pending.json')
  await assert.rejects(store.write('tab', draft))
  assert.ok(fs.files.has(prefix + 'local-a'))
  fs.fail('')
  await store.write('tab', draft)
  assert.ok(!fs.files.has(prefix + 'local-a'))
  assert.deepEqual(await readBlock((await store.read('tab'))!.rasters.get('local-a')!.tiles[0]!.block), pixels)
})


test('discard rechecks the selected generation under the lock and never deletes a different draft', async (t) => {
  const fs = storageFixture(t)
  const source = pixelDraftStore('a', 'doc')
  const other = pixelDraftStore('a', 'other')
  const raster = await localRaster(bounds, [tile(0, 1)], 512, [])
  const draft = { commands, rasters: new Map([['local-a', raster]]) }
  await source.write('old', draft)
  await other.write('old', { commands, rasters: new Map() })
  const key = 'creative-image/draft-v1/a/doc/old/pending.json'
  const selected = { tab: 'old', updated: 0, count: 1, label: '置入图片', bytes: 4,
    token: JSON.parse(await fs.files.get(key)!.text()).token }
  let busy = true
  Object.defineProperty(navigator, 'locks', { configurable: true, value: {
    request: async (name: string, options: LockOptions, cb: (lock: object | null) => Promise<void>) => {
      assert.equal(name, 'creative-image:tab-session:old')
      assert.equal(options.ifAvailable, true)
      await cb(busy ? null : {})
    },
  } })
  t.after(() => { Reflect.deleteProperty(navigator, 'locks') })
  const browser = pixelDraftStore('a', 'doc')
  await assert.rejects(browser.claim!(selected, true), /接管/)
  busy = false
  await source.write('old', draft)
  await assert.rejects(browser.claim!(selected, true), /更新/)
  assert.ok(fs.files.has(key))
  selected.token = JSON.parse(await fs.files.get(key)!.text()).token
  await browser.claim!(selected, true)
  assert.equal(fs.files.has(key), false)
  assert.ok(await other.read('old'))
})

test('undo-only pixels can be evicted without entering the draft and never block a durable save', async (t) => {
  const fs = storageFixture(t)
  navigator.storage.estimate = async () => ({ quota: 200 * 1024 ** 2, usage: 0 })
  const store = pixelDraftStore('a', 'doc')
  const current = await localRaster(bounds, [tile(0, 1)], 512, [])
  const skipped = await localRaster(bounds, [tile(0, 2)], 512, [])
  const rasters = new Map([['local-live', current]])
  await store.write('tab', { commands, rasters })
  fs.fail('block-')
  await store.write('tab', { commands, rasters, retained: [skipped] })
  assert.equal(store.usage!().lowSpace, true)
  assert.equal(trimPixelCache([skipped], 0).resident, 4)
  fs.fail('')
  await store.write('tab', { commands, rasters, retained: [skipped] })
  assert.equal(trimPixelCache([skipped], 0).resident, 0)
  assert.equal((await readBlock(skipped.tiles[0]!.block))[0], 2)
  const index = await fs.files.get('creative-image/draft-v1/a/doc/tab/pending.json')!.text()
  assert.ok(!index.includes(skipped.tiles[0]!.block.hash))
  assert.deepEqual([...(await pixelDraftStore('a', 'doc').read('tab'))!.rasters.keys()], ['local-live'])
  await store.write('tab', { commands, rasters })
  assert.equal(fs.files.size, 2, 'session history files are removed on release')
})

test('deferred transform journal pins its source and restores parameters without writing display blocks', async (t) => {
  const fs = storageFixture(t)
  const store = pixelDraftStore('a', 'doc')
  const source = await localRaster(bounds, [tile(0, 1)], 256, [])
  const deferred = { sourceRoot: 'local-source', offset_x: 2, offset_y: 3,
    output: { ...bounds, x: 2, y: 3 }, transform: { tx: 1, ty: 2, pivotX: 0, pivotY: 0,
      rotationRad: 0.2, scaleX: 0.7, scaleY: 0.4 } }
  const result = { deferred, manifest: { ...source.manifest, tiles: [] }, tiles: [] }
  await store.write('tab', { commands, rasters: new Map([['local-source', source], ['local-view', result]]) })
  assert.equal(fs.writes.filter((name) => name.startsWith('block-')).length, 1)
  const restored = await pixelDraftStore('a', 'doc').read('tab')
  assert.deepEqual(restored?.rasters.get('local-view'), result)
  const path = [...fs.files.keys()].find((name) => name.endsWith('/pending.json'))!
  const index = JSON.parse(await fs.files.get(path)!.text())
  assert.equal(index.version, 3)
  index.assets['local-view'].deferred.sourceRoot = 'local-missing'
  fs.files.set(path, new File([JSON.stringify(index)], 'pending.json'))
  await assert.rejects(store.read('tab'), /缺少变换原图/)
})

test('sampled layer commands use a versioned recoverable journal without display blocks', async (t) => {
  const fs = storageFixture(t)
  const store = pixelDraftStore('a', 'doc')
  const source = { manifest_root_id: 'remote-source', pixel_bounds: bounds, scale_x: 0.5,
    scale_y: 0.5, rotation_rad: 0, sampling: { origin_x: 0, origin_y: 0, left: 0, top: 0 } }
  const cmd = { ...commands[0]!, ops: [{ op: 'set_layer_pixels' as const, id: 'photo',
    manifest_root_id: 'remote-source', pixel_bounds: bounds, transform_source: source }] }
  await store.write('tab', { commands: [cmd], rasters: new Map() })
  assert.deepEqual(fs.writes, ['pending.json'])
  assert.equal(JSON.parse(await [...fs.files.values()][0]!.text()).version, 4)
  assert.deepEqual((await store.read('tab'))?.commands, [cmd])
})
