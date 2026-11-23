import test from 'node:test'
import assert from 'node:assert/strict'
import {
  BufferAttribute,
  BufferGeometry,
  Group,
  Matrix4,
  Mesh,
  Ray,
  Raycaster,
  Scene,
  SkinnedMesh,
  SphereGeometry,
  TorusKnotGeometry,
  Vector3,
} from 'three'
import { MeshBVH, SAH } from 'three-mesh-bvh'
import { MeshoptSimplifier } from 'meshoptimizer'
import { buildSegment, type GeometryData } from '../src/creative-scene/render/trace/build.worker.ts'
import { TraceLayer, MATERIAL_WORD } from '../src/creative-scene/render/trace/layer.ts'
import { encodeNormal } from '../src/creative-scene/render/trace/normals.ts'
import { TraceBase, type TraceStatus } from '../src/creative-scene/render/trace/base.ts'
import { geometryData, type Builds, type Built, type Source } from '../src/creative-scene/render/trace/pool.ts'
import { makeMaterial } from '../src/creative-scene/materials/instances.ts'
import type { SlotMaterial } from '../src/creative-scene/materials/resolve.ts'
import { gpuTestHooks, type SceneGPU } from '../src/creative-scene/render/gpu.ts'
import { liveTraceKey, type Posed } from '../src/creative-scene/rig/skin.ts'
import { REFIT_TRIANGLES } from '../src/creative-scene/render/trace/capacity.ts'
import type { BuildKind } from '../src/creative-scene/render/trace/cache.ts'
import { BoxGeometry } from 'three'
import { liveEdgesOf } from '../src/creative-scene/objects/wireframe.ts'

// scene-pose-mode (Task 6.1): in-place segment refit (original and proxy via
// sources), exclusive live segments during bone drag, over-budget culling, and
// post-drag rebuild handoff (confirm, cancel, late worker, deletion).

const bvhOptions = { strategy: SAH, targetLeafSize: 10, maxDepth: 40 } as const

function dataOf(g: BufferGeometry): GeometryData {
  return {
    positions: Float32Array.from(g.attributes.position.array),
    normals: g.attributes.normal ? Float32Array.from(g.attributes.normal.array) : null,
    colors: g.attributes.color ? Float32Array.from(g.attributes.color.array) : null,
    colorSize: g.attributes.color?.itemSize ?? 0,
    uvs: g.attributes.uv ? Float32Array.from(g.attributes.uv.array) : null,
    index: g.index ? Uint32Array.from(g.index.array) : null,
    groups: g.groups.map(({ start, count }) => ({ start, count })),
  }
}

/** CPU mirror of the GPU BVH traversal, honoring transform.visible (word 32). */
function traceCPU(layer: TraceLayer, origin: Vector3, direction: Vector3): { dist: number; row: number } | null {
  const { nodes: n32, index, vertices, transforms: t32 } = layer.arrays
  const f32 = new Float32Array(n32.buffer)
  const n16 = new Uint16Array(n32.buffer)
  const vf = new Float32Array(vertices.buffer)
  const tf = new Float32Array(t32.buffer)
  let best: { dist: number; row: number } | null = null
  const hitsBox = (i: number, o: Vector3, d: Vector3) => {
    let t0 = 0
    let t1 = Infinity
    for (let a = 0; a < 3; a++) {
      const inv = 1 / d.getComponent(a)
      let tn = (f32[i * 8 + a] - o.getComponent(a)) * inv
      let tf2 = (f32[i * 8 + 3 + a] - o.getComponent(a)) * inv
      if (tn > tf2) [tn, tf2] = [tf2, tn]
      t0 = Math.max(t0, tn)
      t1 = Math.min(t1, tf2)
    }
    return t0 <= t1
  }
  const tri = new Vector3()
  const [a, b, c] = [new Vector3(), new Vector3(), new Vector3()]
  const blas = (root: number, slot: number) => {
    if (t32[slot * 36 + 32] === 0) return
    const inv = new Matrix4().fromArray(tf, slot * 36 + 16)
    const o = origin.clone().applyMatrix4(inv)
    const d = direction.clone().transformDirection(inv)
    const ray = new Ray(o, d)
    const world = new Matrix4().fromArray(tf, slot * 36)
    const stack = [root]
    while (stack.length) {
      const i = stack.pop()!
      if (!hitsBox(i, o, d)) continue
      if (n16[i * 16 + 15] === 0xffff) {
        for (let t = n32[i * 8 + 6], end = t + n16[i * 16 + 14]; t < end; t++) {
          const v = (k: number, out: Vector3) => out.set(vf[index[3 * t + k] * 4], vf[index[3 * t + k] * 4 + 1], vf[index[3 * t + k] * 4 + 2])
          if (!ray.intersectTriangle(v(0, a), v(1, b), v(2, c), false, tri)) continue
          const dist = tri.applyMatrix4(world).distanceTo(origin)
          if (!best || dist < best.dist) best = { dist, row: t32[slot * 36 + MATERIAL_WORD] }
        }
      } else stack.push(i + 1, i + n32[i * 8 + 6])
    }
  }
  const stack = [0]
  while (stack.length) {
    const i = stack.pop()!
    if (!hitsBox(i, origin, direction)) continue
    if (n32[i * 8 + 7] >>> 24 === 0xff) blas(n32[i * 8 + 6], n32[i * 8 + 7] & 0xffffff)
    else stack.push(i + 1, i + n32[i * 8 + 6])
  }
  return best
}

