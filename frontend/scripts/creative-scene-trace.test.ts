import test from 'node:test'
import assert from 'node:assert/strict'
import { BUDGET, buildsOriginal, capabilityOf, EPSILON_PROBE, FRAGMENT_STORAGE_BUFFERS, epsilonAt, levelFor, tierOf, type DeviceFacts, type LayerSize } from '../src/creative-scene/render/trace/capacity.ts'
import { decodeNormal, encodeNormal, encodeNormals, NONE } from '../src/creative-scene/render/trace/normals.ts'

// scene-offscreen-reflections (S1): the world-space layer's pure parts.

const gib = 2 ** 30
const limits = { maxStorageBufferBindingSize: 2 * gib, maxBufferSize: 4 * gib, maxStorageBuffersPerShaderStage: 10 }

test('the layer is built on a WebGPU device with the storage the reflections bind (design「能力与设备上限」)', () => {
  const on = (d: Partial<DeviceFacts>) => capabilityOf({ backend: 'webgpu', compatibility: false, limits, ...d })
  assert.deepEqual(on({}), { supported: true, maxBinding: 2 * gib, maxLayers: 256 }, 'one buffer holds the lesser of the binding and buffer limits; a texture array WebGPU’s default layers')
  assert.deepEqual(on({ limits: { ...limits, maxBufferSize: gib } }), { supported: true, maxBinding: gib, maxLayers: 256 })
  assert.equal((on({ limits: { ...limits, maxTextureArrayLayers: 2048 } }) as { maxLayers: number }).maxLayers, 2048, 'or the device’s')
  assert.deepEqual(on({ backend: 'webgl2', limits: null }), { supported: false, reason: 'compatibility' }, 'the WebGL2 backend is compatibility mode')
  assert.deepEqual(on({ compatibility: true }), { supported: false, reason: 'device' }, 'a compatibility-level WebGPU device (forceCompatibility)')
  assert.deepEqual(on({ unsupported: true }), { supported: false, reason: 'device' }, 'the e2e hook traceUnsupported')
  assert.deepEqual(on({ limits: null }), { supported: false, reason: 'device' })
  assert.deepEqual(on({ limits: { ...limits, maxStorageBuffersPerShaderStage: 5 } }), { supported: false, reason: 'device' }, 'six storage buffers in the fragment')
  assert.deepEqual(on({ limits: { ...limits, maxStorageBuffersPerShaderStage: 6 } }), { supported: true, maxBinding: 2 * gib, maxLayers: 256 })
  assert.deepEqual(on({ limits: { ...limits, maxStorageBuffersInFragmentStage: 4 } }), { supported: false, reason: 'device' }, 'the fragment stage’s own limit, where the browser has one')
})

test('the original is not built when its estimate is past the budget by half again (D9)', () => {
  // 40 B a triangle with a quarter to spare: 1.5 GiB of estimate is 32.2 M triangles.
  const edge = (1.5 * BUDGET) / (40 * 1.25)
  assert.equal(buildsOriginal(Math.floor(edge), BUDGET), true)
  assert.equal(buildsOriginal(Math.floor(edge) + 1, BUDGET), false)
  assert.equal(buildsOriginal(20_110_000, BUDGET), true, 'S0’s stress scene: built, then tiered by what it takes')
  assert.equal(buildsOriginal(1000, 1000), false, 'gpuTestHooks.traceBudget pressed down')
})

test('the tier follows the layers as built: the original with the proxies in budget, else the proxies, else too large (design「分档」, S2 design「底座的两份精度」)', () => {
  const size = (bytes: number, largest = bytes / 2, depth = 40): LayerSize => ({ bytes, largest, depth })
  const binding = 2 * gib
  // Each row: [original, proxy, tier].
  const rows: [LayerSize | null, LayerSize | null, string][] = [
    [size(0.5 * gib), null, 'full'],
    [size(0.79 * gib), null, 'full'],
    [size(0.82 * gib), null, 'tooLarge'], // × 1.25 is past 1 GiB: build the proxies
    [size(0.82 * gib), size(0.2 * gib), 'proxy'],
    [size(0.5 * gib, 1.7 * gib), size(0.2 * gib), 'proxy'], // one buffer × 1.25 past the binding
    [size(0.5 * gib, 0.25 * gib, 61), size(0.2 * gib), 'proxy'], // the original’s traversal overruns the stack
    [null, size(0.2 * gib), 'proxy'], // not built (buildsOriginal)
    [null, size(3 * gib, 1.7 * gib), 'tooLarge'],
    [null, size(0.2 * gib, 0.1 * gib, 61), 'tooLarge'],
    [size(0.5 * gib, 0.25 * gib, 60), null, 'full'],
    [null, null, 'tooLarge'],
    // S2: at tier 1 the proxies are served too, for the probes: the two together in the budget, both bound.
    [size(0.5 * gib), size(0.2 * gib), 'full'], // 0.7 × 1.25 within 1 GiB
    [size(0.7 * gib), size(0.2 * gib), 'proxy'], // the original alone would fit; with the proxies, 0.9 × 1.25 does not
    [size(0.5 * gib), size(0.2 * gib, 0.1 * gib, 61), 'tooLarge'], // the proxies’ traversal overruns the stack: no tier traces them
  ]
  for (const [original, proxy, tier] of rows) assert.equal(tierOf(original, proxy, BUDGET, binding), tier, JSON.stringify({ original, proxy }))
})

test('a proxy’s level follows the largest scale an instance of it has: within ε_probe where drawn, √2 a level (design「构建、缓存与提交」)', () => {
  assert.deepEqual([0.5, 1, 1.2, 1.5, 2, 3, 10].map(levelFor), [-2, 0, 1, 2, 2, 4, 7])
  for (const s of [0.3, 0.5, 1, 1.2, 1.5, 2, 3, 10, 37]) {
    const bound = epsilonAt(levelFor(s)) * s
    assert.ok(bound <= EPSILON_PROBE + 1e-12, `scaled ${s}: ${bound} where drawn`)
    assert.ok(bound > EPSILON_PROBE / Math.SQRT2 - 1e-12, `scaled ${s}: no finer than it needs`)
  }
})

