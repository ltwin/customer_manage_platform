import test from 'node:test'
import assert from 'node:assert/strict'
import {
  AmbientLight,
  BoxGeometry,
  DataTexture,
  DepthTexture,
  DirectionalLight,
  Layers,
  Mesh,
  PerspectiveCamera,
  PointLight,
  RenderTarget,
  RGBAFormat,
  Scene,
  SpotLight,
  UnsignedByteType,
  Vector2,
  type Light,
} from 'three'
import { mrt, output, texture } from 'three/tsl'
import { MeshPhysicalNodeMaterial, MeshStandardNodeMaterial, NodeMaterial, PassNode, WebGPURenderer } from 'three/webgpu'
import type { TSLNode } from '../src/creative-scene/materials/patterns.ts'
import { giAmbient, giBase, giEnvSpec, GILightingPass, installGISplit, splitContext, tracedShadowBindingFor, tracedShadowContext, TracedShadowLightingPass, volumeLightUniformFor } from '../src/creative-scene/render/giSplit.ts'
import { cascadeSunShadow } from '../src/creative-scene/render/sunShadow.ts'
import type { PassContext } from '../src/creative-scene/render/passContext.ts'
import { realtimeGI } from '../src/creative-scene/render/realtimeGI.ts'
import { SceneAreaLight, SceneSphereLight, SceneSunLight } from '../src/creative-scene/render/lightModel/lights.ts'
import { TraceLayer } from '../src/creative-scene/render/trace/layer.ts'
import { TraceMaps } from '../src/creative-scene/render/trace/maps.ts'
import { TraceTables } from '../src/creative-scene/render/trace/tables.ts'
import { LIFT_FLOOR_FULL, LIFT_FLOOR_PROXY, liftFloorFor } from '../src/creative-scene/render/traced/origin.ts'
import { clampSampleIndex, r2PairCPU, R2_ALPHA_1, R2_ALPHA_2 } from '../src/creative-scene/render/traced/sampling.ts'
import {
  buildSlotTableValues,
  collectShadowCasters,
  maskCountForCasters,
  MAX_TRACED_SHADOW_SLOTS,
  ShadowMaskNode,
  shadowSlotIndex,
  TRACED_SHADOW_MASK_MATERIAL_NAME,
} from '../src/creative-scene/render/traced/shadowMask.ts'
import { nextShadowFallbackNote, SHADOW_FALLBACK_NOTICE } from '../src/creative-scene/state/sceneStore.ts'

// Q4 scene-traced-shadows (AC-Q4-1): unit & WGSL codegen verification for
// visibility ops, origin lift, deterministic R2 sampling, traversal-order slot mapping,
// dual-placeholder anti-aliasing, and ShadowMaskNode compilation.

function compileWGSL(material: NodeMaterial, scene = new Scene(), camera = new PerspectiveCamera()): string {
  const renderer = new WebGPURenderer({ canvas: { style: {} } as never })
  renderer.shadowMap.enabled = true
  Object.assign(renderer, { hasFeature: () => false, hasCompatibility: () => false })
  ;(renderer.backend as unknown as { renderer: unknown }).renderer = renderer
  const mesh = new Mesh(new BoxGeometry(), material)
  const builder = (
    renderer.backend as unknown as {
      createNodeBuilder(
        o: Mesh,
        r: WebGPURenderer,
      ): { scene: Scene; camera: PerspectiveCamera; material: NodeMaterial; lightsNode: unknown; build(): void; fragmentShader: string }
    }
  ).createNodeBuilder(mesh, renderer)
  builder.scene = scene
  builder.camera = camera
  builder.material = material
  builder.lightsNode = renderer.lighting.getNode(scene)
  builder.build()
  return builder.fragmentShader
}

function countSampledTextures(wgsl: string): number {
  return (wgsl.match(/\btexture_(?:2d|2d_array|cube|3d|depth_2d|depth_cube|depth_2d_array)\b/g) ?? []).length
}

test('origin lift floors lock Tier-1 (1 mm) and Tier-2 proxy (3 mm, Q3 U7)', () => {
  assert.equal(LIFT_FLOOR_FULL, 1e-3)
  assert.equal(LIFT_FLOOR_PROXY, 3e-3)
  assert.equal(liftFloorFor('full'), 1e-3)
  assert.equal(liftFloorFor('proxy'), 3e-3)
})