/** Deterministic non-rigid deformation (bend + twist + shift) for refit verification. */
function deformGeometry(g: BufferGeometry, shiftX: number, twist: number): BufferGeometry {
  const out = g.clone()
  const pos = out.attributes.position as BufferAttribute
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i)
    const y = pos.getY(i)
    const z = pos.getZ(i)
    const angle = twist * y
    const c = Math.cos(angle)
    const s = Math.sin(angle)
    pos.setXYZ(i, x * c - z * s + shiftX, y * 1.15 + 0.1 * x * x, x * s + z * c)
  }
  out.computeVertexNormals()
  out.computeBoundingBox()
  return out
}

/** Compares every node's 6 bounding box floats in a placed segment against a reference MeshBVH. */
function assertNodesMatch(layer: TraceLayer, key: string, refBVH: MeshBVH, label: string) {
  const placed = layer.placed.get(key)!
  const roots = (refBVH as unknown as { _roots: ArrayBuffer[] })._roots
  assert.equal(placed.rootBases.length, roots.length, `${label}: root count`)
  const lf = new Float32Array(layer.arrays.nodes.buffer)
  for (let r = 0; r < roots.length; r++) {
    const rf = new Float32Array(roots[r])
    const nodeCount = rf.length / 8
    const base = placed.rootBases[r]
    for (let n = 0; n < nodeCount; n++) {
      for (let k = 0; k < 6; k++) {
        const got = lf[(base + n) * 8 + k]
        const want = rf[n * 8 + k]
        assert.ok(Math.abs(got - want) < 1e-5, `${label}: root ${r} node ${n} bound[${k}] ${got} != ${want}`)
      }
    }
    // Root bounds buffer kept for ClusteredBVH.refit matches root node 0.
    const bf = new Float32Array(placed.bounds[r])
    for (let k = 0; k < 6; k++) {
      assert.ok(Math.abs(bf[k] - rf[k]) < 1e-5, `${label}: root ${r} cached bound[${k}]`)
    }
  }
}

test('refitSegment on original precision matches three-mesh-bvh refit node-by-node (multi-group)', () => {
  const base = new SphereGeometry(0.8, 16, 12)
  const half = Math.floor(base.index!.count / 6) * 3
  base.addGroup(0, half, 0)
  base.addGroup(half, base.index!.count - half, 1)

  const seg = buildSegment({ build: { kind: 'original' }, geometry: dataOf(base), epsilon: 0 })
  assert.equal(seg.sources, null, 'original segment has no proxy sources')
  assert.equal(seg.roots.length, 2)

  // Reference MeshBVH built with the exact same options on a clone.
  const refGeo = base.clone()
  const refBVH = new MeshBVH(refGeo, bvhOptions)

  const layer = new TraceLayer(2 ** 31, 'test')
  layer.commit('sphere', seg, 2)
  layer.setInstances([{ matrixWorld: new Matrix4(), segment: 'sphere', rows: [1, 2] }])

  // Deform both geometries identically.
  const deformed = deformGeometry(base, 1.75, 0.9)
  ;(refGeo.attributes.position.array as Float32Array).set(deformed.attributes.position.array as Float32Array)
  refBVH.refit()

  const pos = deformed.attributes.position.array as Float32Array
  const norm = deformed.attributes.normal.array as Float32Array
  assert.equal(layer.refitSegment('sphere', pos, norm), true)
  layer.refitTop()

  assertNodesMatch(layer, 'sphere', refBVH, 'original multi-group')

  // Verify vertices and encoded normals were written.
  const p = layer.placed.get('sphere')!
  const vf = new Float32Array(layer.arrays.vertices.buffer)
  for (let v = 0; v < p.vertices.count; v++) {
    const at = (p.vertices.start + v) * 4
    assert.equal(vf[at], pos[3 * v])
    assert.equal(vf[at + 1], pos[3 * v + 1])
    assert.equal(vf[at + 2], pos[3 * v + 2])
    assert.equal(vf[at + 3], encodeNormal(norm[3 * v], norm[3 * v + 1], norm[3 * v + 2]))
  }

  // Raycast check against THREE.Raycaster on the deformed mesh.
  const scene = new Scene()
  const mesh = new Mesh(deformed)
  scene.add(mesh)
  scene.updateMatrixWorld()
  let hits = 0
  for (let x = -1; x <= 3.5; x += 0.23) {
    for (let y = -1.2; y <= 1.2; y += 0.27) {
      const o = new Vector3(x, y, 5)
      const d = new Vector3(0, 0, -1)
      const want = new Raycaster(o, d).intersectObject(mesh)[0]
      const got = traceCPU(layer, o, d)
      assert.equal(got === null, want === undefined, `ray (${x.toFixed(2)}, ${y.toFixed(2)}) hit/miss`)
      if (got && want) {
        assert.ok(Math.abs(got.dist - want.distance) < 1e-4)
        hits++
      }
    }
  }
  assert.ok(hits > 20, `expected >20 hits on deformed sphere, got ${hits}`)
})

