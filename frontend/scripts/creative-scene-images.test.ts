import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { NoColorSpace, SRGBColorSpace, type Texture } from 'three'
import type { WebGPURenderer } from 'three/webgpu'
import type { Scene } from '../src/creative-scene/api.ts'
import {
  acquireTexture,
  budgetUsed,
  builtinTextureURL,
  fetchTimeoutMs,
  forgetLocalImage,
  imageBudget,
  imagePlatform,
  imageStatus,
  loadSceneImages,
  provideLocalImage,
  ormKey,
  releaseTexture,
  resetImages,
  scaled,
  sceneTextureKeys,
  textureBytes,
  textureKeys,
  textureSources,
  type Layer,
  type Picture,
} from '../src/creative-scene/materials/images.ts'
import { TraceMaps } from '../src/creative-scene/render/trace/maps.ts'
import { materialEntry } from '../src/creative-scene/materials/catalog.ts'

// materials/images.ts with the browser stood in for: fetching gives the
// revision back as the file, decoding makes a picture named after it, and
// gates hold a decode until a test opens them.

type Fake = Picture & { name: string; closed: boolean }
const fake = (name: string, width: number, height: number): Fake => ({ name, width, height, closed: false, close() { this.closed = true } })

let decodes: string[] = []
let composed: (string | null)[][] = []
let failing = new Set<string>()
let hanging = new Set<string>()
let made: Fake[] = []
let sizes: Record<string, [number, number]> = {}
let gates = new Map<string, Promise<void>>()
let decodingNow = 0
let mostAtOnce = 0

let fetched: string[] = []
imagePlatform.fetch = async (revision) => {
  fetched.push(revision)
  if (failing.has(revision)) throw new Error('HTTP 404')
  if (hanging.has(revision)) return new Promise<never>(() => {})
  return new Blob([revision])
}
imagePlatform.decode = async (blob) => {
  const revision = await blob.text()
  decodes.push(revision)
  decodingNow++
  mostAtOnce = Math.max(mostAtOnce, decodingNow)
  await gates.get(revision)
  decodingNow--
  const [w, h] = sizes[revision] ?? [2, 2]
  const picture = fake(revision, w, h)
  made.push(picture)
  return picture
}
imagePlatform.compose = async (layers: readonly (Layer | null)[], width, height) => {
  composed.push(layers.map((l) => l && `${(l.picture as Fake).name}.${l.channel}`))
  return fake('composite', width, height)
}
imagePlatform.placeholder = (rgba) => ({ width: 1, height: 1, rgba })

function fresh(t: TestContext) {
  resetImages()
  fetched = []
  decodes = []
  composed = []
  failing = new Set()
  hanging = new Set()
  made = []
  sizes = {}
  gates = new Map()
  decodingNow = 0
  mostAtOnce = 0
  t.mock.timers.reset()
  t.mock.timers.enable({ apis: ['setTimeout'] })
}

/** Lets every pending promise run; setImmediate is not mocked. */
async function flush() {
  for (let i = 0; i < 30; i++) await new Promise((r) => setImmediate(r))
}

function gate(revision: string): () => void {
  let open!: () => void
  gates.set(revision, new Promise<void>((r) => (open = r)))
  return open
}

const shown = (t: Texture) => (t.image as Fake).name ?? 'placeholder'
const disposals = (t: Texture) => {
  const n = { count: 0 }
  t.addEventListener('dispose', () => n.count++)
  return n
}
/** A device uploads the texture as it is now. */
const upload = (t: Texture) => t.onUpdate?.(t)

const sceneOf = (...slots: Record<string, unknown>[]) =>
  ({ objects: slots.map((maps, i) => ({ id: `o${i}`, material_slots: { main: { preset: 'principled@1', params: {}, maps } } })) }) as unknown as Pick<Scene, 'objects'>
const img = (id: string, channel?: string) => ({ content_revision_id: id, ...(channel ? { channel } : {}) })