test('a normal goes into a float exactly and comes back within 0.12° (D4)', () => {
  let worst = 0
  const check = (x: number, y: number, z: number) => {
    const w = encodeNormal(x, y, z)
    assert.ok(Number.isInteger(w) && w >= 0 && w < 2 ** 22 && Math.fround(w) === w, `${w} is an integer a float holds`)
    const l = Math.hypot(x, y, z)
    const [a, b, c] = decodeNormal(w)
    worst = Math.max(worst, (Math.acos(Math.min(1, (a * x + b * y + c * z) / l)) * 180) / Math.PI)
  }
  for (const n of [[0, 0, 1], [0, 0, -1], [1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [1, 1, 1], [-1, -1, -1], [3, -4, 0]]) check(n[0], n[1], n[2])
  // A fixed spread over the sphere (a Fibonacci lattice), lengths other than one among them.
  for (let i = 0; i < 20000; i++) {
    const z = 1 - (2 * (i + 0.5)) / 20000
    const r = Math.sqrt(1 - z * z)
    const phi = i * Math.PI * (3 - Math.sqrt(5))
    check(r * Math.cos(phi) * (1 + (i % 3)), r * Math.sin(phi) * (1 + (i % 3)), z * (1 + (i % 3)))
  }
  assert.ok(worst < 0.12, `worst ${worst.toFixed(3)}°`)
  assert.equal(encodeNormal(0, 0, 0), NONE, 'no direction')
  assert.deepEqual(Array.from(encodeNormals(null, 3)), [NONE, NONE, NONE], 'a geometry without normals')
  assert.deepEqual(Array.from(encodeNormals([0, 0, 1, 0, 0, -1], 2)), [encodeNormal(0, 0, 1), encodeNormal(0, 0, -1)])
})

import { AmbientLight, BoxGeometry, BufferGeometry, DirectionalLight, DoubleSide, Float32BufferAttribute, FrontSide, Group, Mesh, MeshBasicMaterial, PointLight, Scene, type Material } from 'three'
import { collectLights, collectMeshes, type SlotOf } from '../src/creative-scene/render/trace/collect.ts'
import { catalogMaterial, type SlotMaterial } from '../src/creative-scene/materials/resolve.ts'

/** A scene of objects as SceneObjects mounts them, and the slot materials its meshes draw with. */
function sceneOf() {
  const slots = new Map<Material, SlotMaterial>()
  const slotted = (m: SlotMaterial, side = FrontSide) => {
    const material = new MeshBasicMaterial({ side })
    slots.set(material, m)
    return material
  }
  const slotOf: SlotOf = (m) => slots.get(m)
  const paint: SlotMaterial = { kind: 'pattern', id: 'paint@1', params: {} }
  const object = (id: string, ...children: Mesh[]) => {
    const g = new Group()
    g.userData = { objectID: id }
    g.add(...children)
    return g
  }
  const box = new BoxGeometry()
  box.userData.traceKey = 'builtin:box@1:{}'
  return { slots, slotted, slotOf, paint, object, box }
}

test('the layer traces what the opaque prepass draws, as scene objects hold it (design「收集与比对」)', () => {
  const { slotted, slotOf, paint, object, box } = sceneOf()
  const scene = new Scene()
  const glass = slotted({ kind: 'principled', params: { opacity: 1, transmission: 1 } })
  const veiled = slotted({ kind: 'principled', params: { opacity: 0.5, transmission: 0 } })
  const hidden = new Mesh(box, slotted(paint))
  const hiddenGroup = object('sobj_h', new Mesh(box, slotted(paint)))
  hiddenGroup.visible = false
  hidden.visible = false
  const aside = new Mesh(box, slotted(paint))
  aside.layers.set(30)
  // A range view of a merged geometry (render/pieces.ts): only see-through slots and ghosts draw them.
  const view = new BufferGeometry()
  view.setAttribute('position', box.attributes.position)
  view.setIndex(box.index)
  view.setDrawRange(0, 6)
  const plain = new Mesh(new BufferGeometry().setAttribute('position', new Float32BufferAttribute([0, 0, 0, 1, 0, 0, 0, 1, 0], 3)), slotted({ kind: 'unknown' }, DoubleSide))
  scene.add(
    object('sobj_b', new Mesh(box, slotted(paint)), new Mesh(box, glass), new Mesh(box, veiled), hidden, aside, new Mesh(view, slotted(paint))),
    object('sobj_a', plain, new Mesh(box, new MeshBasicMaterial())),
    hiddenGroup,
    new Mesh(box, slotted(paint)), // a placeholder: no scene object
  )
  scene.updateMatrixWorld()
  const traced = collectMeshes(scene, slotOf)
  assert.deepEqual(traced.map((t) => [t.objectID, t.part, t.key, t.cacheable, t.slots.map((s) => s.doubleSided), t.triangles]), [
    ['sobj_a', 0, `uuid:${plain.geometry.uuid}`, false, [true], 1],
    ['sobj_b', 0, 'builtin:box@1:{}', true, [false], 12],
  ])
})

test('a mesh of a material a group has a slot a root, each its group’s; none is traced if one of them is see-through (AC-S1-9)', () => {
  const { slotted, slotOf, paint, object } = sceneOf()
  // BoxGeometry has a group a face, material indices 0 to 5.
  const faces = new BoxGeometry()
  const wood: SlotMaterial = { kind: 'pattern', id: 'wood@1', params: {} }
  const a = slotted(paint)
  const b = slotted(wood, DoubleSide)
  const scene = new Scene()
  const twoTone = new Mesh(faces, [a, b, a, b, a, b])
  const glassy = new Mesh(faces, [a, a, a, a, a, slotted({ kind: 'principled', params: { transmission: 1 } })])
  scene.add(object('sobj_a', twoTone, glassy))
  scene.updateMatrixWorld()
  const [t, ...rest] = collectMeshes(scene, slotOf)
  assert.equal(rest.length, 0, 'not the mesh with a glass face')
  assert.equal(t.mesh, twoTone)
  assert.deepEqual(t.slots.map((s) => [s.material, s.doubleSided]), [[paint, false], [wood, true], [paint, false], [wood, true], [paint, false], [wood, true]])
  // Built a root a group, another build than one material's one root (design A13).
  assert.deepEqual([t.grouped, t.key], [true, `uuid:${faces.uuid}+groups`])
  scene.add(object('sobj_b', new Mesh(faces, a)))
  const one = collectMeshes(scene, slotOf)[1]
  assert.deepEqual([one.grouped, one.key, one.slots.length], [false, `uuid:${faces.uuid}`, 1], 'one material: the whole geometry, its groups aside')
})

test('the lights a hit point sees: visible, giving light, not the volumes’ stand-in; ambient added up', () => {
  const scene = new Scene()
  const sun = new DirectionalLight(0xffffff, 3)
  const off = new PointLight(0xffffff, 0)
  const hidden = new PointLight(0xffffff, 5)
  hidden.visible = false
  const standIn = new AmbientLight(0xffffff, 0.001)
  standIn.userData.volumesCast = true
  const area = new SceneAreaLight()
  scene.add(sun, off, hidden, standIn, area, new AmbientLight(0xff0000, 0.5), new AmbientLight(0x0000ff, 0.25))
  const { lights, ambient } = collectLights(scene)
  assert.deepEqual(lights, [sun, area])
  assert.deepEqual([ambient.r, ambient.g, ambient.b], [0.5, 0, 0.25])
})

import { PlaneGeometry, TorusKnotGeometry } from 'three'
import { MeshoptSimplifier } from 'meshoptimizer'
import { buildSegment, simplify, UV_TOLERANCE, type GeometryData, type Segment } from '../src/creative-scene/render/trace/build.worker.ts'
import { BUILT_WITH, cacheKey, evictions, EXTRA_WORDS } from '../src/creative-scene/render/trace/cache.ts'
import { readFileSync } from 'node:fs'

/** A geometry's arrays as the pool hands them over. */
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

/** Each root's leaves as [first triangle, count], from the packed nodes. */
function leavesOf(s: Segment): [number, number][][] {
  const u16 = new Uint16Array(s.nodes.buffer, s.nodes.byteOffset, s.nodes.length * 2)
  let base = 0
  return s.roots.map((n) => {
    const leaves: [number, number][] = []
    for (let i = base; i < base + n; i++) if (u16[i * 16 + 15] === 0xffff) leaves.push([s.nodes[i * 8 + 6], u16[i * 16 + 14]])
    base += n
    return leaves
  })
}

test('a segment is the geometry’s tree packed from 0: every triangle in one leaf, every index a vertex of its own (design「构建、缓存与提交」)', () => {
  const plane = new PlaneGeometry(1, 1, 30, 30)
  const s = buildSegment({ build: { kind: 'original' }, geometry: dataOf(plane), epsilon: 0 })
  assert.equal(s.triangles, 1800)
  assert.equal(s.vertices.length, 31 * 31 * 4)
  assert.ok(s.index.every((v) => v < 31 * 31), 'indices count from the segment’s first vertex')
  const covered = new Uint8Array(s.triangles)
  for (const [first, count] of leavesOf(s)[0]) for (let t = first; t < first + count; t++) covered[t]++
  assert.ok(covered.every((c) => c === 1), 'each triangle in exactly one leaf')
  assert.ok(s.depth >= 2 && s.depth <= 40)
  // The extras: white where there are no colours, then the plane's UVs.
  const extra = (v: number) => [s.extras![EXTRA_WORDS * v], ...new Float32Array(s.extras!.buffer, (EXTRA_WORDS * v + 1) * 4, 2)]
  const uv = plane.attributes.uv
  assert.ok(Array.from({ length: 31 * 31 }, (_, v) => extra(v)).every(([c, u, w], v) => c === 0xffffffff && u === uv.getX(v) && w === uv.getY(v)))
  assert.equal(buildSegment({ build: { kind: 'original' }, geometry: { ...dataOf(plane), uvs: null }, epsilon: 0 }).extras, null, 'none without colours or UVs')
  // w: the normal (0, 0, 1) of the plane, encoded.
  assert.ok(Array.from({ length: 31 * 31 }, (_, v) => s.vertices[4 * v + 3]).every((w) => w === encodeNormal(0, 0, 1)))
  // A geometry without an index draws its vertices in order.
  const flat = buildSegment({ build: { kind: 'original' }, geometry: { ...dataOf(plane.toNonIndexed()) }, epsilon: 0 })
  assert.equal(flat.triangles, 1800)
})

test('a geometry of several slots is a root a slot; a proxy is simplified slot by slot within its bound (D3, I8)', async () => {
  await MeshoptSimplifier.ready
  // A finely divided plane, its two halves two slots: flat, so nearly everything simplifies away, except the locked borders.
  const plane = new PlaneGeometry(1, 1, 40, 40)
  const half = plane.index!.count / 2
  plane.addGroup(0, half, 0)
  plane.addGroup(half, half, 1)
  const original = buildSegment({ build: { kind: 'original' }, geometry: dataOf(plane), epsilon: 0 })
  assert.equal(original.roots.length, 2)
  const [a, b] = leavesOf(original)
  const span = (leaves: [number, number][]) => [Math.min(...leaves.map((l) => l[0])), Math.max(...leaves.map((l) => l[0] + l[1]))]
  assert.deepEqual([span(a), span(b)], [[0, 1600], [1600, 3200]], 'each root keeps to its own slot’s triangles')
  const proxy = buildSegment({ build: { kind: 'proxy', level: 0 }, geometry: { ...dataOf(plane), uvs: null }, epsilon: 0.003 })
  assert.equal(proxy.roots.length, 2)
  assert.ok(proxy.triangles < original.triangles / 4, `${proxy.triangles} of ${original.triangles}`)
  assert.ok(proxy.vertices.length < original.vertices.length, 'only the vertices kept')
  // Without UVs, as meshoptimizer simplifies each slot on its own.
  const positions = Float32Array.from(plane.attributes.position.array)
  const alone = (start: number) => MeshoptSimplifier.simplify(Uint32Array.from(plane.index!.array).subarray(start, start + half), positions, 3, 0, 0.003, ['ErrorAbsolute', 'LockBorder'])[0].length / 3
  assert.equal(proxy.triangles, alone(0) + alone(half), 'the same triangles as before UVs came along')
  // A plane's UVs are linear in its position: they simplify away as well.
  const withUVs = buildSegment({ build: { kind: 'proxy', level: 0 }, geometry: dataOf(plane), epsilon: 0.003 })
  assert.ok(withUVs.triangles < original.triangles / 4, `with UVs: ${withUVs.triangles} of ${original.triangles}`)
  // A bump taller than the bound stays.
  const bumpy = new PlaneGeometry(1, 1, 40, 40)
  const p = bumpy.attributes.position
  for (let i = 0; i < p.count; i++) p.setZ(i, 0.05 * Math.sin(p.getX(i) * 20) * Math.sin(p.getY(i) * 20))
  const kept = buildSegment({ build: { kind: 'proxy', level: 0 }, geometry: dataOf(bumpy), epsilon: 0.003 })
  assert.ok(kept.triangles > proxy.triangles * 4, 'what will not simplify within 3 mm stays')
  // No crack between the slots: each half keeps every vertex of the seam (y = 0), at the same place.
  const seam = (s: Segment, root: number) => {
    const at = new Set<string>()
    for (const [first, count] of leavesOf(s)[root])
      for (let t = first; t < first + count; t++)
        for (let k = 0; k < 3; k++) {
          const v = s.index[3 * t + k]
          const [x, y] = [s.vertices[4 * v], s.vertices[4 * v + 1]]
          if (Math.abs(y) < 1e-6) at.add(x.toFixed(6))
        }
    return [...at].sort()
  }
  assert.equal(seam(proxy, 0).length, 41, 'the seam’s 41 vertices kept on one side')
  assert.deepEqual(seam(proxy, 1), seam(proxy, 0), 'and on the other')
})

test('vertex colours go along as sRGB bytes, only for a geometry that has them (D5)', () => {
  const tri = new BufferGeometry()
  tri.setAttribute('position', new Float32BufferAttribute([0, 0, 0, 1, 0, 0, 0, 1, 0], 3))
  tri.setAttribute('color', new Float32BufferAttribute([1, 0, 0, 0, 0.25, 0, 0, 0, 1], 3))
  const s = buildSegment({ build: { kind: 'original' }, geometry: dataOf(tri), epsilon: 0 })
  const colors = Array.from({ length: 3 }, (_, v) => s.extras![EXTRA_WORDS * v])
  assert.deepEqual(colors.map((c) => [c & 255, (c >> 8) & 255, (c >> 16) & 255, c >>> 24]), [[255, 0, 0, 255], [0, 137, 0, 255], [0, 0, 255, 255]])
  assert.deepEqual(Array.from(new Float32Array(s.extras!.buffer)).filter((_, i) => i % EXTRA_WORDS !== 0), [0, 0, 0, 0, 0, 0], 'no UVs: zeros')
  assert.ok(Array.from({ length: 3 }, (_, v) => s.vertices[4 * v + 3]).every((w) => w === NONE), 'no normals: the face’s stands in')
})

/**
 * The farthest a flat proxy's UVs stray from the original's: at each of the
 * original's vertices (z = 0), the UV of the proxy triangle over it.
 */
function uvStray(g: GeometryData, s: Segment): number {
  const v = s.vertices
  const uv = new Float32Array(s.extras!.buffer)
  let worst = 0
  for (let i = 0; i < g.positions.length / 3; i++) {
    const [x, y] = [g.positions[3 * i], g.positions[3 * i + 1]]
    let found = Infinity
    for (let t = 0; t < s.triangles && found === Infinity; t++) {
      const [a, b, c] = [s.index[3 * t], s.index[3 * t + 1], s.index[3 * t + 2]]
      const [ax, ay, bx, by, cx, cy] = [v[4 * a], v[4 * a + 1], v[4 * b], v[4 * b + 1], v[4 * c], v[4 * c + 1]]
      const d = (bx - ax) * (cy - ay) - (cx - ax) * (by - ay)
      if (Math.abs(d) < 1e-12) continue
      const wb = ((x - ax) * (cy - ay) - (cx - ax) * (y - ay)) / d
      const wc = ((bx - ax) * (y - ay) - (x - ax) * (by - ay)) / d
      const wa = 1 - wb - wc
      if (wa < -1e-6 || wb < -1e-6 || wc < -1e-6) continue
      const at = (k: number) => wa * uv[EXTRA_WORDS * a + k] + wb * uv[EXTRA_WORDS * b + k] + wc * uv[EXTRA_WORDS * c + k]
      found = Math.max(Math.abs(at(1) - g.uvs![2 * i]), Math.abs(at(2) - g.uvs![2 * i + 1]))
    }
    worst = Math.max(worst, found)
  }
  return worst
}

test('a proxy keeps its UVs within a texel of 512², or the slot stays as it is (C5c1 design「世界空间层」)', async () => {
  await MeshoptSimplifier.ready
  // A flat plane whose u is not linear in x: position alone would simplify it to two triangles.
  const plane = new PlaneGeometry(1, 1, 40, 40)
  const g = dataOf(plane)
  for (let i = 0; i < g.uvs!.length / 2; i++) g.uvs![2 * i] = g.uvs![2 * i] ** 3
  const original = buildSegment({ build: { kind: 'original' }, geometry: g, epsilon: 0 })
  const proxy = buildSegment({ build: { kind: 'proxy', level: 0 }, geometry: g, epsilon: 0.003 })
  assert.ok(proxy.triangles < original.triangles, `simplified: ${proxy.triangles} of ${original.triangles}`)
  const stray = uvStray(g, proxy)
  assert.ok(stray <= UV_TOLERANCE * 1.0001, `UVs within ${UV_TOLERANCE}: ${stray}`)
  // UVs stretched along a long surface: the second weight keeps them.
  const knot = dataOf(new TorusKnotGeometry(1, 0.3, 256, 32))
  const knotProxy = buildSegment({ build: { kind: 'proxy', level: 0 }, geometry: knot, epsilon: 0.003 })
  assert.ok(knotProxy.triangles < knot.index!.length / 3, `the knot simplified: ${knotProxy.triangles} of ${knot.index!.length / 3}`)
  // Simplified without minding the UVs (weight 0), they stray: the slot stays as it is.
  const index = Uint32Array.from(plane.index!.array)
  const blind = MeshoptSimplifier.simplify(index, g.positions, 3, 0, 0.003, ['ErrorAbsolute', 'LockBorder'])[0]
  assert.ok(blind.length < index.length / 10, 'position alone takes nearly everything away')
  const kept = simplify(g, index, [{ start: 0, count: index.length }], 0.003, [0])
  assert.equal(kept.index.length, index.length, 'every triangle kept')
  assert.equal(kept.g.positions.length, g.positions.length, 'every vertex kept')
})

test('the layer binds as many storage buffers as before: the extras take the colours’ place (probe kernel 7 of 8)', () => {
  const layer = new TraceLayer(2 * gib, 'count')
  assert.deepEqual(Object.keys(layer.stores), ['nodes', 'transforms', 'index', 'attributes'])
  assert.ok(layer.extrasNode, 'and the extras')
  assert.equal(FRAGMENT_STORAGE_BUFFERS, 6)
})

test('cache keys and the least-recently-used ledger (design「构建、缓存与提交」)', () => {
  const libs = 'three@0.186.1,three-mesh-bvh@0.9.15,meshoptimizer@1.1.1'
  assert.equal(cacheKey({ kind: 'original' }, 'model:rev_1#0'), `raw:model:rev_1#0:v5:sah-10-40:${libs}`)
  assert.equal(cacheKey({ kind: 'proxy', level: 2 }, 'model:rev_1#0'), `proxy@2:model:rev_1#0:v5:sah-10-40:${libs}`)
  const entries = [{ key: 'old', bytes: 40, used: 1 }, { key: 'new', bytes: 30, used: 3 }, { key: 'mid', bytes: 20, used: 2 }]
  assert.deepEqual(evictions(entries, 10, 100, 1000), [], 'room enough')
  assert.deepEqual(evictions(entries, 20, 100, 1000), ['old'], 'over the ceiling: the least recently used first')
  assert.deepEqual(evictions(entries, 60, 100, 1000), ['old', 'mid'])
  assert.deepEqual(evictions(entries, 10, 100, 5), ['old'], 'short of quota')
  assert.equal(evictions(entries, 200, 100, 1000), null, 'larger than the ceiling: not kept at all')
  assert.equal(evictions([], 10, 100, 5), null, 'no quota and nothing to drop')
})

import { Matrix4, Quaternion, Ray, Raycaster, SphereGeometry, Vector3 } from 'three'
import { ArraysDropped, MATERIAL_WORD, Space, TraceLayer } from '../src/creative-scene/render/trace/layer.ts'

/** The layer's buffers as the traversal reads them (three-mesh-bvh 0.9.15 bvh_RaycastFirstHit), on the CPU: the nearest hit, its instance's material row. */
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

test('a cache key names the libraries a segment came out of, as installed: an upgrade is another key (design A13)', () => {
  const installed = (name: string) => (JSON.parse(readFileSync(new URL(`../node_modules/${name}/package.json`, import.meta.url), 'utf8')) as { version: string }).version
  for (const [name, version] of Object.entries(BUILT_WITH)) assert.equal(version, installed(name), `${name} was upgraded: set cache.ts BUILT_WITH to ${installed(name)}`)
})

test('free ranges are taken first fit and given back merged, the tail shrinking with them', () => {
  const s = new Space(100)
  assert.deepEqual([s.take(10), s.take(20), s.take(30)], [0, 10, 30])
  s.give(10, 20)
  assert.equal(s.take(15), 10, 'first fit')
  assert.equal(s.wasted, 5)
  s.give(10, 15)
  s.give(30, 30)
  assert.deepEqual([s.tail, s.free], [10, []], 'merged, and back to the tail')
  assert.equal(s.take(91), null, 'no room')
})

test('the layer traces what three’s raycaster hits: segments rebased, the top level a leaf per instance, rows per instance (design「层与同步」)', () => {
  const layer = new TraceLayer(2 ** 31, 'test')
  const box = buildSegment({ build: { kind: 'original' }, geometry: dataOf(new BoxGeometry(1, 1, 1)), epsilon: 0 })
  const ball = buildSegment({ build: { kind: 'original' }, geometry: dataOf(new SphereGeometry(0.6, 24, 16)), epsilon: 0 })
  layer.commit('box', box, 3)
  layer.commit('ball', ball, 3)
  const at = (x: number, y: number, z: number, s = 1, turn = 0) => new Matrix4().compose(new Vector3(x, y, z), new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), turn), new Vector3(s, s, s))
  const instances = [
    { matrixWorld: at(0, 0, 0), segment: 'box', rows: [7] },
    { matrixWorld: at(3, 0, 0, 2, 0.5), segment: 'box', rows: [8] },
    { matrixWorld: at(-3, 0, 0), segment: 'ball', rows: [9] },
  ]
  layer.setInstances(instances)
  // The same scene for three's raycaster.
  const scene = new Scene()
  const meshes = [new Mesh(new BoxGeometry(1, 1, 1)), new Mesh(new BoxGeometry(1, 1, 1)), new Mesh(new SphereGeometry(0.6, 24, 16))]
  meshes.forEach((m, i) => {
    m.applyMatrix4(instances[i].matrixWorld)
    scene.add(m)
  })
  scene.updateMatrixWorld()
  const check = (what: string) => {
    let rays = 0
    for (let x = -5; x <= 5; x += 0.19)
      for (let y = -2; y <= 2; y += 0.41) {
        const origin = new Vector3(x, y, 6)
        const direction = new Vector3(0.05, -0.03, -1).normalize()
        const want = new Raycaster(origin, direction).intersectObjects(scene.children)[0]
        const got = traceCPU(layer, origin, direction)
        assert.equal(got === null, want === undefined, `${what}: (${x.toFixed(2)}, ${y.toFixed(2)}) hit or miss alike`)
        if (got && want) {
          assert.ok(Math.abs(got.dist - want.distance) < 1e-4, `${what}: distance ${got.dist} against ${want.distance}`)
          assert.equal(got.row, instances[meshes.indexOf(want.object as Mesh)].rows[0], `${what}: the instance's row`)
          rays++
        }
      }
    assert.ok(rays > 30, `${what}: ${rays} hits`)
  }
  check('as committed')
  // Moved: refit.
  instances[0].matrixWorld = at(0, 1, -1, 1, 1)
  meshes[0].matrix.identity().decompose(meshes[0].position, meshes[0].quaternion, meshes[0].scale)
  meshes[0].applyMatrix4(instances[0].matrixWorld)
  scene.updateMatrixWorld()
  layer.move([{ at: 0, matrixWorld: instances[0].matrixWorld }])
  check('moved')
  // A segment released, another committed into its room and past it: the buffers grow and keep what they hold.
  const nodesBefore = (layer as unknown as { stores: { nodes: unknown } }).stores.nodes
  layer.release('ball')
  const fine = buildSegment({ build: { kind: 'original' }, geometry: dataOf(new SphereGeometry(0.6, 96, 64)), epsilon: 0 })
  layer.commit('fine', fine, 3)
  instances[2].segment = 'fine'
  meshes[2].geometry = new SphereGeometry(0.6, 96, 64)
  layer.setInstances(instances)
  assert.equal((layer as unknown as { stores: { nodes: { value: unknown } } }).stores.nodes, nodesBefore, 'the storage node kept')
  assert.equal((layer as unknown as { stores: { nodes: { value: { array: unknown } } } }).stores.nodes.value.array, layer.arrays.nodes, 'its value the grown buffer')
  check('grown')
  // A free range below a segment in use: compacted, the segment moves down, rebased again.
  layer.commit('pad', box, 3)
  layer.commit('last', ball, 3)
  layer.release('pad')
  instances[2].segment = 'last'
  meshes[2].geometry = new SphereGeometry(0.6, 24, 16)
  layer.setInstances(instances)
  check('over a free range')
  assert.ok(layer.fragmentation > 0, 'a free range below the tail')
  layer.compact()
  assert.equal(layer.fragmentation, 0, 'none once compacted')
  assert.ok(layer.needsTop, 'the top level is laid again')
  layer.setInstances(instances)
  check('compacted')
  layer.setInstances([])
  assert.equal(traceCPU(layer, new Vector3(0, 0, 6), new Vector3(0, 0, -1)), null, 'no instance, no hit')
})