test('refitSegment on proxy precision maps deformed source vertices via sources and matches MeshBVH.refit node-by-node', async () => {
  await MeshoptSimplifier.ready
  const base = new TorusKnotGeometry(0.6, 0.2, 48, 12)
  const raw = { ...dataOf(base), uvs: null }
  const proxy = buildSegment({ build: { kind: 'proxy', level: 0 }, geometry: raw, epsilon: 0.02 })
  assert.ok(proxy.sources instanceof Uint32Array, 'proxy segment carries sources')
  assert.equal(proxy.sources.length, proxy.vertices.length / 4)
  assert.ok(proxy.triangles < proxy.source, 'proxy was simplified')

  // Build reference MeshBVH from the exact proxy geometry before deformation.
  const proxyPos = new Float32Array(proxy.sources.length * 3)
  for (let v = 0; v < proxy.sources.length; v++) {
    const src = proxy.sources[v]
    proxyPos[3 * v] = raw.positions[3 * src]
    proxyPos[3 * v + 1] = raw.positions[3 * src + 1]
    proxyPos[3 * v + 2] = raw.positions[3 * src + 2]
  }
  const refGeo = new BufferGeometry()
  refGeo.setAttribute('position', new BufferAttribute(proxyPos, 3))
  refGeo.setIndex(new BufferAttribute(proxy.index.slice(), 1))
  const refBVH = new MeshBVH(refGeo, bvhOptions)

  const layer = new TraceLayer(2 ** 31, 'test')
  layer.commit('knot@0', proxy, 1)
  layer.setInstances([{ matrixWorld: new Matrix4(), segment: 'knot@0', rows: [5] }])

  // Deform the ORIGINAL geometry; refitSegment pulls proxy vertices through sources.
  const deformed = deformGeometry(base, -2.0, 0.7)
  const srcPos = deformed.attributes.position.array as Float32Array
  const srcNorm = deformed.attributes.normal.array as Float32Array
  for (let v = 0; v < proxy.sources.length; v++) {
    const src = proxy.sources[v]
    proxyPos[3 * v] = srcPos[3 * src]
    proxyPos[3 * v + 1] = srcPos[3 * src + 1]
    proxyPos[3 * v + 2] = srcPos[3 * src + 2]
  }
  refBVH.refit()

  assert.equal(layer.refitSegment('knot@0', srcPos, srcNorm), true)
  layer.refitTop()
  assertNodesMatch(layer, 'knot@0', refBVH, 'proxy with sources')

  // Ray hits at new location x ≈ -2, misses at old location x = 0.
  assert.equal(traceCPU(layer, new Vector3(0, 0, 5), new Vector3(0, 0, -1)), null, 'old position cleared')
  let hits = 0
  for (let x = -2.8; x <= -1.2; x += 0.2) {
    for (let y = -0.8; y <= 0.8; y += 0.2) {
      if (traceCPU(layer, new Vector3(x, y, 5), new Vector3(0, 0, -1))) hits++
    }
  }
  assert.ok(hits > 5, `proxy refit hits at deformed location: ${hits}`)
})