test('a texture is one object from the first ask to the last release, freed a moment after', async (t) => {
  fresh(t)
  const a = acquireTexture('color:ccr_a')
  assert.equal(shown(a), 'placeholder', 'a placeholder until the image is here')
  assert.equal(acquireTexture('color:ccr_a'), a)
  await flush()
  assert.equal(shown(a), 'ccr_a', 'the same object shows the image')
  const disposed = disposals(a)
  releaseTexture('color:ccr_a')
  t.mock.timers.tick(5000)
  assert.equal(disposed.count, 0, 'still held once')
  releaseTexture('color:ccr_a')
  t.mock.timers.tick(999)
  acquireTexture('color:ccr_a')
  releaseTexture('color:ccr_a')
  t.mock.timers.tick(999)
  assert.equal(disposed.count, 0, 'asked for again within the moment: kept')
  t.mock.timers.tick(1)
  assert.equal(disposed.count, 1)
  assert.equal(budgetUsed(), 0, 'its bytes back in the budget')
  assert.notEqual(acquireTexture('color:ccr_a'), a, 'a new one after it is freed')
  await flush()
  assert.deepEqual(decodes, ['ccr_a', 'ccr_a'])
})

test('one image as base colour and as roughness: two textures in their own colour spaces, whatever order they load in', async (t) => {
  const keys = textureKeys({ maps: { base_color: img('ccr_a'), roughness: img('ccr_a') } })
  assert.deepEqual(keys, { color: 'color:ccr_a', orm: 'orm:-|ccr_a.r|-' })
  const outcomes = []
  for (const order of [[keys.color!, keys.orm!], [keys.orm!, keys.color!]]) {
    fresh(t)
    for (const k of order) acquireTexture(k)
    await flush()
    const color = acquireTexture(keys.color!)
    const orm = acquireTexture(keys.orm!)
    assert.notEqual(color, orm)
    outcomes.push({ color: [shown(color), color.colorSpace], orm: [shown(orm), orm.colorSpace], decodes, composed })
  }
  assert.deepEqual(outcomes[0], outcomes[1])
  assert.deepEqual(outcomes[0], {
    color: ['ccr_a', SRGBColorSpace],
    orm: ['composite', NoColorSpace],
    decodes: ['ccr_a'],
    composed: [[null, 'ccr_a.r', null]],
  })
})

test('an ORM keys by its sources and their channels; a standard ORM is its image as it is', async (t) => {
  fresh(t)
  const standard = ormKey(img('ccr_orm', 'r'), img('ccr_orm', 'g'), img('ccr_orm', 'b'))!
  const swapped = ormKey(img('ccr_orm', 'g'), img('ccr_orm', 'r'), img('ccr_orm', 'b'))!
  assert.equal(standard, 'orm:ccr_orm.r|ccr_orm.g|ccr_orm.b')
  assert.notEqual(swapped, standard)
  assert.equal(ormKey(undefined, img('ccr_r'), undefined), 'orm:-|ccr_r.r|-', 'a channel defaults to r; a missing map is -')
  assert.equal(ormKey(undefined, undefined, undefined), null)
  const s = acquireTexture(standard)
  const w = acquireTexture(swapped)
  await flush()
  assert.equal(shown(s), 'ccr_orm', 'no composite')
  assert.equal(shown(w), 'composite')
  assert.deepEqual(composed, [['ccr_orm.g', 'ccr_orm.r', 'ccr_orm.b']])
  assert.deepEqual(decodes, ['ccr_orm'], 'one image decoded once')
})

