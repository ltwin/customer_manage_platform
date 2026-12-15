import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { gunzipSync } from 'node:zlib'
import { createHash } from 'node:crypto'
import { completeSky } from '../src/creative-scene/world/physicalSky.ts'
import { q5Baselines, q5DarkFailures, q5PairFixture, q5Pixels, q5RegionFailures, q5WallFailures, q5WallMetrics } from './creative-scene-gather-metrics.mjs'
import { cosineHemisphereCPU, FINAL_GATHER_SAMPLE_SLOT as slot, r2PairCPU } from '../src/creative-scene/render/traced/sampling.ts'
import { gatherWeight, safeIrradiance } from '../src/creative-scene/render/traced/finalGather.ts'

test('mirror-board checks every measured region, and the bounce belongs to the colour-bleed fixture', () => {
  const regions = ['mirror', 'ball', 'floor_near']
  const roi = { mirror: { error: 0.06 }, ball: { error: -0.1 }, floor_near: { error: 0.1 } }
  assert.deepEqual(q5RegionFailures('mirror-board', regions, roi), [])
  for (const name of regions) {
    for (const error of [undefined, null, NaN, -0.101]) {
      assert.equal(q5RegionFailures('mirror-board', regions, { ...roi, [name]: { error } }).length, 1)
    }
  }
  assert.equal(q5RegionFailures('color-bleed-detail', ['mirror_bounce'], { mirror_bounce: { error: 0.061 } }).length, 1)
})

test('FG samples are deterministic, separate from all eight shadow dimensions and unit length', () => {
  assert.equal(slot, 16)
  assert.deepEqual(r2PairCPU(4, 7, slot, -2), r2PairCPU(4, 7, slot, 0))
  for (let s = 0; s < 8; s++) assert.notDeepEqual(r2PairCPU(4, 7, slot, 1), r2PairCPU(4, 7, s, 1))
  for (const normal of [[0, 0, -1], [0, 1, 0], [0.8, 0, 0.6]] as const) {
    for (const u of [0, 0.25, 0.9, 1]) {
      const d = cosineHemisphereCPU(normal, u, 0.35)
      assert.ok(Math.abs(Math.hypot(...d) - 1) < 1e-8)
      assert.ok(d.reduce((s, v, i) => s + v * normal[i], 0) >= 0.001 - 1e-9)
    }
  }
})

test('a tilted cosine lobe integrates to (1 + n·ng)/2, including zero samples below the plane', () => {
  let visible = 0
  const count = 16384
  for (let k = 0; k < count; k++) {
    if (cosineHemisphereCPU([0.8, 0, 0.6], ...r2PairCPU(43, 27, slot, k))[2] > 0) visible++
  }
  assert.ok(Math.abs(visible / count - 0.8) < 0.003)
})

test('bilateral guide preserves boundaries, continuous relative depth and finite half floats', () => {
  assert.equal(gatherWeight(0, 0, 1, 1, 1), 1)
  assert.equal(gatherWeight(1, 0, 1, 1, 0), 0)
  assert.equal(gatherWeight(0, 1, 1, 1, 1, false), 0)
  assert.ok(gatherWeight(0, 0, -10, -10.1, 1) >= 0.88)
  assert.ok(Math.abs(gatherWeight(0, 0, -10, -10.2, 1) - Math.exp(-0.5)) < 1e-8)
  assert.ok(gatherWeight(0, 0, 1, 1.08, 1) < 0.001)
  assert.deepEqual([NaN, -Infinity, -1, 0, 70000, Infinity].map(safeIrradiance), [0, 0, 0, 0, 60000, 60000])
})