test('cloneSegment isolates a dragged instance from a sibling sharing the source segment; setVisible toggles culling in place', () => {
  const base = new SphereGeometry(0.6, 14, 10)
  const seg = buildSegment({ build: { kind: 'original' }, geometry: dataOf(base), epsilon: 0 })
  const layer = new TraceLayer(2 ** 31, 'test')
  layer.commit('shared', seg, 2)
  assert.equal(layer.cloneSegment('shared', 'live:a#0', 2), true)
  assert.equal(layer.cloneSegment('missing', 'live:x#0', 2), false)

  layer.setInstances([
    { matrixWorld: new Matrix4().makeTranslation(0, 0, 0), segment: 'live:a#0', rows: [10] },
    { matrixWorld: new Matrix4().makeTranslation(4, 0, 0), segment: 'shared', rows: [20] },
  ])

  // Snapshot 'shared' buffers before refitting 'live:a#0'.
  const shared = layer.placed.get('shared')!
  const sharedBoundsBefore = shared.bounds.map((b) => new Uint32Array(b).slice())
  const sharedNodesBefore = layer.arrays.nodes.slice()
  const sharedVertsBefore = layer.arrays.vertices.slice()
  const startV = shared.vertices.start * 4
  const endV = (shared.vertices.start + shared.vertices.count) * 4

  const deformed = deformGeometry(base, -3.0, 0.5)
  assert.equal(layer.refitSegment('live:a#0', deformed.attributes.position.array as Float32Array, deformed.attributes.normal.array as Float32Array), true)
  layer.refitTop()

  // Sibling segment untouched.
  assert.deepEqual(new Uint32Array(shared.bounds[0]), sharedBoundsBefore[0], 'shared root bounds untouched')
  assert.deepEqual(layer.arrays.vertices.subarray(startV, endV), sharedVertsBefore.subarray(startV, endV), 'shared vertices untouched')
  const tlasNodes = (layer.arrays.nodes.length / 8) - (shared.nodes.count + layer.placed.get('live:a#0')!.nodes.count)
  assert.ok(tlasNodes >= 0)
  const sharedNodeAt = shared.rootBases[0] * 8
  assert.deepEqual(
    layer.arrays.nodes.subarray(sharedNodeAt, sharedNodeAt + shared.nodes.count * 8),
    sharedNodesBefore.subarray(sharedNodeAt, sharedNodeAt + shared.nodes.count * 8),
    'shared BLAS nodes untouched',
  )

  // Rays: A hits at x=-3 (misses x=0), B still hits at x=4.
  assert.equal(traceCPU(layer, new Vector3(0, 0, 5), new Vector3(0, 0, -1)), null, 'A moved away from x=0')
  assert.equal(traceCPU(layer, new Vector3(-3, 0, 5), new Vector3(0, 0, -1))?.row, 10, 'A hits at x=-3')
  assert.equal(traceCPU(layer, new Vector3(4, 0, 5), new Vector3(0, 0, -1))?.row, 20, 'B unaffected at x=4')

  // setVisible toggles instance 0 without rebuilding TLAS.
  const layoutsBefore = layer.layouts
  layer.setVisible([{ at: 0, visible: false }])
  assert.equal(layer.layouts, layoutsBefore)
  assert.equal(traceCPU(layer, new Vector3(-3, 0, 5), new Vector3(0, 0, -1)), null, 'A culled')
  assert.equal(traceCPU(layer, new Vector3(4, 0, 5), new Vector3(0, 0, -1))?.row, 20, 'B still visible')
  layer.setVisible([{ at: 0, visible: true }])
  assert.equal(traceCPU(layer, new Vector3(-3, 0, 5), new Vector3(0, 0, -1))?.row, 10, 'A restored')
})

/** Controllable mock device and gated build pool for TraceBase lifecycle tests. */
function deviceOf(maxBinding = 2 ** 31) {
  const released = new Set<object>()
  const gpu = {
    trace: { supported: true, maxBinding, maxLayers: 256 },
    release: (a: object) => released.add(a),
    onError: () => () => {},
  }
  return { gpu: gpu as unknown as SceneGPU, released }
}

type PendingBuild = { key: string; kind: BuildKind['kind']; resolve: () => void }

function gatedBuilds() {
  const requested: string[] = []
  const pending: PendingBuild[] = []
  let hold = false
  const builds: Builds = {
    build(source: Source, build: BuildKind, epsilon = 0): Promise<Built> {
      requested.push(`${build.kind}:${source.key}`)
      const run = () => ({ segment: buildSegment({ build, epsilon, geometry: geometryData(source.geometry, source.grouped) }), cached: false, ms: 0 })
      if (!hold) return Promise.resolve(run())
      return new Promise<Built>((resolve) => {
        pending.push({ key: source.key, kind: build.kind, resolve: () => resolve(run()) })
      })
    },
  }
  return {
    builds,
    requested,
    pending,
    setHold: (v: boolean) => { hold = v },
    flushKey: (key: string) => {
      for (let i = pending.length - 1; i >= 0; i--) {
        if (pending[i].key === key) {
          const [p] = pending.splice(i, 1)
          p.resolve()
        }
      }
    },
  }
}