test('over the budget: textures are admitted in the order asked for, the rest keep their placeholder and are listed', async (t) => {
  fresh(t)
  const budget = imageBudget.bytes
  t.after(() => (imageBudget.bytes = budget))
  sizes = { ccr_a: [4, 4], ccr_b: [4, 4], ccr_c: [4, 4] }
  imageBudget.bytes = 2 * textureBytes(4, 4)
  const openA = gate('ccr_a')
  const [a, b, c] = ['ccr_a', 'ccr_b', 'ccr_c'].map((r) => acquireTexture(`color:${r}`))
  await flush()
  assert.deepEqual([shown(a), shown(b), shown(c)], ['placeholder', 'placeholder', 'placeholder'], 'b and c wait for a, asked first')
  openA()
  await flush()
  assert.deepEqual([shown(a), shown(b), shown(c)], ['ccr_a', 'ccr_b', 'placeholder'])
  assert.deepEqual(imageStatus.getState().over, ['color:ccr_c'])
  await assert.rejects(loadSceneImages(sceneOf({ base_color: img('ccr_a') }, { base_color: img('ccr_c') })), /ccr_c 超出贴图显存预算/)
  releaseTexture('color:ccr_a')
  t.mock.timers.tick(1000)
  await flush()
  assert.equal(shown(c), 'ccr_c', 'admitted once a is freed')
  assert.deepEqual(imageStatus.getState().over, [])
  assert.equal(budgetUsed(), 2 * textureBytes(4, 4))
})

test('a failure names the image, and is tried again the next time', async (t) => {
  fresh(t)
  failing.add('ccr_bad')
  const bad = acquireTexture('color:ccr_bad')
  await flush()
  assert.equal(shown(bad), 'placeholder')
  assert.match(imageStatus.getState().failed['color:ccr_bad'], /图片 ccr_bad 加载失败（HTTP 404）/)
  await assert.rejects(loadSceneImages(sceneOf({ base_color: img('ccr_a') }, { normal: img('ccr_bad') })), /ccr_bad/)
  t.mock.timers.tick(1000)
  failing.clear()
  const hold = await loadSceneImages(sceneOf({ base_color: img('ccr_bad') }))
  assert.equal(shown(bad), 'ccr_bad')
  assert.deepEqual(imageStatus.getState().failed, {})
  hold.release()
})

test('pixels are let go once uploaded; a device that comes later has them decoded again', async (t) => {
  fresh(t)
  const a = acquireTexture('color:ccr_a')
  const disposed = disposals(a)
  upload(a)
  await flush()
  assert.equal(disposed.count, 1, 'the placeholder was uploaded: rebuilt for the real size')
  const first = a.image as Fake
  upload(a)
  t.mock.timers.tick(1)
  await flush()
  assert.ok(first.closed, 'closed after the upload')
  assert.equal(shown(a), 'placeholder', 'devices that have it keep it; the image is not uploaded again')

  // An offscreen device waits for the scene's images, held until it closes.
  const hold = await loadSceneImages(sceneOf({ base_color: img('ccr_a') }))
  const second = a.image as Fake
  assert.equal(shown(a), 'ccr_a')
  assert.equal(disposed.count, 1, 'no device has the placeholder: nothing rebuilt')
  upload(a)
  t.mock.timers.tick(1)
  await flush()
  assert.ok(!second.closed, 'held')
  hold.release()
  await flush()
  assert.ok(second.closed)

  // A device that uploads the placeholder has the image decoded again, and the texture rebuilt.
  upload(a)
  await flush()
  assert.equal(shown(a), 'ccr_a')
  assert.equal(disposed.count, 2)
  assert.deepEqual(decodes, ['ccr_a', 'ccr_a', 'ccr_a'])
})

test('at most four images are fetched and decoded at once', async (t) => {
  fresh(t)
  const revisions = ['ccr_1', 'ccr_2', 'ccr_3', 'ccr_4', 'ccr_5', 'ccr_6']
  const opens = revisions.map(gate)
  for (const r of revisions) acquireTexture(`normal:${r}`)
  await flush()
  assert.equal(decodes.length, 4)
  for (const open of opens) {
    open()
    await flush()
  }
  assert.equal(decodes.length, 6)
  assert.equal(mostAtOnce, 4)
})