test('each root of an instance finds its own slot’s row (AC-S1-9)', () => {
  const layer = new TraceLayer(2 ** 31, 'test')
  // A face a group: px, nx, py, ny, pz, nz.
  const faces = buildSegment({ build: { kind: 'original' }, geometry: dataOf(new BoxGeometry(1, 1, 1)), epsilon: 0 })
  assert.equal(faces.roots.length, 6)
  assert.deepEqual(faces.rootGroups, [0, 1, 2, 3, 4, 5])
  layer.commit('faces', faces, 6)
  layer.setInstances([{ matrixWorld: new Matrix4(), segment: 'faces', rows: [10, 11, 12, 13, 14, 15] }])
  const along = (o: [number, number, number], d: [number, number, number]) => traceCPU(layer, new Vector3(...o), new Vector3(...d))?.row
  assert.equal(along([3, 0.1, 0.2], [-1, 0, 0]), 10, '+x')
  assert.equal(along([-3, 0.1, 0.2], [1, 0, 0]), 11, '−x')
  assert.equal(along([0.1, 3, 0.2], [0, -1, 0]), 12, '+y')
  assert.equal(along([0.1, 0.2, 3], [0, 0, -1]), 14, '+z')
  assert.equal(along([0.1, 0.2, -3], [0, 0, 1]), 15, '−z')
  // The library roots groups by where they lie, an empty one dropped: out of order, a root still finds its own group.
  const box = dataOf(new BoxGeometry(1, 1, 1))
  const shuffled = buildSegment({ build: { kind: 'original' }, geometry: { ...box, groups: [{ start: 18, count: 18 }, { start: 0, count: 0 }, { start: 0, count: 18 }] }, epsilon: 0 })
  assert.deepEqual(shuffled.rootGroups, [0, 2], 'the second half, then the first; the empty group has no root')
  layer.release('faces')
  layer.commit('shuffled', shuffled, 2)
  layer.setInstances([{ matrixWorld: new Matrix4(), segment: 'shuffled', rows: shuffled.rootGroups.map((g) => 20 + g) }])
  // BoxGeometry's index: px, nx, py in its first half, ny, pz, nz in its second.
  assert.equal(along([0.1, 0.2, 3], [0, 0, -1]), 20, '+z: the second half, group 0')
  assert.equal(along([3, 0.1, 0.2], [-1, 0, 0]), 22, '+x: the first half, group 2')
  const overlapping = buildSegment({ build: { kind: 'original' }, geometry: { ...box, groups: [{ start: 0, count: Infinity }, { start: 0, count: 18 }] }, epsilon: 0 })
  assert.deepEqual([overlapping.rootGroups, overlapping.triangles], [[0, 1], 18], 'overlapping groups each keep their triangles, as the raster draws both; a count of Infinity runs to the end')
  assert.equal(buildSegment({ build: { kind: 'original' }, geometry: { ...box, groups: [] }, epsilon: 0 }).roots.length, 1, 'one material: one root, its groups aside')
})