async function until(base: TraceBase, done: (s: TraceStatus) => boolean, what: string) {
  const deadline = performance.now() + 2500
  while (performance.now() < deadline) {
    base.sync()
    if (done(base.state)) return
    await new Promise((r) => setTimeout(r, 10))
  }
  assert.fail(`${what}: still ${JSON.stringify(base.state)}`)
}

function makeSkinnedStandIn(id: string, x: number, geo: BufferGeometry, material: ReturnType<typeof makeMaterial>) {
  const root = new Group()
  root.userData = { objectID: id }
  root.position.set(x, 0, 0)
  const mesh = new SkinnedMesh(geo, material)
  mesh.userData.posed = { geometry: geo, root } satisfies Posed
  root.add(mesh)
  return { root, mesh }
}

test('TraceBase live refit: sibling untouched, cancel instant, confirm holds live segment until rebuild commits, late worker discarded, delete releases', async () => {
  await MeshoptSimplifier.ready
  assert.equal(REFIT_TRIANGLES, 60_000)
  const { gpu } = deviceOf()
  const gated = gatedBuilds()
  const scene = new Scene()
  const red: SlotMaterial = { kind: 'pattern', id: 'paint@1', params: { color: '#ff0000', roughness: 0.5, metalness: 0 } }
  const blue: SlotMaterial = { kind: 'pattern', id: 'paint@1', params: { color: '#0000ff', roughness: 0.5, metalness: 0 } }
  const matA = makeMaterial(red, false)
  const matB = makeMaterial(blue, false)

  const sharedGeo = new SphereGeometry(0.6, 14, 10)
  sharedGeo.userData.traceKey = 'model:m1#n0p0#rest'

  // Two instances in the SAME pose sharing sharedGeo.
  const a = makeSkinnedStandIn('sobj_a', 0, sharedGeo, matA)
  const b = makeSkinnedStandIn('sobj_b', 4, sharedGeo, matB)
  scene.add(a.root, b.root)
  scene.updateMatrixWorld(true)

  const base = new TraceBase(gpu, scene, { incremental: true, builds: gated.builds })
  // Wait for both precisions to settle.
  await until(base, (s) => s.state === 'ready' && s.tier === 'full' && s.pending === 0, 'initial full tier')
  const h = base.handle()!
  assert.ok(h.reflect.placed.has('model:m1#n0p0#rest'))
  assert.ok(h.probes.placed.has('model:m1#n0p0#rest@0'))
  assert.equal(traceCPU(h.reflect, new Vector3(0, 0, 5), new Vector3(0, 0, -1))?.row, 0, 'A at x=0')
  assert.equal(traceCPU(h.reflect, new Vector3(4, 0, 5), new Vector3(0, 0, -1))?.row, 1, 'B at x=4')

  // Reset poseDrag stats and begin dragging A.
  gpuTestHooks.poseDrag = { frames: 0, skinMs: 0, refitMs: 0, uploadMs: 0 }
  const liveKey = liveTraceKey('sobj_a', 'n0p0')
  const liveGeo = deformGeometry(sharedGeo, -2.5, 0.4)
  liveGeo.userData.traceKey = sharedGeo.userData.traceKey
  const reqBefore = gated.requested.length
  const gvBefore = base.geometryVersion
  base.takeEdits()

  a.mesh.userData.posed = { geometry: liveGeo, root: a.root, live: { key: liveKey, version: 1, culled: false } } satisfies Posed
  base.sync()

  // Live segment cloned and refitted in BOTH original and proxy precisions; no worker build asked.
  assert.equal(gated.requested.length, reqBefore, 'no worker build requested for live drag')
  assert.ok(h.reflect.placed.has(liveKey), 'live segment in reflect layer')
  assert.ok(h.probes.placed.has(liveKey), 'live segment in probes layer')
  assert.ok(h.reflect.placed.has('model:m1#n0p0#rest'), 'shared segment kept for sibling B')
  assert.equal(traceCPU(h.reflect, new Vector3(0, 0, 5), new Vector3(0, 0, -1)), null, 'A no longer at x=0 in reflect')
  assert.equal(traceCPU(h.reflect, new Vector3(-2.5, 0, 5), new Vector3(0, 0, -1))?.row, 0, 'A refitted to x=-2.5 in reflect')
  assert.equal(traceCPU(h.probes, new Vector3(-2.5, 0, 5), new Vector3(0, 0, -1))?.row, 0, 'A refitted to x=-2.5 in probes')
  assert.equal(traceCPU(h.reflect, new Vector3(4, 0, 5), new Vector3(0, 0, -1))?.row, 1, 'B untouched at x=4 in reflect')
  assert.equal(traceCPU(h.probes, new Vector3(4, 0, 5), new Vector3(0, 0, -1))?.row, 1, 'B untouched at x=4 in probes')
  assert.ok(base.geometryVersion > gvBefore, 'geometryVersion incremented for probes')
  assert.ok(!base.takeEdits().isEmpty(), 'edited box recorded')
  assert.equal(gpuTestHooks.poseDrag.frames, 1, 'poseDrag frames recorded')

  // Drag frame 2: mutate liveGeo in place, bump version.
  const pose2 = deformGeometry(sharedGeo, -4.0, 0.8)
  ;(liveGeo.attributes.position.array as Float32Array).set(pose2.attributes.position.array as Float32Array)
  ;(liveGeo.attributes.normal.array as Float32Array).set(pose2.attributes.normal.array as Float32Array)
  liveGeo.computeBoundingBox()
  a.mesh.userData.posed = { geometry: liveGeo, root: a.root, live: { key: liveKey, version: 2, culled: false } } satisfies Posed
  const layoutsBefore = h.reflect.layouts
  base.sync()
  assert.equal(h.reflect.layouts, layoutsBefore, 'no buffer relayout on subsequent drag frame')
  assert.equal(traceCPU(h.reflect, new Vector3(-2.5, 0, 5), new Vector3(0, 0, -1)), null, 'A moved from x=-2.5')
  assert.equal(traceCPU(h.reflect, new Vector3(-4.0, 0, 5), new Vector3(0, 0, -1))?.row, 0, 'A refitted to x=-4.0')
  assert.equal(gpuTestHooks.poseDrag.frames, 2)

  // CANCEL drag: back to sharedGeo immediately, live segment released on the same frame, 0 worker builds.
  a.mesh.userData.posed = { geometry: sharedGeo, root: a.root } satisfies Posed
  base.sync()
  assert.equal(gated.requested.length, reqBefore, 'cancel needs zero worker builds')
  assert.ok(!h.reflect.placed.has(liveKey), 'live segment released from reflect on cancel')
  assert.ok(!h.probes.placed.has(liveKey), 'live segment released from probes on cancel')
  assert.equal(traceCPU(h.reflect, new Vector3(0, 0, 5), new Vector3(0, 0, -1))?.row, 0, 'A back at x=0 immediately')

  // CONFIRM drag with held worker, then start a second drag + confirm, then let first worker arrive LATE.
  gated.setHold(true)
  const drag1Geo = deformGeometry(sharedGeo, -2.0, 0.3)
  drag1Geo.userData.traceKey = sharedGeo.userData.traceKey
  a.mesh.userData.posed = { geometry: drag1Geo, root: a.root, live: { key: liveKey, version: 1, culled: false } } satisfies Posed
  base.sync()
  assert.ok(h.reflect.placed.has(liveKey))

  // Confirm drag 1 → new pose1 key (worker held).
  const pose1Geo = deformGeometry(sharedGeo, -2.0, 0.3)
  pose1Geo.userData.traceKey = 'model:m1#n0p0#pose1'
  a.mesh.userData.posed = { geometry: pose1Geo, root: a.root } satisfies Posed
  base.sync()
  // Live segment stays active while pose1 is building in worker!
  assert.ok(h.reflect.placed.has(liveKey), 'live segment kept while pose1 builds')
  assert.equal(traceCPU(h.reflect, new Vector3(-2.0, 0, 5), new Vector3(0, 0, -1))?.row, 0, 'A traced at pose1 via live segment without gap')

  // Start drag 2 BEFORE pose1 returns, then confirm with pose2!
  const drag2Geo = deformGeometry(sharedGeo, -3.5, 0.6)
  drag2Geo.userData.traceKey = 'model:m1#n0p0#pose1'
  a.mesh.userData.posed = { geometry: drag2Geo, root: a.root, live: { key: liveKey, version: 2, culled: false } } satisfies Posed
  base.sync()
  assert.equal(traceCPU(h.reflect, new Vector3(-3.5, 0, 5), new Vector3(0, 0, -1))?.row, 0, 'drag 2 refits existing live segment')

  const pose2Geo = deformGeometry(sharedGeo, -3.5, 0.6)
  pose2Geo.userData.traceKey = 'model:m1#n0p0#pose2'
  a.mesh.userData.posed = { geometry: pose2Geo, root: a.root } satisfies Posed
  base.sync()

  // Now pose1's worker returns LATE! Must be discarded; liveKey still serves pose2.
  gated.flushKey('model:m1#n0p0#pose1')
  await new Promise((r) => setTimeout(r, 15))
  base.sync()
  assert.ok(!h.reflect.placed.has('model:m1#n0p0#pose1'), 'late pose1 discarded')
  assert.ok(h.reflect.placed.has(liveKey), 'live segment still held while pose2 builds')
  assert.equal(traceCPU(h.reflect, new Vector3(-3.5, 0, 5), new Vector3(0, 0, -1))?.row, 0, 'A still at pose2 via live segment')

  // Now pose2's worker returns! Switches to shared pose2 segment and releases liveKey.
  gated.flushKey('model:m1#n0p0#pose2')
  await until(base, (s) => s.state === 'ready' && s.pending === 0 && !h.reflect.placed.has(liveKey) && !h.probes.placed.has(liveKey), 'pose2 committed and live released')
  assert.ok(h.reflect.placed.has('model:m1#n0p0#pose2'), 'pose2 committed in reflect')
  assert.ok(h.probes.placed.has('model:m1#n0p0#pose2@0'), 'pose2 committed in probes')
  assert.equal(traceCPU(h.reflect, new Vector3(-3.5, 0, 5), new Vector3(0, 0, -1))?.row, 0, 'A traced via rebuilt pose2')

  // Instance deleted mid-drag releases its live segment immediately.
  const drag3Geo = deformGeometry(sharedGeo, -1.5, 0.2)
  drag3Geo.userData.traceKey = 'model:m1#n0p0#pose2'
  a.mesh.userData.posed = { geometry: drag3Geo, root: a.root, live: { key: liveKey, version: 3, culled: false } } satisfies Posed
  base.sync()
  assert.ok(h.reflect.placed.has(liveKey))
  scene.remove(a.root)
  scene.updateMatrixWorld(true)
  base.sync()
  assert.ok(!h.reflect.placed.has(liveKey), 'live segment released when dragged instance is deleted')
  assert.ok(!h.probes.placed.has(liveKey), 'proxy live segment released when dragged instance is deleted')
  base.dispose()
})