test('sampling: negative warmup frames clamp to 0 and R2 sequence is deterministic, uniform, and stateless across restarts', () => {
  assert.equal(clampSampleIndex(-2), 0)
  assert.equal(clampSampleIndex(-1), 0)
  assert.equal(clampSampleIndex(0), 0)
  assert.equal(clampSampleIndex(63), 63)
  assert.deepEqual(r2PairCPU(12, 34, 2, -2), r2PairCPU(12, 34, 2, 0))
  assert.deepEqual(r2PairCPU(12, 34, 2, -1), r2PairCPU(12, 34, 2, 0))

  // Two independent runs for k = 0..63 produce bit-identical results and stay in [0, 1).
  const runA = Array.from({ length: 64 }, (_, k) => r2PairCPU(120, 455, 3, k))
  const runB = Array.from({ length: 64 }, (_, k) => r2PairCPU(120, 455, 3, k))
  assert.deepEqual(runA, runB)
  for (const [u1, u2] of runA) {
    assert.ok(u1 >= 0 && u1 < 1, `u1 in [0, 1): ${u1}`)
    assert.ok(u2 >= 0 && u2 < 1, `u2 in [0, 1): ${u2}`)
  }

  // Different slots at the same pixel decorrelate via distinct Cranley-Patterson shifts.
  const s0 = r2PairCPU(100, 200, 0, 5)
  const s1 = r2PairCPU(100, 200, 1, 5)
  assert.notDeepEqual(s0, s1)

  // Step delta between consecutive k matches R2 alpha constants mod 1.
  const k0 = r2PairCPU(7, 9, 1, 0)
  const k1 = r2PairCPU(7, 9, 1, 1)
  const dx = (k1[0] - k0[0] + 1) % 1
  const dy = (k1[1] - k0[1] + 1) % 1
  assert.ok(Math.abs(dx - R2_ALPHA_1) < 1e-5, `dx=${dx}`)
  assert.ok(Math.abs(dy - R2_ALPHA_2) < 1e-5, `dy=${dy}`)
})