test('an export’s layer drops its arrays once drawn: the top level and transforms stay to write, a segment or a new layout is refused (design A5)', () => {
  const layer = new TraceLayer(2 ** 31, 'test')
  const box = buildSegment({ build: { kind: 'original' }, geometry: dataOf(new BoxGeometry(1, 1, 1)), epsilon: 0 })
  layer.commit('box', box, 2)
  const instances = [
    { matrixWorld: new Matrix4(), segment: 'box', rows: [1] },
    { matrixWorld: new Matrix4().makeTranslation(3, 0, 0), segment: 'box', rows: [2] },
  ]
  layer.setInstances(instances)
  const bytes = layer.bytes
  const nodes = layer.arrays.nodes.slice()
  layer.take()
  layer.dropArrays()
  assert.equal(layer.bytes, bytes, 'the bytes as allocated')
  // Two elements each: a pipeline built later still reads the vertices as an array of structs (three: more than one).
  assert.deepEqual([layer.arrays.index.length, layer.arrays.vertices.length, layer.arrays.extras.length], [2, 8, 2], 'the geometry let go')
  const kept = layer.arrays.nodes
  assert.ok(kept.length >= 8 && kept.length <= nodes.length - box.nodes.length, `the nodes up to the trees: ${kept.length} of ${nodes.length}`)
  assert.deepEqual(kept, nodes.subarray(0, kept.length), 'the top level as it was')
  const head = layer.arrays.nodes.slice()
  layer.move([{ at: 1, matrixWorld: new Matrix4().makeTranslation(5, 0, 0) }])
  assert.notDeepEqual(layer.arrays.nodes, head, 'a move refits the top level')
  assert.ok(layer.take() > 0, 'and uploads it')
  layer.setInstances([{ ...instances[0], rows: [4] }])
  assert.equal(layer.arrays.transforms[MATERIAL_WORD], 4, 'a row written')
  assert.throws(() => layer.commit('ball', buildSegment({ build: { kind: 'original' }, geometry: dataOf(new SphereGeometry(1, 8, 6)), epsilon: 0 })), ArraysDropped)
  const many = Array.from({ length: 40 }, (_, i) => ({ matrixWorld: new Matrix4().makeTranslation(i, 0, 0), segment: 'box', rows: [i] }))
  assert.throws(() => layer.setInstances(many), ArraysDropped, 'more instances than the top level has room for')
})

import { primitiveGeometry } from '../src/creative-scene/builtins/geometry.ts'
import { makeMaterial, slotOf } from '../src/creative-scene/materials/instances.ts'

test('a builtin is cached under its id and its parameters filled in and sorted; a material instance knows its slot material', () => {
  const a = primitiveGeometry('box@1', { width: 2 })!
  assert.match(a.userData.traceKey, /^builtin:box@1:\{.*"width":2.*\}$/)
  assert.equal(a.userData.traceKey, primitiveGeometry('box@1', { width: 2, height: 1 })!.userData.traceKey, 'a default given or left out is the same geometry')
  assert.notEqual(a.userData.traceKey, primitiveGeometry('box@1', { width: 3 })!.userData.traceKey)
  const paint: SlotMaterial = { kind: 'pattern', id: 'paint@1', params: { color: '#808080', roughness: 0.5, metalness: 0 } }
  const m = makeMaterial(paint, false)
  assert.equal(slotOf(m), paint)
  assert.equal(slotOf(new MeshBasicMaterial()), undefined, 'clay, ghosts and helpers have none')
})

