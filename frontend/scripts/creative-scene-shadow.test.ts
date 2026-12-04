import test from 'node:test'
import assert from 'node:assert/strict'
import { BoxGeometry, DirectionalLight, Mesh, Object3D, PerspectiveCamera, PlaneGeometry, Scene, Vector2, Vector3 } from 'three'
import { fitCascades, type CascadeLight } from '../src/creative-scene/render/sunShadow.ts'

// The sun's shadow in cascades (fix/scene-sun-cascaded-shadows): each map covers what in its slice of the view can be shadowed.

function sunScene(at: [number, number, number] = [30, -20, 40]) {
  const scene = new Scene()
  const sun = new DirectionalLight()
  sun.position.set(...at)
  sun.castShadow = true
  sun.shadow.mapSize.set(2048, 2048)
  scene.add(sun)
  const camera = new PerspectiveCamera(45, 16 / 9, 0.05, 5000)
  camera.up.set(0, 0, 1)
  camera.position.set(0, -12, 4)
  camera.lookAt(0, 0, 0.5)
  const lights: CascadeLight[] = Array.from({ length: 4 }, () => Object.assign(new Object3D(), { target: new Object3D(), shadow: sun.shadow.clone() }))
  const ranges = lights.map(() => new Vector2())
  return { scene, sun, camera, lights, ranges }
}

function box(scene: Scene, size: [number, number, number], at: [number, number, number]) {
  const m = new Mesh(new BoxGeometry(...size))
  m.position.set(...at)
  m.castShadow = true
  scene.add(m)
  return m
}

function fit({ scene, sun, camera, lights, ranges }: ReturnType<typeof sunScene>) {
  scene.updateMatrixWorld()
  camera.updateMatrixWorld()
  fitCascades(camera, sun, lights, ranges)
  for (const l of lights) l.shadow!.updateMatrices(l as unknown as DirectionalLight)
}

/** The cascade the shader picks for a world point: by its view depth's share of near..far. */
function cascadeOf({ camera, ranges }: ReturnType<typeof sunScene>, p: Vector3) {
  const depth = -p.clone().applyMatrix4(camera.matrixWorldInverse).z
  const share = (depth - camera.near) / (camera.far - camera.near)
  return ranges.findIndex((r) => share >= r.x && share <= r.y)
}

function onMap(light: CascadeLight, p: Vector3) {
  const q = p.clone().applyMatrix4(light.shadow!.matrix)
  return [q.x, q.y, q.z].every((v) => v >= 0 && v <= 1)
}

function corners(m: Mesh) {
  const b = m.geometry.boundingBox ?? (m.geometry.computeBoundingBox(), m.geometry.boundingBox!)
  const out: Vector3[] = []
  for (const x of [b.min.x, b.max.x]) for (const y of [b.min.y, b.max.y]) for (const z of [b.min.z, b.max.z]) out.push(new Vector3(x, y, z).applyMatrix4(m.matrixWorld))
  return out
}

const texel = (l: CascadeLight) => (l.shadow!.camera.right - l.shadow!.camera.left) / l.shadow!.mapSize.x

test('the view is split from near to far, log from 0.5 m', () => {
  const s = sunScene()
  box(s.scene, [1, 1, 1], [0, 0, 0.5])
  fit(s)
  const { near, far } = s.camera
  const at = (share: number) => near + share * (far - near)
  assert.equal(s.ranges[0].x, 0)
  assert.equal(s.ranges[3].y, 1)
  for (let i = 1; i < 4; i++) assert.equal(s.ranges[i].x, s.ranges[i - 1].y)
  assert.deepEqual(
    s.ranges.slice(0, 3).map((r) => Math.round(at(r.y))),
    [5, 50, 500],
  )
})