test('TraceBase over-budget culling sets visible=0 without releasing segment; dropped layer falls back to culling', async () => {
  await MeshoptSimplifier.ready
  const { gpu } = deviceOf()
  const gated = gatedBuilds()
  const scene = new Scene()
  const red: SlotMaterial = { kind: 'pattern', id: 'paint@1', params: { color: '#ff0000', roughness: 0.5, metalness: 0 } }
  const mat = makeMaterial(red, false)

  const geo = new SphereGeometry(0.6, 12, 8)
  geo.userData.traceKey = 'model:heavy#n0p0#rest'
  const a = makeSkinnedStandIn('sobj_a', 0, geo, mat)
  const b = makeSkinnedStandIn('sobj_b', 4, geo, mat)
  scene.add(a.root, b.root)
  scene.updateMatrixWorld(true)

  const base = new TraceBase(gpu, scene, { incremental: true, builds: gated.builds })
  await until(base, (s) => s.state === 'ready' && s.tier === 'full' && s.pending === 0, 'ready')
  const h = base.handle()!
  const gv0 = base.geometryVersion
  const req0 = gated.requested.length

  // Over-budget drag: culled=true.
  a.mesh.userData.posed = { geometry: geo, root: a.root, live: { key: liveTraceKey('sobj_a', 'n0p0'), version: 0, culled: true } } satisfies Posed
  base.sync()
  assert.equal(gated.requested.length, req0, 'no worker build for culled drag')
  assert.ok(h.reflect.placed.has('model:heavy#n0p0#rest'), 'shared segment preserved during culled drag')
  assert.equal(traceCPU(h.reflect, new Vector3(0, 0, 5), new Vector3(0, 0, -1)), null, 'A culled in reflect')
  assert.equal(traceCPU(h.probes, new Vector3(0, 0, 5), new Vector3(0, 0, -1)), null, 'A culled in probes')
  assert.equal(traceCPU(h.reflect, new Vector3(4, 0, 5), new Vector3(0, 0, -1))?.row, 1, 'B still hit')
  assert.ok(base.geometryVersion > gv0, 'geometryVersion incremented on cull')

  // Cancel culled drag: restored immediately.
  const gv1 = base.geometryVersion
  a.mesh.userData.posed = { geometry: geo, root: a.root } satisfies Posed
  base.sync()
  assert.equal(traceCPU(h.reflect, new Vector3(0, 0, 5), new Vector3(0, 0, -1))?.row, 0, 'A restored in reflect')
  assert.equal(traceCPU(h.probes, new Vector3(0, 0, 5), new Vector3(0, 0, -1))?.row, 0, 'A restored in probes')
  assert.ok(base.geometryVersion > gv1, 'geometryVersion incremented on restore')

  // Dropped CPU arrays fallback: live refit on a dropped layer culls A via visible=0 without throwing, leaving B visible.
  h.reflect.dropArrays()
  h.probes.dropArrays()
  const liveGeo = deformGeometry(geo, -2.0, 0.3)
  liveGeo.userData.traceKey = geo.userData.traceKey
  a.mesh.userData.posed = { geometry: liveGeo, root: a.root, live: { key: liveTraceKey('sobj_a', 'n0p0'), version: 1, culled: false } } satisfies Posed
  base.sync()
  for (const [name, layer] of [['reflect', h.reflect], ['probes', h.probes]] as const) {
    const t32 = layer.arrays.transforms
    const slots = [0, 1].map((s) => ({ row: t32[s * 36 + MATERIAL_WORD], visible: t32[s * 36 + 32] }))
    const slotA = slots.find((s) => s.row === 0)
    const slotB = slots.find((s) => s.row === 1)
    assert.equal(slotA?.visible, 0, `${name}: dropped layer sets dragged A visible=0`)
    assert.equal(slotB?.visible, 1, `${name}: dropped layer keeps sibling B visible=1`)
  }
  base.dispose()
})