test('filter compiles with three discrete inputs and releases its placeholder texture', async () => {
  const { FinalGatherFilterNode } = await import('../src/creative-scene/render/traced/finalGather.ts')
  const { WebGPURenderer, Scene, Mesh, BoxGeometry, PerspectiveCamera, RenderTarget, DepthTexture } = await import('three/webgpu')
  const { texture } = await import('three/tsl')
  const renderer = new WebGPURenderer({ canvas: { style: {} } as never })
  Object.assign(renderer, { hasFeature: () => false })
  Object.assign(renderer.backend, { renderer })
  const camera = new PerspectiveCamera()
  const scene = new Scene()
  const raw = new RenderTarget(4, 4)
  const depth = new DepthTexture(4, 4)
  const normals = new RenderTarget(4, 4, { depthTexture: depth })
  Object.assign(depth, { renderTarget: normals })
  const filter = new FinalGatherFilterNode({ outputTextureNode: texture(raw.texture) } as never, texture(depth), texture(normals.texture), camera)
  let released = false
  filter.renderTarget.texture.addEventListener('dispose', () => { released = true })
  const mesh = new Mesh(new BoxGeometry(), filter.material)
  const builder = renderer.backend.createNodeBuilder(mesh, renderer)
  Object.assign(builder, { scene, camera, material: filter.material, lightsNode: renderer.lighting.getNode(scene) })
  builder.build()
  assert.equal(builder.fragmentShader.match(/: texture_(?:depth_)?2d/g)?.length, 3)
  assert.doesNotMatch(builder.fragmentShader, /textureSample\(/)
  assert.equal(filter.material.userData.watchPipeline, true)
  filter.dispose()
  assert.ok(released)
  mesh.geometry.dispose()
  normals.dispose()
  raw.dispose()
})

test('manual lit export replaces fallback flags while clay and line preserve the previous notice', async () => {
  const { nextFinalGatherFallbackNote, tracedFallbackNotice, FINAL_GATHER_FALLBACK_NOTICE, SHADOW_FALLBACK_NOTICE, TRACED_BOTH_FALLBACK_NOTICE } =
    await import('../src/creative-scene/state/sceneStore.ts')
  const failed = nextFinalGatherFallbackNote(false, ['lit'], [{}, { finalGatherFallback: true }])
  assert.ok(failed)
  assert.ok(nextFinalGatherFallbackNote(failed, ['clay', 'line'], [{}]))
  assert.equal(nextFinalGatherFallbackNote(failed, ['lit'], [{}]), false)
  assert.equal(tracedFallbackNotice(false, false), null)
  assert.equal(tracedFallbackNotice(false, true), FINAL_GATHER_FALLBACK_NOTICE)
  assert.equal(tracedFallbackNotice(true, false), SHADOW_FALLBACK_NOTICE)
  assert.equal(tracedFallbackNotice(true, true), TRACED_BOTH_FALLBACK_NOTICE)
  for (const shadow of [true, false]) {
    for (const gather of [true, false]) {
      assert.equal(tracedFallbackNotice(shadow, gather, true), '本次出图已改用屏幕空间光照与反射，画面效果可能有所变化')
    }
  }
  assert.doesNotMatch(FINAL_GATHER_FALLBACK_NOTICE + TRACED_BOTH_FALLBACK_NOTICE, /shader|WGSL|GPU|pipeline|error/i)
})

test('Q5 rejects missing or changed manifests and originals', async () => {
  await assert.rejects(q5Baselines(undefined, (path: URL) => readFile(new URL('missing-q5-file', path))), /ENOENT/)
  for (const file of ['q5-quality.json', 'q5-pairs.json', 'thin-wall-q4.png', 'mirror-board-q5.png']) {
    const changed = (path: URL) => path.pathname.endsWith(file) ? Buffer.from('changed') : readFile(path)
    await assert.rejects(q5Baselines(undefined, changed), new RegExp('SHA-256 mismatch: .*' + file))
  }
})

test('Q5 pairs reject a raw sky, shifted camera or empty measurement area', async () => {
  const fixture = async (name: string) => JSON.parse(await readFile(new URL('fixtures/scene-reference/' + name + '.json', import.meta.url), 'utf8'))
  const scene = await fixture('thin-wall')
  const regions = (await fixture('gi-regions'))['thin-wall']
  assert.throws(() => q5PairFixture('thin-wall', scene, regions), /physical sky/)
  scene.environment.sky = completeSky(scene.environment.sky)
  scene.render.engine = 'realtime_gi'
  const camera = scene.objects.find((o: { kind: string }) => o.kind === 'camera')
  camera.camera.exposure_compensation = 0
  q5PairFixture('thin-wall', scene, regions)
  assert.throws(() => q5PairFixture('thin-wall', scene, { ...regions, corner: [0, 0, 0, 0] }), /regions changed/)
  camera.transform.position[0] += 0.01
  assert.throws(() => q5PairFixture('thin-wall', scene, regions), /camera/)
})

test('M1 checks the filtered 16f and 64f peaks independently, plus the original 64f mean bounds', async () => {
  const { quality } = await q5Baselines()
  const m = quality.scenes['dark-room']
  const q2 = m.baseline
  assert.equal(q2.peak, 0.22399576008319855)
  const original = q5DarkFailures(m, q2)
  assert.equal(original.length, 3)
  assert.match(original[0], /16f M1 peak/)
  assert.match(original[1], /64f M1 peak/)
  assert.match(original[2], /64f mean/)
  for (const n of [16, 64]) Object.assign(m.trials[n].perFrame, { peak: q2.peak, mean: 0.012 })
  assert.deepEqual(q5DarkFailures(m, q2), []) // raw peakSample and the other filter order still fail
  assert.match(q5DarkFailures(m, { ...q2, mean: 0.011 })[0], /64f mean/)
  for (const n of [16, 64]) {
    const p = m.trials[n].perFrame
    p.peak = q2.peak + Number.EPSILON
    p.mean = p.peak / (384 * 256)
    assert.match(q5DarkFailures(m, q2)[0], new RegExp(n + 'f M1 peak'))
    p.peak = q2.peak
  }
  m.trials[16].perFrame.pixels--
  m.trials[64].perFrame.roi.corner.pixels = 0
  assert.equal(q5DarkFailures(m, q2).length, 2)
  m.trials[64].perFrame.peak = NaN
  assert.match(q5DarkFailures(m, q2)[1], /invalid mask or filtered values/)
  assert.ok(q5DarkFailures({ ...m, trials: {} }, q2).length)
})

test('M2/M3 recompute Q4 and the failed first Q5 from the archived 2K bytes', async () => {
  const { originals } = await q5Baselines()
  const { q4, initial } = originals['thin-wall']
  const base = q5WallMetrics(q5Pixels(q4))
  const first = q5WallMetrics(q5Pixels(initial))
  assert.deepEqual(q5WallFailures(base, base), [])
  assert.equal(q5WallFailures(first, base).length, 3)
  assert.deepEqual(base.segments.map((s: { y: number }) => s.y), Array.from({ length: 46 }, (_, i) => 224 + 16 * i))
  assert.deepEqual([base.worst.y, first.worst.y], [784, 864])
  const readings = [base.top, first.top, base.foot, first.foot, base.worst, first.worst]
  assert.deepEqual(readings.map((r) => r.delta.toFixed(4)), ['6.5633', '36.5869', '-5.5464', '14.3414', '0.4343', '15.6691'])
  assert.throws(() => q5Pixels(q4.subarray(0, -12)), /incomplete PNG/)
  assert.throws(() => q5WallMetrics(Buffer.alloc(0)), /invalid wall image/)
})

test('M2/M3 compare signed integer sums even if a new bright edge rounds to zero or moves', () => {
  const image = Buffer.alloc(2048 * 1365 * 4, Buffer.from([100, 100, 100, 255]))
  const alter = (x: number, y: number, rgb: number[]) => image.set(rgb, 4 * (y * 2048 + x))
  const flat = q5WallMetrics(image)
  // 2126 * 3 - 7152 + 722 = -52. The opposite is positive but rounds to 0.0000 Y8.
  alter(1380, 995, [103, 99, 101])
  const dark = q5WallMetrics(image)
  assert.ok(dark.foot.numerator < 0)
  assert.deepEqual(q5WallFailures(flat, dark), [])
  alter(1395, 138, [97, 101, 99])
  alter(1380, 995, [97, 101, 99])
  alter(1390, 864, [97, 101, 99])
  const bright = q5WallMetrics(image)
  assert.equal(bright.top.delta.toFixed(4), '0.0000')
  assert.equal(bright.foot.numerator, 52)
  assert.equal(bright.worst.y, 864)
  assert.equal(bright.worst.numerator, 104)
  assert.equal(q5WallFailures(bright, dark).length, 3)
})


test('Q5 frozen physical controls keep the original opaque mask and independent dark control', async () => {
  const root = new URL('../../.lti/features/2026-12-03-scene-render-quality/features/2026-12-09-scene-pixel-final-gather/discovery/research/reference/', import.meta.url)
  async function read(name: string, sha: string): Promise<(number | null)[]> {
    const bytes = gunzipSync(await readFile(new URL(name+'.json.gz',root)))
    assert.equal(createHash('sha256').update(bytes).digest('hex'),sha)
    const values = JSON.parse(bytes.toString())
    assert.equal(values.length,384*256)
    return values
  }
  const old = await read('thin-wall-256','e69f4deb0ca9aa12f1a29c98e50575036402bdad3b9e322e49d0769cd24ff14d')
  const fine = await read('thin-wall-2048','96bf06c6065faa8eb7f6a6a553d08fe6a66a95365c0272576b4c79a58633eda2')
  const dark = await read('dark-room-256','171702e94b49572aaebdb16c69543d1981e7aac1430def461485ae935f6d00c9')
  assert.equal(fine.filter(v=>v!==null).length,93380)
  assert.ok(fine.every((v,i) => v===null ? old[i]===null : old[i]!==null && Number.isFinite(v) && v>=0))
  assert.ok(dark.every(v => v===0))
})