import { Color, SpotLight } from 'three'
import { HEADER, LIGHT, LIGHT_ROW, MAPS_AT, MATERIAL_ROW, PRINCIPLED, UNKNOWN, presets, TraceTables } from '../src/creative-scene/render/trace/tables.ts'
import { LayerSlots, rowMaps } from '../src/creative-scene/render/trace/maps.ts'
import { SceneAreaLight, SceneSphereLight, SceneSunLight } from '../src/creative-scene/render/lightModel/lights.ts'

test('texture array layers by key: shared, given back and used again lowest first, grown by 1.25, none past the device’s (C5c1 design「世界空间层」)', () => {
  const slots = new LayerSlots(6)
  assert.equal(slots.room, 2, 'two layers at least: three takes one for a plain texture')
  assert.deepEqual(['color:a', 'color:b', 'color:c'].map((k) => slots.take(k)), [0, 1, 2])
  assert.equal(slots.room, 3, 'grown to take the third')
  assert.equal(slots.take('color:a'), 0, 'a key asked again shares its layer')
  slots.give('color:a')
  assert.equal(slots.layerOf('color:a'), 0, 'kept while another asker holds it')
  slots.give('color:a')
  slots.give('color:b')
  assert.equal(slots.layerOf('color:a'), undefined)
  assert.deepEqual([slots.take('color:d'), slots.take('color:e')], [0, 1], 'freed layers again, lowest first')
  assert.deepEqual(['color:f', 'color:g', 'color:h', 'color:i'].map((k) => slots.take(k)), [3, 4, 5, null], 'none past six')
  assert.equal(slots.room, 6, 'grown by 1.25 each time, never past the device’s')
  // An export asks for its keys sorted: the same keys, the same layers, whichever image comes first.
  const sorted = (keys: string[]) => {
    const s = new LayerSlots(256)
    return Object.fromEntries([...keys].sort().map((k) => [k, s.take(k)]))
  }
  assert.deepEqual(sorted(['orm:x.r|-|-', 'color:b', 'color:a']), sorted(['color:a', 'orm:x.r|-|-', 'color:b']))
})

test('a slot’s textures in its row: the layers once written, the mapping, and clip held against the opacity (C5c1)', () => {
  const params = { color: '#ffffff', roughness: 1, metalness: 0, emissive: '#000000', emissive_intensity: 0 }
  const layerOf = (key: string) => ({ 'color:c1': 4, 'normal:n1': -1 })[key] ?? -1
  const aspectOf = (key: string) => (key === 'color:c1' ? 2 : 1)
  assert.deepEqual(rowMaps({ kind: 'principled', params }, layerOf, aspectOf), { layers: [-1, -1, -1, 0], emissive: -1, transform: [1, 1, 0, 1], clip: 0 }, 'a plain slot')
  const maps = { base_color: { content_revision_id: 'c1' }, normal: { content_revision_id: 'n1' } }
  const box = rowMaps({ kind: 'principled', params, texturing: { maps, mapping: { kind: 'triplanar', size_m: 0.5, rotation_deg: 90, normal_strength: 0.5 } } }, layerOf, aspectOf)
  assert.deepEqual(box.layers, [4, -1, -1, 0], 'the colour written, the normal not yet: −1, no ORM')
  assert.deepEqual(box.transform.map((v) => +v.toFixed(6)), [2, 4, +(Math.PI / 2).toFixed(6), 0.5], 'a tile 0.5 m wide, as tall as the image says (2:1)')
  const uv = rowMaps({ kind: 'principled', params, texturing: { maps, mapping: { kind: 'uv', repeat: [3, 2] } } }, layerOf, aspectOf)
  assert.deepEqual([uv.layers[3], uv.transform[0], uv.transform[1]], [1, 3, 2], 'UV: the repeat')
  // scene-glb-import: an emission map is a layer of the colours, the base colour's own when both name one image.
  const glow = rowMaps({ kind: 'principled', params, texturing: { maps: { emissive: { content_revision_id: 'c1' } }, mapping: { kind: 'uv' } } }, layerOf, aspectOf)
  assert.deepEqual([glow.layers, glow.emissive], [[-1, -1, -1, 1], 4])
  const clip = (opacity: number, cutoff?: number) => rowMaps({ kind: 'principled', params: { ...params, opacity }, texturing: { maps, alpha_mode: 'clip', ...(cutoff === undefined ? {} : { alpha_cutoff: cutoff }) } }, layerOf, aspectOf).clip
  assert.equal(clip(1), 0.5, 'the default cutoff')
  assert.equal(clip(0.8, 0.4), 0.5, 'opacity × alpha ≥ cutoff, as alpha ≥ cutoff / opacity')
  assert.ok(clip(0) > 1, 'opacity 0 cuts everywhere')
  assert.equal(rowMaps({ kind: 'principled', params, texturing: { maps, alpha_mode: 'blend' } }, layerOf, aspectOf).clip, 0, 'blend is not traced as cut')
})

test('one table: a header, a material row a traced mesh, a light row a light (design「内部类型」, D6)', () => {
  const tables = new TraceTables()
  const f = () => (tables.node as unknown as { value: { array: Float32Array } }).value.array
  const vec4 = (i: number) => [...f().subarray(i * 4, i * 4 + 4)]
  const near = (got: number[], want: number[], what: string) => assert.ok(got.every((v, i) => Math.abs(v - want[i]) < 1e-5), `${what}: ${got} against ${want}`)
  const row = (r: number, v: number) => vec4(HEADER + r * MATERIAL_ROW + v)
  tables.setMaterial(0, { kind: 'principled', params: { color: '#ff0000', roughness: 0.3, metalness: 1, emissive: '#000000', emissive_intensity: 0 }, vertexColors: true }, true)
  tables.setMaterial(1, { kind: 'pattern', id: 'plaster@1', params: { color: '#d8d0c2', mottle: 0.4, roughness: 0.9, metalness: 0 } }, false)
  tables.setMaterial(2, { kind: 'unknown' }, false)
  assert.deepEqual(row(0, 0), [PRINCIPLED, 1, 1, 0], 'principled, double-sided, vertex colours')
  near(row(0, 1), [1, 0, 0, 0], 'its colour, linear')
  near(row(0, 2), [0.3, 0, 0, 0], 'its roughness')
  assert.deepEqual(row(1, 0), [2 + presets.indexOf('plaster@1'), 0, 0, 0], 'a preset by its place')
  near(row(1, 2), [0.4, 0, 0, 0], 'its parameters in the catalog’s order')
  assert.deepEqual(row(2, 0), [UNKNOWN, 0, 0, 0])
  // A preset the hit has no function for: as the raster draws it, principled with its colour, roughness and metalness.
  tables.setMaterial(3, { kind: 'pattern', id: 'nosuch@1', params: { color: '#00ff00', roughness: 0.25 } }, false)
  assert.deepEqual(row(3, 0), [PRINCIPLED, 0, 0, 0])
  near(row(3, 1), [0, 1, 0, 0], 'its colour')
  near([row(3, 2)[0], row(3, 3)[0]], [0.25, 0], 'its roughness, metalness 0')
  // A slot's textures (C5c1): the clip value in the first vec4, the layers and the mapping in the 9th and 10th, the emission map's layer in the 11th.
  tables.setMaterial(4, { kind: 'principled', params: { color: '#ffffff', roughness: 1, metalness: 0, emissive: '#000000', emissive_intensity: 0 } }, false, { layers: [3, -1, 7, 1], emissive: 5, transform: [2, 3, 0.5, 0.8], clip: 0.625 })
  assert.deepEqual(row(4, 0), [PRINCIPLED, 0, 0, 0.625])
  assert.deepEqual(row(4, MAPS_AT), [3, -1, 7, 1])
  near(row(4, MAPS_AT + 1), [2, 3, 0.5, 0.8], 'scale, rotation, strength')
  assert.deepEqual(row(4, MAPS_AT + 2), [5, 1, 0, 0], 'the emission map’s layer and castShadow=1 in the 11th')
  assert.deepEqual(row(0, MAPS_AT), [-1, -1, -1, 0], 'none without textures')
  assert.deepEqual(row(0, MAPS_AT + 2), [-1, 1, 0, 0])
  tables.setMaterial(6, { kind: 'unknown' }, false, undefined, false)
  assert.deepEqual(row(6, MAPS_AT + 2), [-1, 0, 0, 0], 'castShadow=false writes 0 into row(MAPS_AT+2).y with zero extra vec4s')
  // principled's vertex_color sets the vertex colours as a model's own colours do (scene-glb-import).
  tables.setMaterial(5, { kind: 'principled', params: { color: '#ffffff', roughness: 1, metalness: 0, emissive: '#000000', emissive_intensity: 0, vertex_color: true } }, false)
  assert.deepEqual(row(5, 0), [PRINCIPLED, 0, 1, 0])
  // Past its room: a larger buffer behind the same node, keeping the rows.
  tables.setMaterial(40, { kind: 'unknown' }, false)
  assert.deepEqual(row(0, 0), [PRINCIPLED, 1, 1, 0], 'kept when grown')
  const scene = new Scene()
  // Sized as the document's lights are (scene-light-radius): the sun 0.545° across, the point light 0.2 m.
  const sun = Object.assign(new SceneSunLight(), { castShadow: true, intensity: 2, size: 0.545 })
  sun.position.set(0, 10, 0)
  const point = Object.assign(new SceneSphereLight(), { intensity: 3, distance: 5, decay: 2, size: 0.2 })
  point.color.set('#ff0000')
  point.position.set(1, 2, 3)
  const spot = new SpotLight('#ffffff', 4, 10, Math.PI / 4, 0.5, 2)
  spot.position.set(0, 5, 0)
  // An ellipse 0.5 × 0.25 m (data: 面光源), stretched 2× along its X: its face's half axes as the world has them.
  const area = Object.assign(new SceneAreaLight(), { castShadow: true, intensity: 100, width: 0.5, height: 0.25, shape: 'ellipse' as const })
  area.color.set('#00ff00')
  area.position.set(-1, 3, 2)
  area.scale.set(2, 1, 1)
  scene.add(sun, sun.target, point, spot, spot.target, area)
  scene.updateMatrixWorld()
  tables.setLights({ lights: [sun, point, spot, area], ambient: new Color(0.1, 0.2, 0.3) }, scene)
  const [lights, first, materials] = vec4(0)
  assert.equal(lights, 4)
  assert.equal(first, HEADER + materials * MATERIAL_ROW, 'the lights after the materials’ room')
  near(vec4(1), [0.1, 0.2, 0.3, 0], 'ambient')
  near(vec4(first), [LIGHT.directional, 1, 0, 0], 'a sun that casts')
  near(vec4(first + 1), [0, 1, 0, 0], 'towards it')
  near(vec4(first + 2), [2, 2, 2, 0], 'colour × intensity')
  near(vec4(first + 4), [Math.sin((0.545 * Math.PI) / 360), 0, 0, 0], 'the sun\'s size: sin(θ/2)')
  const p = first + LIGHT_ROW
  near(vec4(p), [LIGHT.point, 0, 5, 2], 'a point light: its distance and decay')
  near(vec4(p + 1), [1, 2, 3, 0], 'where it is')
  near(vec4(p + 4), [0.2, 0, 0, 0], 'its radius')
  const q = first + 2 * LIGHT_ROW
  near(vec4(q), [LIGHT.spot, 0, 10, 2], 'a spot')
  near(vec4(q + 1), [0, 5, 0, Math.cos(Math.PI / 4)], 'where it is, its cone')
  assert.ok(Math.abs(vec4(q + 2)[3] - Math.cos((Math.PI / 4) * 0.5)) < 1e-6, 'where its penumbra starts')
  near(vec4(q + 3), [0, -1, 0, 0], 'the way it shines')
  near(vec4(q + 4), [0, 0, 0, 0], 'three\'s own spot: no size')
  const r = first + 3 * LIGHT_ROW
  near(vec4(r), [LIGHT.area, 1, 1, 0], 'an area light that casts, an ellipse')
  near(vec4(r + 1), [-1, 3, 2, 0], 'its centre')
  near(vec4(r + 2), [0, 100, 0, 0], 'colour × luminance')
  near(vec4(r + 3), [0.5, 0, 0, 0], 'half its width, scaled')
  near(vec4(r + 4), [0, 0.125, 0, 0], 'half its height')
  assert.equal(tables.lightIndexOf(sun), 0)
  assert.equal(tables.lightIndexOf(point), 1)
  assert.equal(tables.lightIndexOf(spot), 2)
  assert.equal(tables.lightIndexOf(area), 3)
  assert.equal(tables.lightIndexOf(new PointLight()), -1, 'absent light returns -1')
  tables.setLights({ lights: [area], ambient: new Color(0, 0, 0) }, scene)
  assert.equal(tables.lightIndexOf(sun), -1, 'cleared when light turns off (intensity 0)')
  assert.equal(tables.lightIndexOf(area), 0, 'dynamic index updated when light list shrinks')
})