test('a big box far off leaves the shadows by the camera fine and on their casters', () => {
  const s = sunScene()
  const cube = box(s.scene, [1, 1, 1], [0, 0, 0.5])
  const ground = new Mesh(new PlaneGeometry(2000, 2000))
  ground.receiveShadow = true
  s.scene.add(ground)
  const far = box(s.scene, [40, 40, 30], [0, 200, 15])
  fit(s)

  const i = cascadeOf(s, new Vector3(0, 0, 0.5))
  const near = s.lights[i]
  assert.ok(texel(near) < 0.01, `by the camera a texel is ${texel(near)} m`)
  assert.ok(near.shadow!.normalBias < 0.015, `normal bias ${near.shadow!.normalBias} m`)
  for (const p of corners(cube)) assert.ok(onMap(near, p), `the cube's corner ${p.toArray()} on cascade ${i}`)
  // The big box shadows what is around it in its own cascade.
  const j = cascadeOf(s, new Vector3(0, 200, 0))
  assert.ok(j > i)
  for (const p of corners(far).filter((p) => cascadeOf(s, p) === j)) assert.ok(onMap(s.lights[j], p), `the far box's corner ${p.toArray()} on cascade ${j}`)
})

test('the ground takes a caster’s shadow however far along the light it falls', () => {
  const s = sunScene([80, 0, 7]) // a low sun: a 2 m post throws 23 m
  box(s.scene, [0.5, 0.5, 2], [0, 0, 1])
  // Looking along the shadow.
  s.camera.position.set(8, -6, 3)
  s.camera.lookAt(-25, 0, 0)
  fit(s)
  const top = new Vector3(0, 0, 2)
  const toward = s.sun.position.clone().normalize().negate()
  const tip = top.clone().addScaledVector(toward, -top.z / toward.z)
  const i = cascadeOf(s, tip)
  assert.ok(i >= 0)
  assert.ok(onMap(s.lights[i], tip), `the shadow's tip ${tip.toArray()} on cascade ${i}`)
  assert.ok(onMap(s.lights[i], top), `the post's top on cascade ${i}`)
})

test('the camera moving a little moves no texel: the maps keep their size and snap to their texels', () => {
  const s = sunScene()
  box(s.scene, [1, 1, 1], [0, 0, 0.5])
  box(s.scene, [3, 3, 3], [4, 6, 1.5])
  fit(s)
  const before = s.lights.map((l) => ({ size: l.shadow!.camera.right, frame: l.shadow!.camera.matrixWorldInverse.clone() }))
  s.camera.position.x += 0.003
  fit(s)
  s.lights.forEach((l, i) => {
    assert.equal(l.shadow!.camera.right, before[i].size, `cascade ${i} keeps its size`)
    // Across the light, it moved by whole texels.
    const moved = l.position.clone().applyMatrix4(before[i].frame)
    for (const v of [moved.x / texel(l), moved.y / texel(l)]) assert.ok(Math.abs(v - Math.round(v)) < 1e-3, `cascade ${i} moved ${v} texels`)
  })
})

// scene-performance P1 (review B1): a model's parts of one slot are one
// merged geometry; the cascades still fit to each part's box, as before.

import { Group, MeshStandardMaterial } from 'three'
import { partsOf, type ModelMeshPart } from '../src/creative-scene/models/cache.ts'

/** An L of wall in one slot, and a post in it, turned: one box over the L would cover its open corner. */
function wall(): Group {
  const root = new Group()
  const stone = new MeshStandardMaterial({ name: 'slot:stone' })
  const add = (size: [number, number, number], at: [number, number, number]) => {
    const m = new Mesh(new BoxGeometry(...size), stone)
    m.position.set(...at)
    root.add(m)
  }
  add([6, 0.3, 2.5], [0, -3, 1.25])
  add([0.3, 6, 2.5], [3, 0, 1.25])
  add([0.2, 0.2, 4], [-2, 2, 2])
  return root
}

function placed(s: ReturnType<typeof sunScene>, parts: ModelMeshPart[]) {
  const group = new Group()
  group.rotation.z = 0.6
  group.position.set(1, 2, 0)
  for (const p of parts) {
    const m = new Mesh(p.geometry)
    m.castShadow = true
    group.add(m)
  }
  s.scene.add(group)
  return group
}