test('slot mapping follows scene traversal order (independent of light creation order), includes intensity===0 casters & standIn clones, and respects pictureLayers', () => {
  // Create lights in reverse order so light.id order opposes scene traversal order.
  const createdFirst = Object.assign(new PointLight(0xffffff, 2), { castShadow: true })
  const createdSecond = Object.assign(new SpotLight(0xffffff, 3), { castShadow: true })
  const createdThird = Object.assign(new SceneSunLight(), { castShadow: true, intensity: 0 }) // e.g. night sun
  const area = Object.assign(new SceneAreaLight(), { castShadow: true, intensity: 10 })
  const nonCaster = Object.assign(new PointLight(0xffffff, 5), { castShadow: false })
  const ambient = new AmbientLight(0xffffff, 0.5)
  const volStandIn = new AmbientLight(0xffffff, 0)
  volStandIn.userData.volumesCast = true
  const otherLayer = Object.assign(new PointLight(0xffffff, 4), { castShadow: true })
  otherLayer.layers.set(30) // aside layer, not in pictureLayers (0, 29)
  const hidden = Object.assign(new PointLight(0xffffff, 4), { castShadow: true, visible: false })

  const scene = new Scene()
  // Add in reverse creation order: createdThird (intensity 0) -> area -> createdSecond -> createdFirst
  scene.add(ambient, volStandIn, nonCaster, hidden, otherLayer, createdThird, area, createdSecond, createdFirst)

  const pictureLayers = new Layers()
  pictureLayers.disableAll()
  pictureLayers.enable(0)
  pictureLayers.enable(29)

  const casters = collectShadowCasters(scene, pictureLayers)
  assert.deepEqual(casters, [createdThird, area, createdSecond, createdFirst], 'exact scene traversal order, including intensity===0 caster')
  assert.equal(maskCountForCasters(casters.length), 1)

  // LightsNode.getLights() matches the same traversal order and slot index.
  const lightsList = [ambient, volStandIn, nonCaster, createdThird, area, createdSecond, createdFirst]
  assert.equal(shadowSlotIndex(lightsList, createdThird), 0)
  assert.equal(shadowSlotIndex(lightsList, area), 1)
  assert.equal(shadowSlotIndex(lightsList, createdSecond), 2)
  assert.equal(shadowSlotIndex(lightsList, createdFirst), 3)
  assert.equal(shadowSlotIndex(lightsList, nonCaster), -1)

  // standIn clone preserves traversal order and caster eligibility.
  const cloned = casters.map((l) => l.clone(false))
  const standInScene = new Scene()
  standInScene.add(...cloned)
  assert.equal(collectShadowCasters(standInScene, pictureLayers).length, 4)

  // Dynamic TraceTables lookup maps intensity===0 sun to -1 without shifting other slots.
  const tables = new TraceTables()
  scene.updateMatrixWorld()
  tables.setLights({ lights: [area, createdSecond, createdFirst], ambient: ambient.color }, scene)
  const [t0, t1] = buildSlotTableValues(casters, (l) => tables.lightIndexOf(l))
  assert.deepEqual(t0, [-1, 0, 1, 2], 'intensity===0 sun maps to -1; active lights map to their dynamic table rows')
  assert.deepEqual(t1, [-1, -1, -1, -1])

  // Toggling sun intensity > 0 updates slot 0 dynamically without changing slot assignments or maskCount.
  createdThird.intensity = 2
  tables.setLights({ lights: [createdThird, area, createdSecond, createdFirst], ambient: ambient.color }, scene)
  const [t0Day] = buildSlotTableValues(casters, (l) => tables.lightIndexOf(l))
  assert.deepEqual(t0Day, [0, 1, 2, 3])
  assert.equal(maskCountForCasters(casters.length), 1)

  // Crossing 4 -> 5..8 -> 9 casters: 5..8 uses 2 masks; 9th caster returns -1 (falls back to shadowColorNode).
  const extra = Array.from({ length: 6 }, () => Object.assign(new SceneSphereLight(), { castShadow: true, intensity: 1 }))
  scene.add(...extra)
  const capped = collectShadowCasters(scene, pictureLayers)
  assert.equal(capped.length, MAX_TRACED_SHADOW_SLOTS)
  assert.equal(maskCountForCasters(5), 2)
  assert.equal(maskCountForCasters(8), 2)
  assert.equal(shadowSlotIndex([...lightsList, ...extra], extra[0]), 4)
  assert.equal(shadowSlotIndex([...lightsList, ...extra], extra[3]), 7)
  assert.equal(shadowSlotIndex([...lightsList, ...extra], extra[4]), -1, '9th caster falls back cleanly')
})