test('a scene samples the principled slots\' maps, each texture once, sorted', () => {
  const scene = sceneOf({ base_color: img('ccr_b'), metalness: img('ccr_m', 'b') }, { base_color: img('ccr_a'), normal: img('ccr_n') }, { base_color: img('ccr_b') })
  ;(scene.objects[0].material_slots as Record<string, unknown>).brick = { preset: 'stone_brick@1', params: {}, maps: { base_color: img('ccr_x') } }
  assert.deepEqual(sceneTextureKeys(scene), ['color:ccr_a', 'color:ccr_b', 'normal:ccr_n', 'orm:-|-|ccr_m.b'])
})

test('a built-in textured material samples its own files, its ORM as it is; a failure names the material, not the status', async (t) => {
  fresh(t)
  const wood = materialEntry('wood_floor@1')!
  const src = (k: 'base_color' | 'normal' | 'ao') => `tex:${wood.maps![k]!.file}`
  const scene = { objects: [{ id: 'o', material_slots: { main: { preset: 'wood_floor@1', params: {} } } }] } as unknown as Pick<Scene, 'objects'>
  const keys = sceneTextureKeys(scene)
  assert.deepEqual(keys, [`color:${src('base_color')}`, `normal:${src('normal')}`, `orm:${src('ao')}.r|${src('ao')}.g|${src('ao')}.b`])
  assert.deepEqual(textureSources(keys[2]), [src('ao')])

  // The ARM file is a standard ORM: used as it comes, nothing composed.
  const hold = await loadSceneImages(scene)
  assert.deepEqual(composed, [])
  hold.release()

  t.mock.timers.tick(1000)
  resetImages()
  failing.add(src('base_color'))
  await assert.rejects(loadSceneImages(scene), (err: Error) => err.message.includes('内置贴图「木地板」加载失败') && !err.message.includes('HTTP'))
  assert.equal(builtinTextureURL(wood.maps!.base_color!.file), `/api/v1/creative/scene-textures/${wood.maps!.base_color!.file}`)
})

test('the traced arrays count in the budget: a grown one old and new both till copied, a key whose array does not fit is over', async (t) => {
  fresh(t)
  const budget = imageBudget.bytes
  t.after(() => (imageBudget.bytes = budget))
  sizes = { ccr_a: [4, 4], ccr_b: [4, 4], ccr_c: [4, 4] }
  const keys = ['color:ccr_a', 'color:ccr_b', 'color:ccr_c']
  const images = 3 * textureBytes(4, 4)
  // A layer 8² as the arrays have it; the third key grows the array from two layers to three.
  const [two, three] = [2, 3].map((n) => n * textureBytes(8, 8))
  const device = { initTexture() {}, getRenderTarget: () => null, setRenderTarget() {}, copyTextureToTexture() {}, render() {} } as unknown as WebGPURenderer
  const traced = async () => {
    const maps = new TraceMaps(() => device, 8, 256)
    maps.update(keys)
    await flush()
    maps.update(keys)
    return maps
  }

  imageBudget.bytes = images + two + three - 1
  const short = await traced()
  assert.deepEqual(short.over, ['color:ccr_c'], 'the three-layer array does not fit beside the two-layer one it is copied from')
  assert.deepEqual(keys.map((k) => short.layerOf(k)), [0, 1, -1])
  assert.equal(budgetUsed(), images + two)
  short.dispose()
  assert.equal(budgetUsed(), images, 'its array given back')

  imageBudget.bytes = images + two + three
  const enough = await traced()
  assert.deepEqual(enough.over, [])
  assert.deepEqual(keys.map((k) => enough.layerOf(k)), [0, 1, 2])
  assert.equal(budgetUsed(), images + three, 'the two-layer array given back once copied')
  enough.dispose()
  assert.equal(budgetUsed(), images)
})

test('a texture freed while its image is decoding closes the pixels once they come', async (t) => {
  fresh(t)
  const open = gate('ccr_a')
  acquireTexture('color:ccr_a')
  await flush()
  releaseTexture('color:ccr_a')
  t.mock.timers.tick(1000)
  open()
  await flush()
  assert.deepEqual(made.map((p) => [p.name, p.closed]), [['ccr_a', true]])
  assert.equal(budgetUsed(), 0)
})