const cascades = (s: ReturnType<typeof sunScene>) =>
  s.lights.map((l) => {
    const c = l.shadow!.camera
    return [...l.position.toArray(), c.left, c.right, c.top, c.bottom, c.near, c.far, l.shadow!.normalBias]
  })

test("a merged model's cascades are fitted to its parts' boxes, value for value", () => {
  const g = globalThis as { __sceneNoMerge?: boolean }
  g.__sceneNoMerge = true
  const before = partsOf(wall()).meshes
  delete g.__sceneNoMerge
  const merged = partsOf(wall()).meshes
  assert.equal(merged.length, 1, 'one slot, one geometry')

  const fitted = (parts: ModelMeshPart[]) => {
    const s = sunScene([20, -30, 25])
    s.camera.position.set(4, -9, 3)
    s.camera.lookAt(1, 1, 1)
    placed(s, parts)
    fit(s)
    return cascades(s)
  }
  const expected = fitted(before)
  assert.deepEqual(fitted(merged), expected)
  // One box over the slot (the geometry without its pieces) fits otherwise.
  assert.notDeepEqual(fitted([{ ...merged[0], geometry: merged[0].geometry.clone() }]), expected)
})

// --- cubePCSS grazing-angle slope-scaled compare margin (Q1 Task 3.2) ------------

import { MeshStandardNodeMaterial, WebGPURenderer, type NodeMaterial } from 'three/webgpu'
import { SceneAreaLight, SceneSphereLight, SceneSpotLight, SceneSunLight, type SizedLight } from '../src/creative-scene/render/lightModel/lights.ts'
import { installLightModel } from '../src/creative-scene/render/lightModel/nodes.ts'
import { attachSoftShadow, CUBE_EPS_FLOOR, CUBE_EPS_TEXELS, CUBE_MAX_SLOPE, CUBE_SLOPE_WEIGHT, cubeCompareMargin } from '../src/creative-scene/render/lightModel/shadowFilter.ts'

function compileShadowFragment(light: SizedLight | SceneAreaLight, { forceWebGL = false, final = false } = {}): string {
  const renderer = new WebGPURenderer({ forceWebGL, canvas: { style: {} } as never })
  Object.assign(renderer, { hasFeature: () => false, hasCompatibility: () => false })
  renderer.shadowMap.enabled = true
  if (forceWebGL) {
    const backend = renderer.backend as unknown as {
      renderer: unknown
      parameters: { maxSamples: number }
      extensions: { has(name: string): boolean; get(name: string): unknown }
    }
    backend.renderer = renderer
    backend.parameters = { maxSamples: 0 }
    backend.extensions = { has: () => true, get: () => ({}) }
  }
  installLightModel(renderer)
  light.castShadow = true
  light.shadow.mapSize.set(1024, 1024)
  attachSoftShadow(light, final)
  const scene = new Scene()
  scene.add(light)
  if ('target' in light && light.target) scene.add(light.target)
  const mesh = new Mesh(new BoxGeometry(), new MeshStandardNodeMaterial({ color: 0xc4c6cc, roughness: 0.5 }))
  mesh.receiveShadow = true
  scene.add(mesh)
  scene.updateMatrixWorld(true)
  const camera = new PerspectiveCamera(45, 1.5, 0.1, 100)
  camera.position.set(0, 1, 3)
  camera.lookAt(0, 0, 0)
  camera.updateMatrixWorld(true)
  const lightsNode = renderer.lighting.getNode(scene)
  lightsNode.setLights([light])
  const builder = (
    renderer.backend as unknown as {
      createNodeBuilder(
        o: Mesh,
        r: WebGPURenderer,
      ): {
        scene: Scene
        camera: PerspectiveCamera
        material: NodeMaterial
        lightsNode: unknown
        build(): void
        fragmentShader: string
      }
    }
  ).createNodeBuilder(mesh, renderer)
  builder.scene = scene
  builder.camera = camera
  builder.material = mesh.material as NodeMaterial
  builder.lightsNode = lightsNode
  builder.build()
  return builder.fragmentShader
}