test('ShadowMaskNode compiles lean WGSL for 1-mask and 2-mask modes (<= 4 sampled textures, no LTC/DFG/PMREM/presets, signed guard, castShadow check)', () => {
  const layer = new TraceLayer(2 ** 31, 'trace_original')
  const tables = new TraceTables()
  const maps = new TraceMaps(() => ({}) as never, 64, 4)
  tables.maps = maps
  const scene = new Scene()
  const camera = new PerspectiveCamera(50, 1, 0.1, 100)
  const layers = new Layers()
  layers.enable(0)

  const depthTex = texture(new DepthTexture(4, 4) as unknown as TSLNode)
  const mkTex = () => new DataTexture(new Uint8Array(4 * 4 * 4), 4, 4, RGBAFormat, UnsignedByteType)
  const normalPackedTex = texture(mkTex() as unknown as TSLNode)
  const geomNormalPackedTex = texture(mkTex() as unknown as TSLNode)

  for (const maskCount of [1, 2] as const) {
    const node = new ShadowMaskNode({
      scene,
      camera,
      pictureLayers: layers,
      layer,
      tables,
      tier: maskCount === 1 ? 'full' : 'proxy',
      depthTex,
      normalPackedTex,
      geomNormalPackedTex,
      maskCount,
    })
    try {
      assert.equal(node.material.name, TRACED_SHADOW_MASK_MATERIAL_NAME)
      assert.equal(node.material.userData.watchPipeline, true)
      assert.equal(node.renderTarget.textures.length, maskCount)
      assert.equal(node.renderTarget.textures[0].type, UnsignedByteType)
      assert.equal(node.renderTarget.textures[0].format, RGBAFormat)

      const wgsl = compileWGSL(node.material, scene, camera)
      const texCount = countSampledTextures(wgsl)
      assert.ok(texCount <= 4, `maskCount=${maskCount} sampled textures (${texCount}) must stay <= 4 on Metal`)
      assert.ok(!wgsl.includes('DFG_LUT') && !wgsl.includes('LTC_HALF'), 'must not bind DFG LUT or LTC tables')
      assert.ok(!wgsl.includes('pmremTexture') && !wgsl.includes('texture_cube'), 'must not bind PMREM')
      assert.ok(wgsl.includes('bvh_RaycastFirstHit'), 'must invoke BVH traversal')
      assert.ok(wgsl.includes('vec4<i32>'), 'slot tables must compile as signed ivec4')
      // Guard: no implicit textureSample inside branches (only textureLoad / textureSampleGrad).
      assert.equal(wgsl.includes('textureSample('), false, 'ShadowMaskNode must never emit implicit-derivative textureSample(')
      if (maskCount === 2) {
        assert.ok(wgsl.includes('@location( 0 )') || wgsl.includes('@location(0)'), '2-mask MRT must emit location 0')
        assert.ok(wgsl.includes('@location( 1 )') || wgsl.includes('@location(1)'), '2-mask MRT must emit location 1')
      }
      // Finite empty-segment guard: reach > 1e-4 & length(dir) > 1e-6 appear in WGSL.
      assert.ok(wgsl.includes('0.0001') && wgsl.includes('0.000001'), 'finite empty-segment and zero-vector guards emitted in WGSL')
    } finally {
      node.dispose()
    }
  }
  maps.dispose()
  tables.dispose()
  layer.dispose()
})