import { TraceBase, type TraceStatus } from '../src/creative-scene/render/trace/base.ts'
import { GeometryFailed, geometryData, type Builds } from '../src/creative-scene/render/trace/pool.ts'
import type { SceneGPU } from '../src/creative-scene/render/gpu.ts'

// The base's orchestration (S1 design「底座的状态」, A13): an export's base, which packs once everything is back,
// on a device of its own and builds of its own, both here.

/** A device as the base sees it: how much a buffer binds, the buffers let go, its errors. */
function deviceOf(maxBinding = 2 ** 31) {
  const released = new Set<object>()
  const listeners = new Set<(message: string) => void>()
  const gpu = {
    trace: { supported: true, maxBinding, maxLayers: 256 },
    release: (a: object) => released.add(a),
    onError: (l: (message: string) => void) => (listeners.add(l), () => listeners.delete(l)),
  }
  return {
    gpu: gpu as unknown as SceneGPU,
    released,
    error: (message: string) => listeners.forEach((l) => l(message)),
  }
}

/** Builds as the pool's, done here; a key in fails is refused with its error. */
function buildsOf(fails = new Map<string, Error>()): Builds {
  return {
    async build(source, build, epsilon = 0) {
      const e = fails.get(source.key)
      if (e) throw e
      return { segment: buildSegment({ build, epsilon, geometry: geometryData(source.geometry, source.grouped) }), cached: false, ms: 0 }
    },
  }
}

/** Syncs, the builds coming back between them, till the status is as wanted. */
async function until(base: TraceBase, done: (s: TraceStatus) => boolean, what: string) {
  for (let i = 0; i < 400; i++) {
    base.sync()
    if (done(base.state)) return
    await new Promise((resolve) => setTimeout(resolve, 1))
  }
  assert.fail(`${what}: still ${JSON.stringify(base.state)}`)
}

const ready = (tier: 'full' | 'proxy') => (s: TraceStatus) => s.state === 'ready' && s.tier === tier && s.pending === 0

function sceneWith() {
  const scene = new Scene()
  const red: SlotMaterial = { kind: 'pattern', id: 'paint@1', params: { color: '#ff0000', roughness: 0.5, metalness: 0 } }
  const blue: SlotMaterial = { kind: 'pattern', id: 'paint@1', params: { color: '#0000ff', roughness: 0.5, metalness: 0 } }
  const materials = { red: makeMaterial(red, false), blue: makeMaterial(blue, false) }
  const add = (id: string, mesh: Mesh) => {
    const g = new Group()
    g.userData = { objectID: id }
    g.add(mesh)
    scene.add(g)
    scene.updateMatrixWorld()
    return mesh
  }
  const remove = (mesh: Mesh) => {
    scene.remove(mesh.parent!)
    scene.updateMatrixWorld()
  }
  const keyed = (key: string, g: BufferGeometry = new BoxGeometry()) => ((g.userData.traceKey = key), g)
  return { scene, red, blue, materials, add, remove, keyed }
}

test('plain shots skip map shaders, clip-only materials restore them and live edits keep them', async () => {
  await MeshoptSimplifier.ready
  for (const incremental of [false, true]) {
    const { gpu } = deviceOf()
    const { scene, materials, add, keyed } = sceneWith()
    const mesh = add('sobj_plain', new Mesh(keyed('plain'), materials.red))
    const base = new TraceBase(gpu, scene, { incremental, builds: buildsOf() })
    const clip = makeMaterial(catalogMaterial('principled@1', { opacity: 0.2 }, { alpha_mode: 'clip' })!, false)
    try {
      // Material rows are synced even while the viewport debounces its BVH build.
      if (incremental) base.sync()
      else await until(base, ready('full'), 'plain layer')
      const original = base.handle()?.key
      assert.equal(base.tables.maps, incremental ? base.maps : null)
      mesh.material = clip
      base.sync()
      assert.equal(base.tables.maps, base.maps, 'constant alpha below cutoff still cuts')
      if (!incremental) assert.notEqual(base.handle()!.key, original)
      mesh.material = materials.red
      base.sync()
      assert.equal(base.tables.maps, incremental ? base.maps : null)
      if (!incremental) assert.equal(base.handle()!.key, original)
    } finally {
      base.dispose()
      clip.dispose()
    }
  }
})

test('shared live views specialize once, expand for procedural and cutout materials and keep them on undo', async () => {
  await MeshoptSimplifier.ready
  const gpu = { ...deviceOf().gpu, sharedViews: true }
  const { scene, materials, add, keyed } = sceneWith()
  const plain = makeMaterial(catalogMaterial('principled@1', { roughness: 0.35 })!, false)
  const clip = makeMaterial(catalogMaterial('principled@1', { opacity: 0.2 }, { alpha_mode: 'clip' })!, false)
  const mesh = add('sobj_plain', new Mesh(keyed('shared'), plain))
  const base = new TraceBase(gpu, scene, { incremental: true, builds: buildsOf() })
  let stage = 0
  let film = 0
  const stopStage = base.watchView(() => { stage++ })
  const stopFilm = base.watchView(() => { film++ })
  try {
    assert.ok(await base.ready(5000))
    assert.ok(ready('full')(base.state))
    const main = {}, monitor = {}
    base.takeEdits(main)
    base.takeEdits(monitor)
    mesh.position.x = 1
    scene.updateMatrixWorld()
    base.sync()
    const a = base.takeEdits(main)
    assert.ok(!a.isEmpty() && base.takeEdits(main).isEmpty())
    mesh.position.x = 2
    scene.updateMatrixWorld()
    base.sync()
    assert.ok(base.takeEdits(monitor).equals(a.union(base.takeEdits(main))))
    base.forgetVolume(main)
    base.forgetVolume(monitor)
    const original = base.handle()!.key
    assert.equal(base.tables.maps, null)
    assert.equal(base.tables.patterns, false)
    assert.equal(base.tables.cutout, 'none')
    const n = film
    mesh.material = materials.red
    base.sync()
    const patterned = base.handle()!.key
    assert.notEqual(patterned, original)
    assert.equal(base.tables.patterns, true)
    assert.equal(base.tables.maps, null)
    assert.equal(stage, film)
    assert.ok(film > n)
    stopFilm()
    const hidden = film
    mesh.material = clip
    base.sync()
    const full = base.handle()!.key
    assert.notEqual(full, patterned)
    assert.equal(base.tables.maps, base.maps)
    assert.equal(base.tables.cutout, 'constant')
    assert.ok(stage > film)
    assert.equal(film, hidden)
    mesh.material = plain
    base.sync()
    assert.equal(base.handle()!.key, full)
    assert.equal(base.materialVersion, 2)
  } finally {
    stopStage()
    stopFilm()
    base.dispose()
    plain.dispose()
    clip.dispose()
    materials.red.dispose()
    materials.blue.dispose()
  }
})