test('cubeCompareMargin matches prior fixed margin at normal incidence, grows monotonically at grazing angles, and stays finite and bounded', () => {
  const mapSize = 1024
  const texel = 2 / mapSize
  // Normal incidence (cosTheta = ±1 -> tanTheta = 0) is bit-for-bit identical to pre-Q1 fixed eps.
  for (const dR of [0.5, 2.4, 10]) {
    const prior = dR * texel * CUBE_EPS_TEXELS + CUBE_EPS_FLOOR
    assert.equal(cubeCompareMargin(dR, mapSize, 1), prior, `dR=${dR} cos=+1`)
    assert.equal(cubeCompareMargin(dR, mapSize, -1), prior, `dR=${dR} cos=-1`)
  }
  // Strictly monotonic with incidence angle up to CUBE_MAX_SLOPE, finite even at exact 90° or >1 rounding.
  const anglesDeg = [0, 30, 60, 75, 80, 83.5]
  const margins = anglesDeg.map((deg) => cubeCompareMargin(2.4, mapSize, Math.cos((deg * Math.PI) / 180)))
  for (let i = 1; i < margins.length; i++) assert.ok(margins[i] > margins[i - 1], `angle ${anglesDeg[i]}° > ${anglesDeg[i - 1]}°`)
  for (const edgeCos of [0, 1e-9, -1e-9, 1 + 1e-6, -1 - 1e-6]) {
    const m = cubeCompareMargin(2.4, mapSize, edgeCos)
    assert.ok(Number.isFinite(m) && m > 0, `finite margin at cos=${edgeCos}: ${m}`)
  }
  // Capped at CUBE_MAX_SLOPE: at dR = 10 m, never inflates toward mapPCSS's MAX_SLOPE = 20 (~0.62 m).
  const capAt10m = cubeCompareMargin(10, mapSize, 0)
  const expectedCap10m = 10 * texel * CUBE_EPS_TEXELS * (1 + CUBE_MAX_SLOPE * CUBE_SLOPE_WEIGHT) + CUBE_EPS_FLOOR
  assert.ok(Math.abs(capAt10m - expectedCap10m) < 1e-12)
  assert.ok(capAt10m < 0.25, `10 m grazing cap stays far below mapPCSS 0.62 m bloat: ${capAt10m}`)

  // Dual-ROI physical sanity bounds matching hard-surface-closeup & area-studio geometry:
  // 1) Grazing 83.5° at dR=2.4m covers worst-case nearest-texel radial quantization shift (√2/2 * dR * texel * tan θ).
  const theta835 = (83.5 * Math.PI) / 180
  const quantErr835 = Math.SQRT1_2 * 2.4 * texel * Math.tan(theta835)
  assert.ok(cubeCompareMargin(2.4, mapSize, Math.cos(theta835)) > quantErr835, 'clears 83.5° nearest-texel quantization')
  // 2) Small-gap 2.4 cm contact at dR=2.51m, θ=75.7° stays well below the 0.024 / cos(75.7°) ≈ 0.097 m radial blocker separation.
  const cos757 = Math.cos((75.7 * Math.PI) / 180)
  const gapRadialSep = 0.024 / cos757
  assert.ok(cubeCompareMargin(2.51, mapSize, cos757) < gapRadialSep * 0.5, 'preserves 2.4 cm grazing contact shadow')
  // 3) area-studio board_005_contact (5 cm gap, dR=5.55m, θ=10.9°) stays well below 5 cm.
  assert.ok(cubeCompareMargin(5.55, mapSize, Math.cos((10.9 * Math.PI) / 180)) < 0.035, 'preserves 5 cm wall contact shadow')
})