test('TracedShadowBinding prevents TextureNode.getUniformHash aliasing on 5+ lights, lazy-binds mask1, keeps glass shadow maps, and preserves W5 volume transmittance with 0 extra textures', () => {
  installGISplit()
  const renderer = new WebGPURenderer({ canvas: { style: {} } as never })
  renderer.shadowMap.enabled = true
  Object.assign(renderer, { hasFeature: () => false, hasCompatibility: () => false })
  ;(renderer.backend as unknown as { renderer: unknown }).renderer = renderer
  const binding = tracedShadowBindingFor(renderer)
  assert.equal(tracedShadowBindingFor(renderer), binding, 'renderer-scoped stable binding reused')
  assert.notEqual(binding.placeholder0.uuid, binding.placeholder1.uuid, 'two placeholders must have distinct UUIDs')
  assert.notEqual(
    (binding.mask0 as unknown as { getUniformHash(): string }).getUniformHash(),
    (binding.mask1 as unknown as { getUniformHash(): string }).getUniformHash(),
    'TextureNode.getUniformHash must never alias mask0 and mask1',
  )

  const buildMaterial = (material: NodeMaterial, lights: Light[]) => {
    const s = new Scene()
    s.add(...lights)
    const cam = new PerspectiveCamera()
    const ln = renderer.lighting.getNode(s)
    ln.setLights(lights)
    const target = new RenderTarget(1, 1, { count: 4 })
    for (const [i, name] of ['output', 'base', 'ambient', 'envSpec'].entries()) target.textures[i].name = name
    const split = mrt({ output, base: giBase, ambient: giAmbient, envSpec: giEnvSpec })
    const r = renderer as unknown as { getRenderTarget(): unknown; getMRT(): unknown }
    const { getRenderTarget, getMRT } = r
    const prevCtx = renderer.contextNode
    r.getRenderTarget = () => target
    r.getMRT = () => split
    renderer.contextNode = tracedShadowContext(splitContext(prevCtx as PassContext), binding)
    try {
      const mesh = new Mesh(new BoxGeometry(), material)
      mesh.receiveShadow = true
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
            updateBeforeNodes: { constructor: { name: string } }[]
            build(): void
            fragmentShader: string
          }
        }
      ).createNodeBuilder(mesh, renderer)
      builder.scene = s
      builder.camera = cam
      builder.material = material
      builder.lightsNode = ln
      builder.build()
      return {
        wgsl: builder.fragmentShader,
        updateBefore: builder.updateBeforeNodes.map((n) => n.constructor.name),
      }
    } finally {
      r.getRenderTarget = getRenderTarget
      r.getMRT = getMRT
      renderer.contextNode = prevCtx
      target.dispose()
    }
  }

  const makeLights = (n: number) =>
    Array.from({ length: n }, () => {
      const l = new PointLight(0xffffff, 2)
      l.castShadow = true
      return l
    })
  const count2D = (wgsl: string) => (wgsl.match(/var\s+\w+\s*:\s*texture_2d<f32>/g) ?? []).length
  const countLoadedMasks = (wgsl: string) => new Set([...wgsl.matchAll(/textureLoad\(\s*(\w+)\s*,/g)].map((m) => m[1])).size
  const countDepth = (wgsl: string) => (wgsl.match(/\btexture_depth_(?:2d|cube|2d_array)\b/g) ?? []).length
  const countShadowUpdates = (names: string[]) => names.filter((n) => n.includes('ShadowNode')).length

  // 4 lights: opaque binds ONLY mask0 (1 loaded mask texture, 0 shadow depth maps, 0 redundant ShadowNode updates).
  const res4 = buildMaterial(new MeshStandardNodeMaterial({ color: 0xcccccc, roughness: 0.5 }), makeLights(4))
  assert.equal(countDepth(res4.wgsl), 0, '4-light opaque GI material binds 0 shadow depth textures')
  assert.equal(countLoadedMasks(res4.wgsl), 1, '4-light opaque GI material lazy-binds only mask0 (skips mask1)')
  assert.equal(countShadowUpdates(res4.updateBefore), 0, '4-light opaque GI material prunes unused ShadowNode updateBefore')

  // 5 lights: opaque binds TWO DISTINCT texture_2d<f32> (mask0 + mask1, zero aliasing) and 0 shadow depth maps.
  const res5 = buildMaterial(new MeshStandardNodeMaterial({ color: 0xcccccc, roughness: 0.5 }), makeLights(5))
  assert.equal(countDepth(res5.wgsl), 0, '5-light opaque GI material binds 0 shadow depth textures')
  assert.equal(countLoadedMasks(res5.wgsl), 2, '5-light opaque GI material binds BOTH mask0 and mask1 without uniform-hash aliasing')
  assert.equal(res5.wgsl.match(/\bround\(\s*\w+\.[xyzw]\s*\)/g)?.length, 5, 'each slot decodes a single visibility bit before volume transmittance')
  assert.equal(count2D(res5.wgsl), count2D(res4.wgsl) + 1, '5th light adds exactly 1 extra texture_2d<f32> (mask1)')
  assert.equal(countShadowUpdates(res5.updateBefore), 0, '5-light opaque GI material prunes unused ShadowNode updateBefore')

  // 9 lights: 9th light falls back to shadowColorNode (binds shadow depth map + keeps ShadowNode updateBefore).
  const res9 = buildMaterial(new MeshStandardNodeMaterial({ color: 0xcccccc, roughness: 0.5 }), makeLights(9))
  assert.ok(countDepth(res9.wgsl) >= 1, '9th casting light beyond 8-slot cap falls back to shadowColorNode')
  assert.equal(countLoadedMasks(res9.wgsl), 2, 'first 8 lights still use mask0 + mask1')
  assert.equal(countShadowUpdates(res9.updateBefore), 1, 'only the 9th overflow light registers a ShadowNode updateBefore')

  // Glass / transmissive material keeps regular shadow depth maps and does NOT load mask0/mask1.
  const resGlass = buildMaterial(new MeshPhysicalNodeMaterial({ color: 0xffffff, roughness: 0.05, transmission: 0.92 }), makeLights(2))
  assert.ok(countDepth(resGlass.wgsl) >= 1, 'glass material retains shadow depth map bindings')
  assert.equal(countLoadedMasks(resGlass.wgsl), 0, 'glass material does not load traced shadow masks')
  assert.equal(countShadowUpdates(resGlass.updateBefore), 2, 'glass material retains ShadowNode updateBefore for its lights')

  // W5 volume casting: adds volume transmittance math (exp) with 0 extra sampled textures!
  const sun = Object.assign(new DirectionalLight(0xffffff, 2), { castShadow: true })
  const pt = Object.assign(new PointLight(0xffffff, 2), { castShadow: true })
  const volStandIn = new AmbientLight(0xffffff, 0)
  volStandIn.userData.volumesCast = true
  const resVol = buildMaterial(new MeshStandardNodeMaterial({ color: 0xcccccc, roughness: 0.5 }), [sun, pt, volStandIn])
  assert.equal(countDepth(resVol.wgsl), 0, 'opaque material with casting volumes still binds 0 shadow depth maps')
  assert.equal(countLoadedMasks(resVol.wgsl), 1, 'W5 volume transmittance keeps only mask0')
  assert.equal(count2D(resVol.wgsl), count2D(res4.wgsl), 'W5 volume transmittance adds 0 extra texture_2d<f32> bindings')
  assert.ok(resVol.wgsl.includes('exp('), 'W5 volume optical-depth transmittance exp(-tau) emitted into traced shadow factor')

  // Multi-shot contextFor identity reuse, transparentBackground preservation, and dispose reset.
  const layer = new TraceLayer(2 ** 31, 'trace_original')
  const tables = new TraceTables()
  const s = new Scene()
  const cam = new PerspectiveCamera()
  const ls = new Layers()
  ls.enable(0)
  const depthTex = texture(new DepthTexture(4, 4) as unknown as TSLNode)
  const mkTex = () => new DataTexture(new Uint8Array(64), 4, 4, RGBAFormat, UnsignedByteType)
  const maskNode = new ShadowMaskNode({
    scene: s,
    camera: cam,
    pictureLayers: ls,
    layer,
    tables,
    tier: 'full',
    depthTex,
    normalPackedTex: texture(mkTex() as unknown as TSLNode),
    geomNormalPackedTex: texture(mkTex() as unknown as TSLNode),
    maskCount: 2,
  })
  const pass1 = new TracedShadowLightingPass(PassNode.COLOR, s, cam, { samples: 0 }, false, maskNode, binding)
  const pass2 = new TracedShadowLightingPass(PassNode.COLOR, s, cam, { samples: 0 }, false, maskNode, binding)
  const passT = new TracedShadowLightingPass(PassNode.COLOR, s, cam, { samples: 0 }, true, maskNode, binding)
  assert.ok(pass1 instanceof GILightingPass, 'TracedShadowLightingPass inherits GILightingPass (asItsPass compatible)')
  const baseCtx = renderer.contextNode as PassContext
  assert.equal(pass1.contextFor(baseCtx), pass2.contextFor(baseCtx), 'multi-shot passes reuse identical PassContext (zero recompile/leak)')
  assert.notEqual(pass1.contextFor(baseCtx), passT.contextFor(baseCtx), 'transparentBackground derives distinct cached context')
  assert.equal(passT.contextFor(baseCtx).getFlowContextData().transparentBackground, true, 'transparentBackground flag preserved')
  assert.equal(passT.contextFor(baseCtx).getFlowContextData().giSplit, true, 'giSplit flag preserved')

  binding.bind(maskNode.textures)
  assert.equal(binding.mask0.value, maskNode.textures[0])
  assert.equal(binding.mask1.value, maskNode.textures[1])
  pass1.dispose()
  assert.equal(binding.mask0.value, binding.placeholder0, 'dispose resets mask0 back to placeholder0')
  assert.equal(binding.mask1.value, binding.placeholder1, 'dispose resets mask1 back to placeholder1')

  pass2.dispose()
  passT.dispose()
  maskNode.dispose()
  binding.dispose()
  tables.dispose()
  layer.dispose()
})