test('an original that does not come fails in time, not holding up those asked for after it', async (t) => {
  fresh(t)
  hanging.add('ccr_slow')
  const slow = acquireTexture('color:ccr_slow')
  const next = acquireTexture('color:ccr_next')
  await flush()
  assert.equal(shown(next), 'placeholder', 'admitted in the order asked for')
  t.mock.timers.tick(fetchTimeoutMs)
  await flush()
  assert.equal(shown(next), 'ccr_next')
  assert.equal(shown(slow), 'placeholder')
  assert.match(imageStatus.getState().failed['color:ccr_slow'], /ccr_slow 加载失败（原图下载超时）/)
})

test('resetImages cancels hanging fetch timers and clears queued decode slots', async (t) => {
  fresh(t)
  for (let i = 1; i <= 5; i++) {
    hanging.add(`ccr_hang_${i}`)
    acquireTexture(`color:ccr_hang_${i}`)
  }
  await flush()
  // Four slots are occupied and one is waiting; resetImages clears both the slots and their 120 s timers.
  resetImages()
  hanging.clear()
  const afterReset = acquireTexture('color:ccr_after')
  await flush()
  assert.equal(shown(afterReset), 'ccr_after')
  t.mock.timers.tick(fetchTimeoutMs * 2)
  await flush()
  assert.deepEqual(imageStatus.getState().failed, {})
})

test('a traced image that failed is asked for again once the page has loaded it', async (t) => {
  fresh(t)
  failing.add('ccr_bad')
  const device = { initTexture() {}, getRenderTarget: () => null, setRenderTarget() {}, copyTextureToTexture() {}, render() {} } as unknown as WebGPURenderer
  const maps = new TraceMaps(() => device, 8, 256)
  t.after(() => maps.dispose())
  maps.update(['color:ccr_bad'])
  await flush()
  maps.update(['color:ccr_bad'])
  assert.equal(maps.layerOf('color:ccr_bad'), -1)
  assert.equal(maps.pending, 0, 'nothing to wait for')
  failing.delete('ccr_bad')
  const hold = await loadSceneImages(sceneOf({ base_color: img('ccr_bad') }))
  await flush()
  assert.equal(maps.update(['color:ccr_bad']), true)
  assert.equal(maps.layerOf('color:ccr_bad'), 0, 'written once the page has it')
  hold.release()
})

test('an ORM layer smaller than the others is scaled up as linear filtering samples it: at pixel centres, edges held', () => {
  // 2×1 → 4×1: the outer pixels hold the edge texels, the inner two lie a quarter and three quarters between.
  const row = [0, 100, 200, 255, 200, 0, 40, 255]
  const out = [...scaled(row, 2, 1, 4, 1)]
  assert.deepEqual(out.filter((_, i) => i % 4 === 0), [0, 50, 150, 200])
  assert.deepEqual(out.filter((_, i) => i % 4 === 1), [100, 75, 25, 0])
  assert.deepEqual([...scaled(row, 2, 1, 2, 1)], row, 'the same size: as it was')
})

test('an image the editor has itself is decoded from its own file, not downloaded (scene-glb-import thumbnails)', async (t) => {
  fresh(t)
  provideLocalImage('ccr_local', new Blob(['ccr_local']))
  const a = acquireTexture('color:ccr_local')
  await flush()
  assert.equal(shown(a), 'ccr_local')
  assert.deepEqual(fetched, [])
  releaseTexture('color:ccr_local')
  t.mock.timers.tick(60_000)
  await flush()
  forgetLocalImage('ccr_local')
  const b = acquireTexture('color:ccr_local')
  await flush()
  assert.equal(shown(b), 'ccr_local')
  assert.deepEqual(fetched, ['ccr_local'], 'once forgotten, it is downloaded as any other')
})