test('an export’s layer is laid out once for all it holds, the top level’s room with it; one material draws a geometry as one root (design A9, A13)', async () => {
  const { gpu } = deviceOf()
  const { scene, red, blue, materials, add, keyed } = sceneWith()
  const faces = keyed('builtin:box@1:{"faces":1}')
  const twoTone = [materials.red, materials.blue, materials.red, materials.blue, materials.red, materials.blue]
  for (let i = 0; i < 20; i++) add(`sobj_${String(i).padStart(2, '0')}`, new Mesh(faces, twoTone)).position.set(i * 2, 0, 0)
  add('sobj_z', new Mesh(faces, materials.red)).position.set(-3, 0, 0)
  scene.updateMatrixWorld()
  const base = new TraceBase(gpu, scene, { incremental: false, builds: buildsOf() })
  assert.ok(await base.ready(5000))
  assert.deepEqual(base.state, { state: 'ready', tier: 'full', pending: 0 })
  const layer = base.handle()!.reflect
  assert.equal(layer.layouts, 1, 'one layout, the top level’s 121 leaves made room for with the rest')
  assert.equal(layer.placed.get('builtin:box@1:{"faces":1}+groups')!.rootBases.length, 6, 'a root a group, drawn a material a group')
  assert.equal(layer.placed.get('builtin:box@1:{"faces":1}')!.rootBases.length, 1, 'one material: one root')
  const slotAt = (o: [number, number, number], d: [number, number, number]) => base.slots[traceCPU(layer, new Vector3(...o), new Vector3(...d))!.row].material
  assert.equal(slotAt([0.1, 0.2, 3], [0, 0, -1]), red, '+z, the group of material index 4')
  assert.equal(slotAt([0.1, 0.2, -3], [0, 0, 1]), blue, '−z, index 5')
  assert.equal(slotAt([-3.1, 0.2, 3], [0, 0, -1]), red, 'the one-material box')
})

test('the tier: an original the device cannot bind goes to the proxies, and is tried again once the scene is well below it (design「分档」, D9)', async () => {
  await MeshoptSimplifier.ready
  // A finely divided flat plane: its proxy is a sliver of it. Its original's index needs some 100 KB with room to spare.
  const { gpu } = deviceOf(40_000)
  const { scene, materials, add } = sceneWith()
  const mesh = add('sobj_a', new Mesh(new PlaneGeometry(1, 1, 60, 60), materials.red))
  const base = new TraceBase(gpu, scene, { incremental: false, builds: buildsOf() })
  await until(base, ready('proxy'), 'to the proxies')
  mesh.geometry = new PlaneGeometry(1, 1, 4, 4)
  await until(base, ready('full'), 'back to the original')
})

test('more instances than the device binds: the top level is judged, not thrown out of the frame (design A13)', async () => {
  const { gpu } = deviceOf(20_000)
  const { scene, materials, add, keyed } = sceneWith()
  const box = keyed('builtin:box@1:{}')
  for (let i = 0; i < 10; i++) add(`sobj_${String(i).padStart(3, '0')}`, new Mesh(box, materials.red))
  const base = new TraceBase(gpu, scene, { incremental: false, builds: buildsOf() })
  await until(base, ready('full'), 'ten boxes')
  // A hundred transform slots need some 27 KB with room to spare.
  for (let i = 10; i < 100; i++) add(`sobj_${String(i).padStart(3, '0')}`, new Mesh(box, materials.red))
  await until(base, (s) => s.state === 'tooLarge', 'a hundred: the proxies are no smaller')
})

test('a geometry whose build fails is left out and the rest traced; the layer fails as a whole on what touches all of it, retried once a scene change (design A13)', async () => {
  const { gpu, error } = deviceOf()
  const { scene, materials, add, remove, keyed } = sceneWith()
  const fails = new Map<string, Error>([['bad', new GeometryFailed('坏的几何')]])
  const warn = console.warn
  console.warn = () => {}
  try {
    add('sobj_a', new Mesh(keyed('a'), materials.red))
    add('sobj_b', new Mesh(keyed('bad'), materials.red))
    add('sobj_c', new Mesh(keyed('c'), materials.red))
    const base = new TraceBase(gpu, scene, { incremental: false, builds: buildsOf(fails) })
    await until(base, ready('full'), 'the rest')
    assert.deepEqual([...base.handle()!.reflect.placed.keys()].sort(), ['a', 'c'])
    // A worker that did not load: the layer fails, its layers go; a scene change tries again.
    fails.set('lost', new Error('构建线程出错'))
    const lost = add('sobj_d', new Mesh(keyed('lost'), materials.red))
    await until(base, (s) => s.state === 'failed', 'a worker lost')
    assert.equal(base.handle(), null)
    fails.delete('lost')
    remove(lost)
    await until(base, ready('full'), 'retried')
    // Ready again: the next failure is retried too.
    fails.set('lost', new Error('构建线程出错'))
    const again = add('sobj_d', new Mesh(keyed('lost'), materials.red))
    await until(base, (s) => s.state === 'failed', 'lost again')
    fails.delete('lost')
    remove(again)
    await until(base, ready('full'), 'retried again')
    // Q4 J6: traced_shadow_mask single-pass errors (even mentioning trace_ buffers) must NOT fail TraceBase.
    error('[RenderPipeline "traced_shadow_mask"] fragment_traced_shadow_mask binding trace_original_nodes invalid')
    assert.equal(base.state.state, 'ready', 'traced_shadow_mask error isolated from TraceBase')
    error('fragment_traced_final_gather shader binding trace_original_nodes invalid')
    error('traced_final_gather_filter pipeline validation failed')
    assert.equal(base.state.state, 'ready')
    // The device refusing the layer's buffers (they are named for it).
    error('[Buffer "trace_original_nodes"] Out of memory while creating buffer')
    assert.equal(base.state.state, 'failed')
    error('something else')
    add('sobj_e', new Mesh(keyed('e'), materials.red))
    await until(base, ready('full'), 'retried after the device error')
    // The reflections' shader refused on the device (SceneRenderer, SceneGPU.pipelineFailed): for good.
    base.fail(true)
    add('sobj_f', new Mesh(keyed('f'), materials.red))
    for (let i = 0; i < 5; i++) base.sync()
    assert.equal(base.state.state, 'failed', 'not tried again')
  } finally {
    console.warn = warn
  }
})

test('ready waits for the next shot’s traced geometry before binding the probe kernels', async () => {
  await MeshoptSimplifier.ready
  const { gpu } = deviceOf()
  const { scene, materials, add, keyed } = sceneWith()
  const actor = new Mesh(keyed('posed-a'), materials.red)
  add('sobj_actor', actor)
  const base = new TraceBase(gpu, scene, { incremental: false, builds: buildsOf() })
  assert.ok(await base.ready(5000))
  const first = base.handle()!
  assert.ok(first)
  base.drawn()
  actor.geometry = keyed('posed-b', new SphereGeometry(1, 8, 6))
  assert.ok(await base.ready(5000))
  assert.deepEqual(base.state, { state: 'ready', tier: 'full', pending: 0 })
  const second = base.handle()!
  assert.notEqual(second.probes, first.probes)
  assert.ok(second.reflect.placed.has('posed-b'))
  for (let frame = 0; frame < 6; frame++) {
    base.sync()
    assert.equal(base.handle()?.key, second.key, 'the warm-up must not retire its bound layers')
  }
  base.dispose()
})

test('buffers laid out again go at once, a dropped layer’s at the next sync (the frame that dropped it may draw it); an export’s layer that let its arrays go packs again (design A5, A13)', async () => {
  const { gpu, released } = deviceOf()
  const { scene, materials, add, keyed } = sceneWith()
  add('sobj_a', new Mesh(keyed('a'), materials.red))
  const base = new TraceBase(gpu, scene, { incremental: false, builds: buildsOf() })
  assert.ok(await base.ready(5000))
  const first = base.handle()!
  const nodesOf = (h: { reflect: TraceLayer }) => (h.reflect.stores.nodes as unknown as { value: object }).value
  const kept = nodesOf(first)
  assert.ok(released.size >= 4 && !released.has(kept), 'the first layout’s buffers let go, not the ones in use')
  base.drawn()
  assert.ok(first.reflect.dropped)
  // A new geometry for a layer that let its arrays go: packed again in a new layer.
  add('sobj_b', new Mesh(keyed('b', new SphereGeometry(1, 8, 6)), materials.red))
  base.sync()
  assert.ok(!released.has(kept), 'not in the sync that dropped it')
  await until(base, ready('full'), 'packed again')
  assert.notEqual(base.handle()!.key, first.key)
  assert.ok(released.has(kept), 'at a later sync')
})

// --- S2 scene-probe-gi: both precisions served, and what the probes are told -----

import { preExposure } from '../src/creative-scene/world/exposure.ts'
import { gpuTestHooks } from '../src/creative-scene/render/gpu.ts'