test('realtimeGI builds prepass -> shadowMask -> lit sequential order, enables geomNormal with world===null, suppresses SSS on active mainLight, and RenderPanel notice is non-technical', () => {
  const renderer = new WebGPURenderer({ canvas: { style: {} } as never })
  renderer.shadowMap.enabled = true
  Object.assign(renderer, { hasFeature: () => false, hasCompatibility: () => false })
  ;(renderer.backend as unknown as { renderer: unknown }).renderer = renderer
  const binding = tracedShadowBindingFor(renderer)
  const layer = new TraceLayer(2 ** 31, 'trace_original')
  const tables = new TraceTables()
  const s = new Scene()
  const sun = Object.assign(new DirectionalLight(0xffffff, 3), { castShadow: true })
  s.add(sun)
  s.updateMatrixWorld()
  tables.setLights({ lights: [sun], ambient: new AmbientLight(0xffffff, 0).color }, s)
  const cam = new PerspectiveCamera(50, 1, 0.1, 100)
  const l0 = new Layers()
  l0.disableAll()
  l0.enable(0)
  const noise = () => new DataTexture(new Uint8Array(64 * 64 * 4), 64, 64)

  const gi = realtimeGI(s, cam, {
    quality: 'final',
    accumulate: true,
    layers: l0,
    pictureLayers: l0,
    aside: null,
    noise,
    mainLight: () => sun,
    redraw: null,
    trace: null,
    world: null, // probes OFF — needsGeomNormal must still be true for tracedShadows!
    tracedShadows: { layer, tables, tier: 'full', binding, maskCount: 1 },
  })
  try {
    assert.ok(gi.prepass.getTexture('geomNormal'), 'prepass creates geomNormal attachment even when world===null')
    assert.equal(gi.prepass.getTexture('geomNormal').type, UnsignedByteType)
    assert.ok(gi.shadowMask, 'shadowMask created')
    assert.equal(gi.tracedShadow, gi.shadowMask!.material)
    assert.ok(gi.passes[0].node instanceof TracedShadowLightingPass)
    assert.equal(gi.shadowMask!.hasLight(sun), true, 'active mainLight covered by shadowMask suppresses SSSNode')

    // Turn sun intensity to 0 (absent from TraceTables): hasLight becomes false.
    tables.setLights({ lights: [], ambient: new AmbientLight(0xffffff, 0).color }, s)
    assert.equal(gi.shadowMask!.hasLight(sun), false, 'inactive light is not treated as covered by shadowMask')

    // Verify outer NodeBuilder sequentialNodes order: prepass before shadowMask before lit!
    const litPass = gi.passes[0].node
    const mesh = new Mesh(new BoxGeometry(), new NodeMaterial())
    const builder = (
      renderer.backend as unknown as {
        createNodeBuilder(o: Mesh, r: WebGPURenderer): { scene: Scene; camera: PerspectiveCamera; sequentialNodes: Set<unknown>; buildStage: string }
      }
    ).createNodeBuilder(mesh, renderer)
    builder.scene = s
    builder.camera = cam
    builder.buildStage = 'setup'
    ;(litPass as unknown as { build(b: unknown): unknown }).build(builder)
    const seq = [...builder.sequentialNodes]
    const iPre = seq.indexOf(gi.prepass)
    const iMask = seq.indexOf(gi.shadowMask)
    const iLit = seq.indexOf(litPass)
    assert.ok(iPre >= 0 && iMask >= 0 && iLit >= 0, `all 3 passes registered in sequentialNodes: [${iPre}, ${iMask}, ${iLit}]`)
    assert.ok(iPre < iMask && iMask < iLit, `strict order prepass(${iPre}) < shadowMask(${iMask}) < lit(${iLit})`)
  } finally {
    gi.dispose()
    binding.dispose()
    tables.dispose()
    layer.dispose()
  }

  // RenderPanel fallback notice is plain non-technical Chinese.
  assert.equal(SHADOW_FALLBACK_NOTICE, '本次出图已改用常规阴影，屏幕外反射与间接光照仍可用')
  assert.doesNotMatch(SHADOW_FALLBACK_NOTICE, /WGSL|WebGPU|pipeline|shader|error|exception/i)
})