test('back-to-back drag while prior worker rebuild is still pending refits even when live.version repeats', async () => {
  await MeshoptSimplifier.ready
  const gated = gatedBuilds()
  const { gpu } = deviceOf()
  const scene = new Scene()
  const red: SlotMaterial = { kind: 'pattern', id: 'paint@1', params: { color: '#ff0000', roughness: 0.5, metalness: 0 } }
  const mat = makeMaterial(red, false)

  const rest = new SphereGeometry(0.6, 12, 8)
  rest.userData.traceKey = 'model:rapid#n0p0#rest'
  const a = makeSkinnedStandIn('sobj_rapid', 0, rest, mat)
  scene.add(a.root)
  scene.updateMatrixWorld(true)

  const base = new TraceBase(gpu, scene, { incremental: true, builds: gated.builds })
  await until(base, (s) => s.state === 'ready' && s.tier === 'full' && s.pending === 0, 'initial ready')
  const h = base.handle()!

  // Drag 1: move to x=-2 with version 1, then confirm while worker build for pose1 stays held.
  const live1 = deformGeometry(rest, -2.0, 0.2)
  live1.userData.traceKey = rest.userData.traceKey
  a.mesh.userData.posed = { geometry: live1, root: a.root, live: { key: liveTraceKey('sobj_rapid', 'n0p0'), version: 1, culled: false } } satisfies Posed
  base.sync()
  assert.equal(traceCPU(h.reflect, new Vector3(-2, 0, 5), new Vector3(0, 0, -1))?.row, 0, 'drag 1 hits at x=-2')

  gated.setHold(true)
  const pose1 = deformGeometry(rest, -2.0, 0.2)
  pose1.userData.traceKey = 'model:rapid#n0p0#pose1'
  a.mesh.userData.posed = { geometry: pose1, root: a.root } satisfies Posed
  base.sync()
  assert.ok(gated.pending.length > 0, 'pose1 worker rebuild pending')

  // Drag 2 starts immediately with a new live BufferGeometry and even a repeated version=1: must refit to x=+3!
  const live2 = deformGeometry(rest, 3.0, -0.3)
  live2.userData.traceKey = pose1.userData.traceKey
  a.mesh.userData.posed = { geometry: live2, root: a.root, live: { key: liveTraceKey('sobj_rapid', 'n0p0'), version: 1, culled: false } } satisfies Posed
  base.sync()
  assert.equal(traceCPU(h.reflect, new Vector3(-2, 0, 5), new Vector3(0, 0, -1)), null, 'drag 1 position cleared')
  assert.equal(traceCPU(h.reflect, new Vector3(3, 0, 5), new Vector3(0, 0, -1))?.row, 0, 'drag 2 hits at x=+3 despite repeated version')

  gated.flushKey('model:rapid#n0p0#pose1')
  base.dispose()
})

test('liveEdgesOf extracts feature edges and updates vertex positions in place during drag', () => {
  const box = new BoxGeometry(1, 1, 1)
  const live = liveEdgesOf(box)
  const posAttr = live.geometry.attributes.position as BufferAttribute
  // A box has 12 sharp edges = 24 line-segment vertices.
  assert.equal(posAttr.count, 24)
  const v0 = posAttr.version
  const shifted = deformGeometry(box, 2.5, 0)
  live.update(shifted.attributes.position.array as Float32Array)
  assert.ok(posAttr.version > v0, 'position attribute marked needsUpdate')
  let minX = Infinity
  for (let i = 0; i < posAttr.count; i++) minX = Math.min(minX, posAttr.getX(i))
  assert.ok(minX > 1.9, `wireframe edge vertices shifted with drag (minX=${minX})`)
  live.dispose()
})