test('at tier 1 the reflections trace the original and the probes the proxies, ready once both are in; at tier 2 both trace the proxies (S2 design「底座的两份精度」)', async () => {
  await MeshoptSimplifier.ready
  const { gpu } = deviceOf()
  const { scene, materials, add, keyed } = sceneWith()
  add('sobj_a', new Mesh(keyed('a'), materials.red))
  add('sobj_b', new Mesh(keyed('b', new SphereGeometry(1, 8, 6)), materials.red)).position.set(3, 0, 0)
  const base = new TraceBase(gpu, scene, { incremental: false, builds: buildsOf() })
  const seen: string[] = []
  base.subscribe((s) => seen.push(s.state === 'ready' ? `ready/${s.tier}` : s.state))
  assert.ok(await base.ready(5000))
  assert.deepEqual(seen.filter((s) => s.startsWith('ready')), ['ready/full'], 'ready once, at tier 1: never at tier 2 first')
  const h = base.handle()!
  assert.notEqual(h.reflect, h.probes)
  assert.deepEqual([...h.reflect.placed.keys()].sort(), ['a', 'b'], 'the reflections: the original')
  assert.ok([...h.probes.placed.keys()].every((k) => /^[ab]@-?\d+$/.test(k)), `the probes: the proxies, ${[...h.probes.placed.keys()]}`)
  // The e2e's AC-S2-8: the probes trace the original at tier 1, another key.
  gpuTestHooks.probeLayer = 'original'
  try {
    assert.equal(base.handle()!.probes, h.reflect)
    assert.notEqual(base.handle()!.key, h.key)
  } finally {
    gpuTestHooks.probeLayer = 'proxy'
  }
  base.drawn()
  assert.ok(h.reflect.dropped && h.probes.dropped, 'an export lets both layers’ arrays go once drawn')

  // Tier 2: the original past what the device binds (as the tier test above); the reflections trace the proxies the probes do.
  const small = deviceOf(40_000)
  const plane = sceneWith()
  plane.add('sobj_a', new Mesh(new PlaneGeometry(1, 1, 60, 60), plane.materials.red))
  const tier2 = new TraceBase(small.gpu, plane.scene, { incremental: false, builds: buildsOf() })
  await until(tier2, ready('proxy'), 'to the proxies')
  assert.equal(tier2.handle()!.reflect, tier2.handle()!.probes)
  gpuTestHooks.probeLayer = 'original'
  try {
    assert.equal(tier2.handle()!.probes, tier2.handle()!.reflect, 'no original to trace at tier 2: the proxies still')
  } finally {
    gpuTestHooks.probeLayer = 'proxy'
  }
})

test('the probes are told what changed: geometry by geometryVersion and where (takeEdits), light by lightingVersion, the exposure not (S2 design「编辑的分类」)', async () => {
  await MeshoptSimplifier.ready
  const { gpu } = deviceOf()
  const { scene, materials, add, remove, keyed } = sceneWith()
  const sun = new DirectionalLight(0xffffff, 3)
  sun.userData.baseIntensity = 3
  // The scene's ambient light is not exposed (objects/Lighting.tsx) and k is 1 wherever there is one; here it is
  // scaled with the sun, so that only the exposure moves.
  const fill = new AmbientLight(0xffffff, 0.5)
  scene.add(sun, fill)
  const a = add('sobj_a', new Mesh(keyed('a'), materials.red))
  add('sobj_ground', new Mesh(keyed('builtin:ground@1:{}', new PlaneGeometry(200, 200)), materials.red))
  const base = new TraceBase(gpu, scene, { incremental: false, builds: buildsOf() })
  assert.ok(await base.ready(5000))
  base.takeEdits()
  const sync = () => (base.sync(), { geometry: base.geometryVersion, lighting: base.lightingVersion })
  const still = sync()
  assert.deepEqual(sync(), still, 'nothing changed: neither counts')
  // The ground is left out of the bounds: the unit box alone.
  assert.deepEqual([base.bounds.min.toArray(), base.bounds.max.toArray()], [[-0.5, -0.5, -0.5], [0.5, 0.5, 0.5]])

  // A move: a geometry change, edited where it was and where it is.
  a.position.set(4, 0, 0)
  scene.updateMatrixWorld()
  assert.deepEqual(sync(), { ...still, geometry: still.geometry + 1 })
  const edited = base.takeEdits()
  assert.deepEqual([edited.min.toArray(), edited.max.toArray()], [[-0.5, -0.5, -0.5], [4.5, 0.5, 0.5]])
  assert.ok(base.takeEdits().isEmpty(), 'taken once')
  assert.deepEqual([base.bounds.min.x, base.bounds.max.x], [3.5, 4.5], 'the bounds follow')
  // Hidden, and shown again: each a change.
  a.visible = false
  assert.equal(sync().geometry, still.geometry + 2)
  a.visible = true
  assert.equal(sync().geometry, still.geometry + 3)

  // The exposure alone: the lights scaled by k, k with them; neither counts.
  const lit = sync()
  preExposure.value = 4
  try {
    sun.intensity = 3 * 4
    fill.intensity = 0.5 * 4
    assert.deepEqual(sync(), lit, 'the exposure is not a change of light')
    // A light changed, unexposed: the lighting counts, the geometry not.
    sun.color.set(0xffeedd)
    assert.deepEqual(sync(), { ...lit, lighting: lit.lighting + 1 })
    sun.position.set(1, 2, 3)
    scene.updateMatrixWorld()
    assert.equal(sync().lighting, lit.lighting + 2, 'the sun turned')
    // A material: its row written again.
    a.material = materials.blue
    const recoloured = sync()
    assert.equal(recoloured.lighting, lit.lighting + 3)
    assert.equal(recoloured.geometry, lit.geometry, 'a material is no geometry change')
    // Toggling mesh.castShadow updates TraceTables row(MAPS_AT+2).y and bumps lightingVersion.
    const castWord = (HEADER + MAPS_AT + 2) * 4 + 1
    assert.equal(base.tables.data[castWord], 0, 'Three Mesh defaults castShadow=false')
    a.castShadow = true
    const casting = sync()
    assert.equal(casting.lighting, lit.lighting + 4, 'castShadow=true rewrites material row')
    assert.equal(casting.geometry, lit.geometry)
    assert.equal(base.tables.data[castWord], 1)
    a.castShadow = false
    assert.equal(sync().lighting, lit.lighting + 5, 'castShadow=false rewrites material row')
    assert.equal(base.tables.data[castWord], 0)
  } finally {
    preExposure.value = 1
  }
  // One gone: a change where it was.
  remove(a)
  base.takeEdits()
  assert.equal(sync().geometry, lit.geometry + 1)
  assert.deepEqual(base.takeEdits().max.toArray(), [4.5, 0.5, 0.5])
  assert.ok(base.bounds.isEmpty(), 'nothing but the ground')
})

test('gather builds both paths, keeps the bounce bias along the face and requires a cutoff fallback', async () => {
  await MeshoptSimplifier.ready
  const { hitShading } = await import('../src/creative-scene/render/trace/hit.ts')
  const { Fn, float, vec3, uint } = await import('three/tsl')
  const { gpu } = deviceOf()
  const { scene, materials, add, keyed } = sceneWith()
  add('sobj_a', new Mesh(keyed('a'), materials.red))
  const base = new TraceBase(gpu, scene, { incremental: false, builds: buildsOf() })
  await until(base, ready('full'), 'gather')
  const h = base.handle()!
  const shading = hitShading(h.reflect, h.tables, scene)
  let biasChecks = 0
  let cutoffChecks = 0
  const options = {
    fill: float(0),
    indirect(_p: unknown, geom: unknown, _normal: unknown, view: unknown) {
      assert.equal(view, geom)
      biasChecks++
      return vec3(0)
    },
  }
  const args = [vec3(0), vec3(0, 1, 0), uint(0)] as const
  // @ts-expect-error A finite ray cannot use sky radiance on a miss.
  assert.throws(() => shading.gatherOne(...args, { ...options, maxDistance: 1 }), /cutoffFallback/)
  const graph = Fn(() => {
    const sky = shading.gatherOne(...args, options)
    const cut = shading.gatherOne(...args, { ...options, maxDistance: 2, cutoffFallback() { cutoffChecks++; return vec3(1) } })
    return sky.L.add(cut.L).add(cut.hitKind).add(sky.t)
  })()
  const { WebGPURenderer, NodeMaterial, PerspectiveCamera } = await import('three/webgpu')
  const renderer = new WebGPURenderer({ canvas: { style: {} } as never })
  Object.assign(renderer, { hasFeature: () => false })
  Object.assign(renderer.backend, { renderer })
  const mat = new NodeMaterial()
  mat.fragmentNode = graph
  const builder = renderer.backend.createNodeBuilder(new Mesh(keyed('b'), mat), renderer)
  Object.assign(builder, { scene, camera: new PerspectiveCamera(), material: mat, lightsNode: renderer.lighting.getNode(scene) })
  try {
    builder.build()
    assert.ok(cutoffChecks > 0)
    assert.ok(biasChecks > 0)
  } finally {
    mat.dispose()
    shading.dispose()
    base.dispose()
  }
})

test('only isolated shader errors are exempt from shared trace recovery', async () => {
  const { isIsolatedPassError } = await import('../src/creative-scene/render/trace/base.ts')
  for (const name of ['traced_shadow_mask', 'traced_final_gather', 'traced_final_gather_filter']) {
    assert.ok(isIsolatedPassError('fragment_' + name + ' invalid pipeline binding trace_original_nodes'))
    const label = '[RenderPipeline "renderPipeline_' + name + '_496"]'
    assert.ok(isIsolatedPassError(label + ' binding trace_original_nodes incompatible'))
    for (const shared of [
      'Destroyed [Buffer "trace_original_nodes"] used in a submit.',
      'Invalid [Texture "trace_maps_color"]',
      '[TextureView of Texture "trace_maps_orm"] is invalid',
      '[Buffer "trace_original_nodes"]\nis invalid',
      'writeTexture on trace_maps_normal',
    ]) {
      assert.equal(isIsolatedPassError(label + '\n' + shared), false, shared)
    }
    assert.equal(isIsolatedPassError(label + ' invalid shader binding trace_maps_color'), true)
    assert.equal(isIsolatedPassError(label + ' Buffer "trace_original_nodes" was destroyed'), false)
    assert.equal(isIsolatedPassError('fragment_' + name + '_unrelated binding trace_original_nodes'), false)
    for (const error of ['destroyed buffer', 'invalid buffer', 'Buffer "trace_original_nodes" was destroyed', 'writeBuffer out of bounds', 'copyBufferToBuffer failure', 'Out of memory']) {
      assert.equal(isIsolatedPassError(name + ' trace_original_nodes ' + error), false)
    }
  }
  assert.equal(isIsolatedPassError('trace_original_nodes invalid buffer'), false)
})