test('cubePCSS compiles cleanly in both WGSL and GLSL ES 3.00 for rect area, ellipse area, and sized sphere lights', () => {
  const makeLights = (): Array<[string, () => SizedLight | SceneAreaLight, boolean]> => [
    ['rect area (viewport)', () => Object.assign(new SceneAreaLight(0xffffff, 20, 1.15, 0.8), { shape: 'rectangle' as const }), false],
    ['rect area (final)', () => Object.assign(new SceneAreaLight(0xffffff, 20, 1.15, 0.8), { shape: 'rectangle' as const }), true],
    ['ellipse area (viewport)', () => Object.assign(new SceneAreaLight(0xffffff, 15, 0.85, 0.5), { shape: 'ellipse' as const }), false],
    ['sphere light (r=0.18)', () => Object.assign(new SceneSphereLight(0xffffff, 10), { size: 0.18 }), false],
  ]
  const capPattern = new RegExp(`\\b${CUBE_MAX_SLOPE}\\.0\\b`)
  const weightPattern = new RegExp(`\\b${CUBE_SLOPE_WEIGHT}\\b`)

  for (const [label, make, final] of makeLights()) {
    const wgsl = compileShadowFragment(make(), { forceWebGL: false, final })
    assert.match(wgsl, /sqrt\(\s*max\(/, `${label} WGSL: non-negative sqrt guard for sin(theta)`)
    assert.match(wgsl, /max\([^;\n]*0\.0001|max\([^;\n]*1e-4/, `${label} WGSL: div-by-zero guard on cos(theta)`)
    assert.match(wgsl, capPattern, `${label} WGSL: CUBE_MAX_SLOPE cap present`)
    assert.match(wgsl, weightPattern, `${label} WGSL: CUBE_SLOPE_WEIGHT present`)
    assert.match(wgsl, /textureSampleLevel\([^;\n]*0u\s*\)/, `${label} WGSL: explicit integer 0u cube depth read`)

    const glsl = compileShadowFragment(make(), { forceWebGL: true, final })
    assert.match(glsl, /sqrt\(\s*max\(/, `${label} GLSL: non-negative sqrt guard for sin(theta)`)
    assert.match(glsl, /max\([^;\n]*0\.0001|max\([^;\n]*1e-4/, `${label} GLSL: div-by-zero guard on cos(theta)`)
    assert.match(glsl, capPattern, `${label} GLSL: CUBE_MAX_SLOPE cap present`)
    assert.match(glsl, weightPattern, `${label} GLSL: CUBE_SLOPE_WEIGHT present`)
    assert.doesNotMatch(glsl, /\b0u\b/, `${label} GLSL: no WGSL 0u literal in GLSL cube read`)
  }
})

test('size=0 point lights skip attachSoftShadow and mapPCSS (spot/sun) keeps its receiverPlane slope filter untouched', () => {
  const pointZero = new SceneSphereLight(0xffffff, 10)
  pointZero.size = 0
  pointZero.castShadow = true
  attachSoftShadow(pointZero)
  assert.equal(pointZero.shadow.filterNode, undefined, 'size=0 point light keeps three default shadow filter')

  for (const [label, make] of [
    ['spot (r=0.1)', () => Object.assign(new SceneSpotLight(0xffffff, 10), { size: 0.1 })],
    ['sun (0.5 deg)', () => Object.assign(new SceneSunLight(0xffffff, 3), { size: 0.5 })],
  ] as const) {
    const wgsl = compileShadowFragment(make(), { forceWebGL: false })
    const glsl = compileShadowFragment(make(), { forceWebGL: true })
    assert.ok(wgsl.includes('20.0') && glsl.includes('20.0'), `${label}: mapPCSS keeps MAX_SLOPE=20`)
    assert.doesNotMatch(wgsl, /sqrt\(\s*max\(/, `${label} WGSL: mapPCSS does not use cubePCSS tan(theta)`)
    assert.doesNotMatch(glsl, /sqrt\(\s*max\(/, `${label} GLSL: mapPCSS does not use cubePCSS tan(theta)`)
  }
})