test('Q4 review fixes: SunCascades honors frozen cascade shadows, volume transmittance shares renderGroup uniforms, and shadowFallbackNote transitions cleanly', () => {
  // 1. P1: SunCascades.updateBefore skips fitCascades when all cascade shadows are frozen
  //    (autoUpdate=false && needsUpdate=false), keeping camera/capTexel aligned with frozen shadow matrices.
  const scene = new Scene()
  const box = new Mesh(new BoxGeometry(2, 2, 2))
  box.castShadow = true
  scene.add(box)
  const sun = new DirectionalLight(0xffffff, 3)
  sun.position.set(6, 10, 4)
  sun.castShadow = true
  scene.add(sun)
  scene.add(sun.target)
  scene.updateMatrixWorld(true)

  const undo = cascadeSunShadow(sun)
  try {
    const csm = (sun.shadow as unknown as { shadowNode: { lights: DirectionalLight[]; _cascades: { x: number; y: number }[]; updateBefore(f: { camera: PerspectiveCamera }): void } }).shadowNode
    const cam = new PerspectiveCamera(45, 1.5, 0.1, 100)
    cam.position.set(0, 2, 8)
    cam.lookAt(0, 0, 0)
    cam.updateProjectionMatrix()
    cam.updateMatrixWorld(true)

    // Populate cascades (3-tier init as CSMShadowNode.setup does) and run unjittered frame 1.
    for (let i = 0; i < 4; i++) {
      const cl = new DirectionalLight()
      cl.shadow.autoUpdate = true
      cl.shadow.needsUpdate = false
      csm.lights.push(cl)
      csm._cascades.push(new Vector2(0, 1))
    }
    csm.updateBefore({ camera: cam })
    const snap = csm.lights.map((l) => ({
      left: l.shadow.camera.left,
      right: l.shadow.camera.right,
      far: l.shadow.camera.far,
      pos: l.position.toArray(),
    }))

    // Freeze all cascades (mirroring host/render.ts freezeShadows) and move/jitter camera dramatically.
    for (const l of csm.lights) {
      l.shadow.autoUpdate = false
      l.shadow.needsUpdate = false
    }
    cam.position.set(18, 12, 25)
    cam.setViewOffset(2048, 1365, 0.4, -0.3, 2048, 1365)
    cam.updateMatrixWorld(true)
    csm.updateBefore({ camera: cam })
    const frozenSnap = csm.lights.map((l) => ({
      left: l.shadow.camera.left,
      right: l.shadow.camera.right,
      far: l.shadow.camera.far,
      pos: l.position.toArray(),
    }))
    assert.deepEqual(frozenSnap, snap, 'frozen cascades must not mutate shadow cameras or positions under jittered frames')

    // Explicitly marking needsUpdate=true or thawing autoUpdate=true resumes cascade updates.
    csm.lights[0].shadow.needsUpdate = true
    csm.updateBefore({ camera: cam })
    const thawedPos = csm.lights[0].position.toArray()
    assert.notDeepEqual(thawedPos, snap[0].pos, 'thawing needsUpdate=true resumes SunCascades placement')
  } finally {
    undo()
  }

  // 2. P2: volumeLightUniformFor caches one renderGroup UniformNode per Light so opaque materials share a BindGroup.
  const pt = new PointLight(0xffffff, 10)
  const uSunA = volumeLightUniformFor(sun)
  const uSunB = volumeLightUniformFor(sun)
  const uPtA = volumeLightUniformFor(pt)
  const uPtB = volumeLightUniformFor(pt)
  assert.equal(uSunA, uSunB, 'directional light reuses identical renderGroup UniformNode across materials')
  assert.equal(uPtA, uPtB, 'point light reuses identical renderGroup UniformNode across materials')
  assert.notEqual(uSunA, uPtA, 'distinct lights receive distinct UniformNodes')

  // 3. P2: shadowFallbackNote state transitions (false->true on fallback, true->false on clean lit, preserved on clay/line).
  assert.equal(nextShadowFallbackNote(false, ['lit'], [{ shadowFallback: true }]), true, 'fallback sets notice')
  assert.equal(nextShadowFallbackNote(true, ['lit'], [{ shadowFallback: false }]), false, 'subsequent clean lit clears notice')
  assert.equal(nextShadowFallbackNote(true, ['clay', 'line'], [{ shadowFallback: false }]), true, 'non-lit export preserves existing fallback notice')
  assert.equal(nextShadowFallbackNote(false, ['clay'], [{ shadowFallback: false }]), false, 'clean non-lit stays false')
})
