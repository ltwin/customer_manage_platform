import * as THREE from 'three'
import { FloatType, HalfFloatType, Layers, Matrix4, NearestFilter, NoBlending, RGBAFormat, UnsignedByteType, Vector3, type Camera, type Light, type Mesh, type PerspectiveCamera, type Scene as ThreeScene } from 'three'
import * as tsl from 'three/tsl'
import { MeshStandardNodeMaterial, NodeMaterial, PassNode, QuadMesh, RenderPipeline, RenderTarget, RendererUtils, StorageTexture, type Node, type NodeBuilder, type WebGPURenderer } from 'three/webgpu'
import type { Scene } from '../../../src/creative-scene/api.ts'
import { isSurfaceDepth } from '../../../src/creative-scene/render/depth.ts'
import { giAmbient, giBase, giEnvSpec, GILightingPass, installGISplit, splitContext } from '../../../src/creative-scene/render/giSplit.ts'
import type { PassContext } from '../../../src/creative-scene/render/passContext.ts'
import { pcg, unit } from '../../../src/creative-scene/render/trace/hit.ts'
import type { TraceLayer } from '../../../src/creative-scene/render/trace/layer.ts'
import { TraceBase } from '../../../src/creative-scene/render/trace/base.ts'
import { realtimeGI } from '../../../src/creative-scene/render/realtimeGI.ts'
import { ASIDE_LAYER, SKY_LAYER } from '../../../src/creative-scene/render/sceneRenderer.ts'
import { prepareVolumes, finishVolumes } from '../../../src/creative-scene/render/volumes/state.ts'
import { prepareAerial, finishAerial } from '../../../src/creative-scene/world/atmosphere/aerial.ts'
import { selectShadowCasters } from '../../../src/creative-scene/objects/shadowBudget.ts'
import { generate as generateStress } from '../../../scripts/fixtures/scene-stress/generate.mjs'
import stressSpec from '../../../scripts/fixtures/scene-stress/spec.json'
import {
  GI_REGIONS,
  classifyWGSL,
  createCheckerTexture,
  floatRgbToPngDataUrl,
  loadReferenceScene,
  measureGpuMs,
  mountScene,
  readTargetFloat,
  setStatus,
  wgslModules,
  type MountedScene,
} from '../common.ts'
import { buildShadowLightMapping, createTracedOps, randPair, type ShadowLightSlot } from '../traceProto.ts'

/* eslint-disable @typescript-eslint/no-explicit-any */
type N = any
const T = tsl as unknown as Record<string, (...a: N[]) => N>
const {
  Fn,
  If,
  Loop,
  clamp,
  context,
  dot,
  float,
  floor,
  getViewPosition,
  instanceIndex,
  ivec2,
  length,
  max,
  mix,
  mrt,
  negateOnBackSide,
  normalView,
  normalViewGeometry,
  output: outputNode,
  outputStruct,
  packNormalToRGB,
  pass,
  positionView,
  roughness,
  screenCoordinate,
  select,
  step,
  storageTexture,
  struct,
  texture,
  textureStore,
  uint,
  uniform,
  unpackRGBToNormal,
  uv,
  uvec2,
  vec2,
  vec3,
  vec4,
} = T

const layersOf = (...ids: number[]) => {
  const l = new Layers()
  l.disableAll()
  for (const id of ids) l.enable(id)
  return l
}

const geomNormalView: N = (Fn as N)((builder: { isFlatShading(): boolean }) => {
  const dPdx: N = positionView.dFdx().toVar()
  const dPdy: N = positionView.dFdy().toVar()
  const rawFlat: N = dPdx.cross(dPdy).toVar()
  const rawLen: N = length(rawFlat).toVar()
  const degThresh: N = max(length(dPdx).mul(length(dPdy)).mul(1e-4), float(1e-12)).toVar()
  const viewDirRaw: N = positionView.negate().toVar()
  const viewLen: N = length(viewDirRaw).toVar()
  const safeViewDir: N = mix(vec3(0, 0, 1), viewDirRaw.div(max(viewLen, float(1e-6))), step(float(1e-6), viewLen)).toVar()
  const flatOriented: N = select(dot(rawFlat, safeViewDir).lessThan(0), rawFlat.negate(), rawFlat)
  let fallbackGeom: N = safeViewDir
  if (!builder.isFlatShading()) {
    const smoothRaw: N = negateOnBackSide(normalViewGeometry).toVar()
    const smoothLen: N = length(smoothRaw).toVar()
    fallbackGeom = mix(safeViewDir, smoothRaw.div(max(smoothLen, float(1e-6))), step(float(1e-6), smoothLen)).toVar()
  }
  return select(rawLen.greaterThan(degThresh), flatOriented.div(max(rawLen, float(1e-12))), fallbackGeom)
})()

const prepassMRT = mrt({
  output: vec4(packNormalToRGB(normalView), roughness),
  geomNormal: vec4(packNormalToRGB(geomNormalView), 1),
})
const lightingMRT = mrt({ output: outputNode, base: giBase, ambient: giAmbient, envSpec: giEnvSpec })
for (const name of ['base', 'ambient', 'envSpec']) lightingMRT.setBlendMode(name, lightingMRT.getBlendMode('output'))

/** Builds a GILightingPass subclass whose context injects `builder.context.getShadow` for opaque GI materials. */
class TracedShadowLightingPass extends GILightingPass {
  private readonly getShadowFn: (lightNode: N, builder: NodeBuilder) => N
  private readonly ctxCache = new WeakMap<PassContext, { version: number; ctx: PassContext }>()

  constructor(scene: ThreeScene, camera: Camera, getShadowFn: (lightNode: N, builder: NodeBuilder) => N) {
    super(PassNode.COLOR, scene, camera, { samples: 0 }, false)
    this.getShadowFn = getShadowFn
  }

  contextFor(base: PassContext): PassContext {
    const split = splitContext(base)
    let made = this.ctxCache.get(split)
    if (!made || made.version !== split.version) {
      made = {
        version: split.version,
        ctx: context({ ...split.getFlowContextData(), getShadow: this.getShadowFn, tracedShadowMask: true }) as PassContext,
      }
      this.ctxCache.set(split, made)
    }
    return made.ctx
  }
}

/** Builds a shadow-mask generator via EITHER Fragment MRT pass OR Compute StorageTexture pass. */
function buildShadowMaskPass(opts: {
  mode: 'fragment' | 'compute'
  layer: TraceLayer
  tables: MountedScene['handle'] extends infer H ? NonNullable<H>['tables'] : never
  scene: ThreeScene
  camera: PerspectiveCamera
  depthTex: N
  geomNormalTex: N
  normalTex: N
  slots: ShadowLightSlot[]
  width: number
  height: number
  liftMeters?: number
  samplesPerCall?: number
}) {
  const { mode, layer, tables, scene, camera, depthTex, geomNormalTex, normalTex, slots, width, height } = opts
  const ops = createTracedOps(layer, tables, scene)
  const samples = opts.samplesPerCall ?? 1
  const liftFixed = opts.liftMeters ?? 0

  const projectionInverse = uniform(new Matrix4()).onRenderUpdate(() => camera.projectionMatrixInverse)
  const cameraWorld = uniform(new Matrix4()).onRenderUpdate(() => camera.matrixWorld)
  const sampleSeed = uniform(0, 'uint')
  const maskCount = slots.length <= 4 ? 1 : 2

  const evalMaskAtPixel = (coordI: N, sizeI: N) => {
    const sizeF = vec2(sizeI).max(vec2(1)).toConst()
    const maxC = sizeI.sub(ivec2(1)).max(ivec2(0)).toConst()
    const cClamped = clamp(coordI, ivec2(0), maxC).toConst()
    const centerUV = vec2(cClamped).add(0.5).div(sizeF).toConst()

    const dSizeI = ivec2(depthTex.size()).toConst()
    const dMax = dSizeI.sub(ivec2(1)).max(ivec2(0)).toConst()
    const dCoord = clamp(ivec2(floor(centerUV.mul(vec2(dSizeI)))), ivec2(0), dMax).toConst()
    const d = depthTex.load(dCoord).r.toConst()
    const depthUV = vec2(dCoord).add(0.5).div(vec2(dSizeI).max(vec2(1))).toConst()

    const nSizeI = ivec2(normalTex.size()).toConst()
    const nCoord = clamp(ivec2(floor(depthUV.mul(vec2(nSizeI)))), ivec2(0), nSizeI.sub(ivec2(1)).max(ivec2(0))).toConst()
    const gSizeI = ivec2(geomNormalTex.size()).toConst()
    const gCoord = clamp(ivec2(floor(depthUV.mul(vec2(gSizeI)))), ivec2(0), gSizeI.sub(ivec2(1)).max(ivec2(0))).toConst()

    const nView = unpackRGBToNormal(normalTex.load(nCoord).rgb).toVar()
    const nWorldRaw = cameraWorld.mul(vec4(nView, 0)).xyz.toVar()
    const nLen = length(nWorldRaw).toVar()
    const nShad = mix(vec3(0, 1, 0), nWorldRaw.div(max(nLen, float(1e-6))), step(float(1e-6), nLen)).toVar()

    const gView = unpackRGBToNormal(geomNormalTex.load(gCoord).rgb).toVar()
    const gWorldRaw = cameraWorld.mul(vec4(gView, 0)).xyz.toVar()
    const gLen = length(gWorldRaw).toVar()
    const gValid = step(float(0.05), length(gView)).mul(step(float(1e-6), gLen))
    const nGeom = mix(nShad, gWorldRaw.div(max(gLen, float(1e-6))), gValid).toVar()

    const P = cameraWorld.mul(vec4(getViewPosition(depthUV, d, projectionInverse), 1)).xyz.toVar()
    const distFromOrigin = length(P).toVar()
    const lift = liftFixed > 0 ? float(liftFixed) : max(float(1e-3), distFromOrigin.mul(1e-5))
    const lifted = P.add(nGeom.mul(lift)).toVar()

    const m0 = vec4(1, 1, 1, 1).toVar()
    const m1 = vec4(1, 1, 1, 1).toVar()

    const pixId = uint(cClamped.x).add(uint(cClamped.y).mul(uint(width))).toVar()
    const baseSeed = pcg(pixId.bitXor(pcg(sampleSeed.mul(uint(0x9e3779b9)).add(uint(0x85ebca6b))))).toVar()

    If(isSurfaceDepth(d), () => {
      const ch = [float(1).toVar(), float(1).toVar(), float(1).toVar(), float(1).toVar(), float(1).toVar(), float(1).toVar(), float(1).toVar(), float(1).toVar()]
      for (const s of slots) {
        if (samples === 1) {
          const [u1, u2] = randPair(baseSeed, uint(s.maskSlot + 1))
          ch[s.maskSlot].assign(ops.traceLightVisibility(s.tableIndex, P, nGeom, lifted, u1, u2))
        } else {
          const acc = float(0).toVar()
          Loop({ start: uint(0), end: uint(samples), type: 'uint', condition: '<' }, ({ i }: { i: N }) => {
            const subSeed = pcg(baseSeed.bitXor(i.mul(uint(0xc2b2ae35))).add(uint(s.maskSlot * 17 + 3))).toVar()
            const [u1, u2] = randPair(subSeed, i)
            acc.addAssign(ops.traceLightVisibility(s.tableIndex, P, nGeom, lifted, u1, u2))
          })
          ch[s.maskSlot].assign(acc.div(float(samples)))
        }
      }
      m0.assign(vec4(ch[0], ch[1], ch[2], ch[3]))
      if (maskCount === 2) m1.assign(vec4(ch[4], ch[5], ch[6], ch[7]))
    })

    return { m0, m1 }
  }

  if (mode === 'fragment') {
    const rt = new RenderTarget(width, height, {
      count: maskCount,
      type: samples > 1 ? FloatType : HalfFloatType,
      format: RGBAFormat,
      depthBuffer: false,
      minFilter: NearestFilter,
      magFilter: NearestFilter,
    })
    rt.textures[0].name = 'tracedShadowMask0'
    if (maskCount === 2) rt.textures[1].name = 'tracedShadowMask1'

    const mat = new NodeMaterial()
    mat.name = 'Spike_ShadowMask_Fragment'
    mat.fog = false
    mat.blending = NoBlending
    if (maskCount === 2) {
      const MaskPair = (struct as unknown as (fields: Record<string, string>) => N)({ m0: 'vec4', m1: 'vec4' })
      const pairFn = Fn(() => {
        const coord = ivec2(floor(screenCoordinate.xy)).toConst()
        const { m0, m1 } = evalMaskAtPixel(coord, ivec2(width, height))
        return MaskPair(m0, m1)
      })()
      mat.fragmentNode = outputStruct(pairFn.get('m0'), pairFn.get('m1'))
    } else {
      mat.fragmentNode = Fn(() => {
        const coord = ivec2(floor(screenCoordinate.xy)).toConst()
        const { m0 } = evalMaskAtPixel(coord, ivec2(width, height))
        return m0
      })()
    }
    const quad = new QuadMesh(mat)
    quad.name = 'Spike_ShadowMask_Quad'

    return {
      mode,
      sampleSeed,
      textures: maskCount === 2 ? [rt.textures[0], rt.textures[1]] : [rt.textures[0]],
      renderTarget: rt,
      async run(renderer: WebGPURenderer) {
        const state = RendererUtils.resetRendererState(renderer, undefined as never)
        try {
          renderer.setMRT(null)
          renderer.setRenderTarget(rt)
          quad.render(renderer)
        } finally {
          RendererUtils.restoreRendererState(renderer, state)
        }
      },
      dispose() {
        rt.dispose()
        mat.dispose()
      },
    }
  } else {
    const st0 = new StorageTexture(width, height)
    st0.name = 'tracedShadowMask0_compute'
    st0.type = HalfFloatType
    st0.minFilter = NearestFilter
    st0.magFilter = NearestFilter
    st0.generateMipmaps = false
    const st1 = maskCount === 2 ? new StorageTexture(width, height) : null
    if (st1) {
      st1.name = 'tracedShadowMask1_compute'
      st1.type = HalfFloatType
      st1.minFilter = NearestFilter
      st1.magFilter = NearestFilter
      st1.generateMipmaps = false
    }

    const total = width * height
    const computeNode = Fn(() => {
      const idx = instanceIndex.toVar()
      const x = idx.mod(uint(width)).toInt()
      const y = idx.div(uint(width)).toInt()
      // Flip Y so StorageTexture matches fragment render target orientation.
      const { m0, m1 } = evalMaskAtPixel(ivec2(x, y), ivec2(width, height))
      const out0 = storageTexture(st0).toWriteOnly()
      textureStore(out0, uvec2(uint(x), uint(y)), m0)
      if (st1) {
        const out1 = storageTexture(st1).toWriteOnly()
        textureStore(out1, uvec2(uint(x), uint(y)), m1)
      }
    })().compute(total, [64])
    computeNode.name = 'Spike_ShadowMask_Compute'

    // Helper blit RT to read back compute StorageTexture via standard readTargetFloat
    const readRT = new RenderTarget(width, height, { type: FloatType, depthBuffer: false })
    const readMat = new NodeMaterial()
    readMat.blending = NoBlending
    readMat.fragmentNode = texture(st0).load(clamp(ivec2(floor(screenCoordinate.xy)), ivec2(0), ivec2(width - 1, height - 1)))
    const readQuad = new QuadMesh(readMat)

    return {
      mode,
      sampleSeed,
      textures: st1 ? [st0, st1] : [st0],
      renderTarget: readRT,
      async run(renderer: WebGPURenderer) {
        await renderer.computeAsync(computeNode)
      },
      async syncReadbackTarget(renderer: WebGPURenderer) {
        const state = RendererUtils.resetRendererState(renderer, undefined as never)
        try {
          renderer.setMRT(null)
          renderer.setRenderTarget(readRT)
          readQuad.render(renderer)
        } finally {
          RendererUtils.restoreRendererState(renderer, state)
        }
      },
      dispose() {
        computeNode.dispose()
        st0.dispose()
        st1?.dispose()
        readRT.dispose()
        readMat.dispose()
      },
    }
  }
}

/** Synthesizes the full-budget Track 1A/1C stress scene: 3 maps + clip + glass + volume + 8 shadow map budget lights. */
async function buildFullBudgetShadowScene(combo: 'sun_plus_4' | 'eight_single'): Promise<Scene> {
  const base = await loadReferenceScene('grounded-objects')
  base.render.engine = 'realtime_gi'
  // Remove existing lights so we explicitly control the exact 8-map shadow budget.
  base.objects = base.objects.filter((o) => o.kind !== 'light')
  if (combo === 'sun_plus_4') {
    base.environment.sky = { kind: 'procedural', elevation_deg: 28, azimuth_deg: 135, turbidity: 3 }
  } else {
    base.environment.sky = { kind: 'color', color: '#141820' }
  }

  // Add glass box, far receiver at 80m (outside CSM frustum) + tall occluder next to it, and a volume box.
  const extras: Scene['objects'] = [
    {
      id: 'sobj_glassbox0000000000000',
      kind: 'primitive',
      name: 'glass_panel',
      parent_id: null,
      order: 200,
      transform: { position: [-1.1, 0.7, 0.2], rotation: [0, 0, 0, 1], scale: [1, 1, 1] },
      visible: true,
      locked: false,
      primitive: { builtin: 'box@1', params: { width: 0.6, height: 1.2, depth: 0.08 } },
      material_slots: { main: { preset: 'principled@1', params: { color: '#eef7ff', roughness: 0.05, metalness: 0, transmission: 0.92, ior: 1.5 } } },
    },
    {
      id: 'sobj_farrecv00000000000000',
      kind: 'primitive',
      name: 'far_csm_receiver',
      parent_id: null,
      order: 201,
      transform: { position: [0, 0.02, -45], rotation: [0, 0, 0, 1], scale: [1, 1, 1] },
      visible: true,
      locked: false,
      primitive: { builtin: 'box@1', params: { width: 12, height: 0.04, depth: 12 } },
      material_slots: { main: { preset: 'principled@1', params: { color: '#d8d8d4', roughness: 0.85, metalness: 0 } } },
    },
    {
      id: 'sobj_faroccl00000000000000',
      kind: 'primitive',
      name: 'far_csm_occluder',
      parent_id: null,
      order: 202,
      transform: { position: [0.5, 1.5, -45], rotation: [0, 0, 0, 1], scale: [1, 1, 1] },
      visible: true,
      locked: false,
      primitive: { builtin: 'box@1', params: { width: 1.5, height: 3.0, depth: 1.5 } },
      material_slots: { main: { preset: 'principled@1', params: { color: '#886655', roughness: 0.7, metalness: 0 } } },
    },
    {
      id: 'sobj_volbox000000000000000',
      kind: 'volume',
      name: 'mist_volume',
      parent_id: null,
      order: 203,
      transform: { position: [0, 1.4, 0], rotation: [0, 0, 0, 1], scale: [6, 3, 6] },
      visible: true,
      locked: false,
      volume: { shape: 'box', density: 0.06, color: '#ffffff', anisotropy: 0.35, edge_softness: 0.25 },
    },
  ] as Scene['objects']

  const lightsToAdd: Scene['objects'] =
    combo === 'sun_plus_4'
      ? ([
          // 1 procedural sun (4 maps) + 1 size=0 spot + 1 size=0 point + 1 rect area + 1 ellipse area = 8 shadow maps!
          {
            id: 'sobj_spotsize0000000000000',
            kind: 'light',
            name: 'spot_size0',
            parent_id: null,
            order: 210,
            transform: { position: [2.5, 3.2, 2.2], rotation: [0, 0, 0, 1], scale: [1, 1, 1] },
            visible: true,
            locked: false,
            light: { type: 'spot', color: '#fff3dd', intensity: 40, cast_shadow: true, target: [0, 0.3, 0], angle_deg: 55, penumbra: 0.2, radius_m: 0 },
          },
          {
            id: 'sobj_ptsize000000000000000',
            kind: 'light',
            name: 'point_size0',
            parent_id: null,
            order: 211,
            transform: { position: [-2.2, 2.6, 1.8], rotation: [0, 0, 0, 1], scale: [1, 1, 1] },
            visible: true,
            locked: false,
            light: { type: 'point', color: '#d8e8ff', intensity: 18, cast_shadow: true, radius_m: 0 },
          },
          {
            id: 'sobj_arearect0000000000000',
            kind: 'light',
            name: 'area_rect',
            parent_id: null,
            order: 212,
            transform: { position: [1.8, 2.5, -1.6], rotation: [0, 0, 0, 1], scale: [1, 1, 1] },
            visible: true,
            locked: false,
            light: { type: 'area', shape: 'rectangle', color: '#fff8ee', intensity: 22, cast_shadow: true, target: [0, 0.4, 0], width_m: 1.2, height_m: 0.8 },
          },
          {
            id: 'sobj_areaell00000000000000',
            kind: 'light',
            name: 'area_ellipse',
            parent_id: null,
            order: 213,
            transform: { position: [-1.5, 2.8, -1.8], rotation: [0, 0, 0, 1], scale: [1, 1, 1] },
            visible: true,
            locked: false,
            light: { type: 'area', shape: 'ellipse', color: '#ffe4cc', intensity: 16, cast_shadow: true, target: [0, 0.3, 0], width_m: 1.0, height_m: 0.7 },
          },
        ] as Scene['objects'])
      : ([
          // 8 single-map lights = 8 shadow maps => 8 mask channels across 2 RGBA textures!
          ...Array.from({ length: 8 }, (_, idx) => {
            const ang = (idx / 8) * Math.PI * 2
            const px = Math.cos(ang) * 3.0
            const pz = Math.sin(ang) * 3.0
            const kind = idx < 2 ? 'spot' : idx < 4 ? 'point' : 'area'
            return {
              id: `sobj_light8_${String(idx).padStart(14, '0')}`,
              kind: 'light',
              name: `light_${idx}_${kind}`,
              parent_id: null,
              order: 210 + idx,
              transform: { position: [px, 2.6 + (idx % 2) * 0.5, pz], rotation: [0, 0, 0, 1], scale: [1, 1, 1] },
              visible: true,
              locked: false,
              light:
                kind === 'spot'
                  ? { type: 'spot', color: '#fff0d8', intensity: 20, cast_shadow: true, target: [0, 0.3, 0], angle_deg: 55, penumbra: 0.25, radius_m: idx === 0 ? 0 : 0.12 }
                  : kind === 'point'
                    ? { type: 'point', color: '#d8e8ff', intensity: 12, cast_shadow: true, radius_m: idx === 2 ? 0 : 0.15 }
                    : { type: 'area', shape: idx % 2 === 0 ? 'rectangle' : 'ellipse', color: '#fff6ea', intensity: 14, cast_shadow: true, target: [0, 0.3, 0], width_m: 0.9, height_m: 0.6 },
            }
          }),
        ] as Scene['objects'])

  base.objects = [...base.objects, ...extras, ...lightsToAdd]
  return base
}

/** Attaches 3 real textures (baseColor+alphaClip, normal, ORM) to an opaque test mesh in-scene to hit max material texture budget. */
function injectThreeMapClipMaterial(threeScene: ThreeScene): { dispose(): void } {
  const map = createCheckerTexture(64, true)
  const normalMap = createCheckerTexture(64, false)
  const ormMap = createCheckerTexture(64, false)
  const mat = new MeshStandardNodeMaterial({
    map,
    normalMap,
    roughnessMap: ormMap,
    metalnessMap: ormMap,
    aoMap: ormMap,
    alphaTest: 0.5,
  })
  mat.name = 'Spike_FullBudget_3MapClip'
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(0.9, 1.4, 0.08), mat)
  mesh.name = 'spike_3map_clip_card'
  mesh.position.set(0.95, -0.3, 0.72) // view space (Z up)
  mesh.castShadow = true
  mesh.receiveShadow = true
  threeScene.add(mesh)
  threeScene.updateMatrixWorld(true)
  return {
    dispose() {
      threeScene.remove(mesh)
      mesh.geometry.dispose()
      mat.dispose()
      map.dispose()
      normalMap.dispose()
      ormMap.dispose()
    },
  }
}

export async function runTrack1() {
  setStatus('Track 1: Starting shadow hook, 16-texture budget, fragment vs compute, 1024-ref & Tier-2 proxy...')
  installGISplit()
  const results: Record<string, unknown> = {}
  const images: Record<string, string> = {}

  // =========================================================================
  // 1A + 1C: Full-budget Metal 3-stage <= 16 texture verification & getShadow isolation
  // =========================================================================
  const budgetCombos: ('sun_plus_4' | 'eight_single')[] = ['sun_plus_4', 'eight_single']
  const stageBudgetReport: Record<string, unknown> = {}

  for (const combo of budgetCombos) {
    setStatus(`Track 1A/1C: Testing full-budget scene (${combo}) with 3-map+clip + glass + volume + aside...`)
    const raw = await buildFullBudgetShadowScene(combo)
    const budgetCheck = selectShadowCasters(raw)
    const onCount = [...budgetCheck.values()].filter((v) => v === 'on').length + (raw.environment.sky.kind === 'procedural' || raw.environment.sky.kind === 'physical' ? 1 : 0)

    const mounted = await mountScene(raw, { width: 1024, height: 683, engine: 'realtime_gi', initTrace: true, warmProbes: true, probeWarmupFrames: 8 })
    const injected = injectThreeMapClipMaterial(mounted.scene)
    const errors: string[] = []
    const unsubErr = mounted.gpu.onError((msg) => errors.push(msg))

    try {
      const mapping = buildShadowLightMapping(mounted.scene)
      const renderer = mounted.gpu.renderer
      const w = mounted.framing.width
      const h = mounted.framing.height

      // Build prepass
      const prepass = pass(mounted.scene, mounted.camera, { samples: 0 })
      prepass.transparent = false
      prepass.setLayers(layersOf(0))
      prepass.setMRT(prepassMRT)
      prepass.getTexture('geomNormal').type = UnsignedByteType

      // Build fragment shadow mask pass
      const maskPass = buildShadowMaskPass({
        mode: 'fragment',
        layer: mounted.handle!.reflect,
        tables: mounted.handle!.tables,
        scene: mounted.scene,
        camera: mounted.camera,
        depthTex: prepass.getTextureNode('depth'),
        geomNormalTex: prepass.getTextureNode('geomNormal'),
        normalTex: prepass.getTextureNode('output'),
        slots: mapping.slots,
        width: w,
        height: h,
      })

      // Build traced-shadow GILightingPass using AnalyticLightNode's native builder.context.getShadow
      const maskTexNodes = maskPass.textures.map((t) => texture(t))
      const getShadow = (lightNode: N, builder: NodeBuilder) => {
        const mat = builder.material as { transparent?: boolean; transmission?: number }
        if (mat?.transparent || (mat?.transmission ?? 0) > 0) return lightNode.shadowColorNode
        const slot = mapping.byLight.get(lightNode.light as Light)
        if (!slot) return lightNode.shadowColorNode
        const texNode = maskTexNodes[slot.texIndex]
        const sizeI = ivec2(texNode.size()).toConst()
        const maxC = sizeI.sub(ivec2(1)).max(ivec2(0)).toConst()
        const coord = clamp(ivec2(floor(screenCoordinate.xy)), ivec2(0), maxC).toConst()
        const maskVec = texNode.load(coord)
        const vis = slot.channel === 0 ? maskVec.r : slot.channel === 1 ? maskVec.g : slot.channel === 2 ? maskVec.b : maskVec.a
        return lightNode.baseColorNode.mul(vis)
      }

      const lit = new TracedShadowLightingPass(mounted.scene, mounted.camera, getShadow)
      lit.setLayers(layersOf(0, SKY_LAYER))
      lit.setMRT(lightingMRT)

      // Also build full realtimeGI composite (with aside helper pass + VolumeNode) to test full composite stage <= 16!
      const aside = pass(mounted.scene, mounted.camera, { samples: 0 })
      aside.setLayers(layersOf(ASIDE_LAYER))
      aside.getTexture('output').type = UnsignedByteType
      const gi = realtimeGI(mounted.scene, mounted.camera, {
        quality: 'interactive',
        layers: layersOf(0),
        pictureLayers: layersOf(0, SKY_LAYER),
        aside: { color: aside.getTextureNode(), depth: aside.getTextureNode('depth') },
        noise: () => {
          const d = new Uint8Array(64 * 64 * 4).fill(128)
          const dt = new THREE.DataTexture(d, 64, 64)
          dt.needsUpdate = true
          return dt
        },
        mainLight: () => null,
        redraw: null,
        trace: null,
        world: { probes: mounted.probes!.nodes, ambient: mounted.handle!.tables.ambient, fill: 1 },
        effectScale: 0.5,
      })

      const startIdx = wgslModules().length
      // Render prepass -> shadow mask -> traced lit pass
      mounted.gpu.advanceFrame()
      prepareAerial(mounted.scene, mounted.camera)
      prepareVolumes(mounted.scene, mounted.camera)

      const state = RendererUtils.resetRendererState(renderer, undefined as never)
      try {
        prepass.updateBefore({ renderer } as never)
      } finally {
        RendererUtils.restoreRendererState(renderer, state)
      }
      await maskPass.run(renderer)

      const litPipeline = new RenderPipeline(renderer)
      litPipeline.outputNode = lit.getTextureNode('output')
      litPipeline.render()
      await mounted.gpu.settle()

      const tracedLitStart = startIdx
      const tracedLitEnd = wgslModules().length

      // Render composite pipeline as well to verify composite stage <= 16
      const compPipeline = new RenderPipeline(renderer)
      compPipeline.outputNode = gi.color
      compPipeline.render()
      await mounted.gpu.settle()
      const compEnd = wgslModules().length

      finishVolumes(mounted.scene)
      finishAerial(mounted.scene)

      const tracedLitAudit = classifyWGSL(wgslModules().slice(tracedLitStart, tracedLitEnd))
      const compAudit = classifyWGSL(wgslModules().slice(tracedLitEnd, compEnd))
      const allAudit = classifyWGSL(wgslModules().slice(startIdx, compEnd))

      // Read back lit output to confirm non-black & finite
      const litPixels = await readTargetFloat(renderer, lit.renderTarget)
      let nonZero = 0
      let nonFinite = 0
      let sumL = 0
      for (let i = 0; i < w * h; i++) {
        const r = litPixels[i * 4]
        const g = litPixels[i * 4 + 1]
        const b = litPixels[i * 4 + 2]
        if (!Number.isFinite(r) || !Number.isFinite(g) || !Number.isFinite(b)) nonFinite++
        else {
          const l = 0.2126 * r + 0.7152 * g + 0.0722 * b
          sumL += l
          if (l > 1e-4) nonZero++
        }
      }

      // Check specifically the 3-map+clip opaque material WGSL
      const opaqueMats = tracedLitAudit.materialModules.filter((m) => !m.isGlass)
      const glassMats = tracedLitAudit.materialModules.filter((m) => m.isGlass)

      stageBudgetReport[combo] = {
        shadowBudgetCasters: onCount,
        mappedCastingLights: mapping.slots.length,
        maskTexturesUsed: mapping.maskCount,
        gpuErrors: errors,
        nonFinitePixels: nonFinite,
        nonZeroPixels: nonZero,
        meanLitLuma: Number((sumL / (w * h)).toFixed(4)),
        materialStage: {
          maxTextures: tracedLitAudit.maxMaterialTextures,
          opaqueCount: opaqueMats.length,
          opaqueMaxTextures: Math.max(0, ...opaqueMats.map((m) => m.totalTex)),
          opaqueShadowDepthBindings: tracedLitAudit.opaqueMaterialShadowDepthBindings,
          opaqueAllHaveMask: opaqueMats.length > 0 && opaqueMats.every((m) => m.hasMask),
          glassCount: glassMats.length,
          glassMaxTextures: Math.max(0, ...glassMats.map((m) => m.totalTex)),
          glassShadowDepthBindings: tracedLitAudit.glassMaterialShadowDepthBindings,
          passLE16: tracedLitAudit.maxMaterialTextures <= 16,
        },
        traceStage: {
          maxTextures: allAudit.maxTraceTextures,
          modules: allAudit.traceModules,
          passLE16: allAudit.maxTraceTextures <= 16,
        },
        compositeStage: {
          maxTextures: compAudit.maxCompositeTextures,
          maxFragmentTexturesOverall: Math.max(tracedLitAudit.maxFragmentTextures, compAudit.maxFragmentTextures),
          passLE16: compAudit.maxCompositeTextures <= 16 && Math.max(tracedLitAudit.maxFragmentTextures, compAudit.maxFragmentTextures) <= 16,
        },
      }

      if (combo === 'sun_plus_4') {
        images['t1_fullbudget_lit'] = floatRgbToPngDataUrl(litPixels, w, h, { exposure: 1 })
      }

      litPipeline.dispose()
      compPipeline.dispose()
      gi.dispose()
      aside.dispose()
      lit.dispose()
      maskPass.dispose()
      prepass.dispose()
    } finally {
      unsubErr()
      injected.dispose()
      mounted.dispose()
    }
  }
  results.fullBudgetAndHook = stageBudgetReport

  // =========================================================================
  // 1A-extra: Verify ShadowNode.updateBefore skip on opaque-only scene + CSM boundary bypass + size=0 crisp edge
  // =========================================================================
  setStatus('Track 1A: Verifying opaque-only ShadowNode skip, CSM far boundary & size=0 hard edge...')
  {
    const raw = await loadReferenceScene('grounded-objects')
    raw.render.engine = 'realtime_gi'
    raw.environment.sky = { kind: 'procedural', elevation_deg: 25, azimuth_deg: 135, turbidity: 3 }
    // Add a size=0 crisp spot light + far receiver at 120m (well outside typical CSM far)
    raw.objects = raw.objects.filter((o) => o.kind !== 'light')
    raw.objects.push(
      {
        id: 'sobj_spotzero0000000000000',
        kind: 'light',
        name: 'spot_size0_hard',
        parent_id: null,
        order: 300,
        transform: { position: [2.4, 2.8, 2.0], rotation: [0, 0, 0, 1], scale: [1, 1, 1] },
        visible: true,
        locked: false,
        light: { type: 'spot', color: '#ffffff', intensity: 45, cast_shadow: true, target: [0, 0.3, 0], angle_deg: 60, penumbra: 0.1, radius_m: 0 },
      } as Scene['objects'][number],
    )
    const mounted = await mountScene(raw, { width: 1024, height: 683, engine: 'realtime_gi', initTrace: true, warmProbes: false })
    try {
      const mapping = buildShadowLightMapping(mounted.scene)
      const renderer = mounted.gpu.renderer
      const w = mounted.framing.width
      const h = mounted.framing.height

      // Instrument all lights' shadow.map creation to see if ShadowNode renders maps when opaque-only uses getShadow
      const prepass = pass(mounted.scene, mounted.camera, { samples: 0 })
      prepass.transparent = false
      prepass.setLayers(layersOf(0))
      prepass.setMRT(prepassMRT)
      prepass.getTexture('geomNormal').type = UnsignedByteType

      const maskPass = buildShadowMaskPass({
        mode: 'fragment',
        layer: mounted.handle!.reflect,
        tables: mounted.handle!.tables,
        scene: mounted.scene,
        camera: mounted.camera,
        depthTex: prepass.getTextureNode('depth'),
        geomNormalTex: prepass.getTextureNode('geomNormal'),
        normalTex: prepass.getTextureNode('output'),
        slots: mapping.slots,
        width: w,
        height: h,
      })

      const maskTexNodes = maskPass.textures.map((t) => texture(t))
      const getShadow = (lightNode: N, builder: NodeBuilder) => {
        const mat = builder.material as { transparent?: boolean; transmission?: number }
        if (mat?.transparent || (mat?.transmission ?? 0) > 0) return lightNode.shadowColorNode
        const slot = mapping.byLight.get(lightNode.light as Light)
        if (!slot) return lightNode.shadowColorNode
        const texNode = maskTexNodes[slot.texIndex]
        const sizeI = ivec2(texNode.size()).toConst()
        const coord = clamp(ivec2(floor(screenCoordinate.xy)), ivec2(0), sizeI.sub(ivec2(1)).max(ivec2(0))).toConst()
        const mv = texNode.load(coord)
        const vis = slot.channel === 0 ? mv.r : slot.channel === 1 ? mv.g : slot.channel === 2 ? mv.b : mv.a
        return lightNode.baseColorNode.mul(vis)
      }

      const lit = new TracedShadowLightingPass(mounted.scene, mounted.camera, getShadow)
      lit.setLayers(layersOf(0, SKY_LAYER))
      lit.setMRT(lightingMRT)

      const startIdx = wgslModules().length
      mounted.gpu.advanceFrame()
      const st = RendererUtils.resetRendererState(renderer, undefined as never)
      try {
        prepass.updateBefore({ renderer } as never)
      } finally {
        RendererUtils.restoreRendererState(renderer, st)
      }
      await maskPass.run(renderer)
      const pipe = new RenderPipeline(renderer)
      pipe.outputNode = lit.getTextureNode('output')
      pipe.render()
      await mounted.gpu.settle()
      const audit = classifyWGSL(wgslModules().slice(startIdx))

      // Inspect mask values for size=0 spot light (channel 1, since sun is channel 0)
      const maskData = await readTargetFloat(renderer, maskPass.renderTarget)
      let zeroCount = 0
      let oneCount = 0
      let midCount = 0
      for (let i = 0; i < w * h; i++) {
        const v = maskData[i * 4 + 1]
        if (v < 0.01) zeroCount++
        else if (v > 0.99) oneCount++
        else midCount++
      }

      // Check whether any light's shadow.map was rendered
      let shadowMapsAllocated = 0
      mounted.scene.traverse((o) => {
        const l = o as Light & { shadow?: { map?: unknown } }
        if (l.isLight && l.castShadow && l.shadow?.map) shadowMapsAllocated++
      })

      results.opaqueOnlyAndSize0 = {
        lightsMapped: mapping.slots.map((s) => ({ name: s.light.name || s.light.type, type: s.light.type, tableIndex: s.tableIndex, maskSlot: s.maskSlot })),
        opaqueShadowDepthBindings: audit.opaqueMaterialShadowDepthBindings,
        shadowMapsAllocatedInOpaqueOnlyScene: shadowMapsAllocated,
        size0ChannelStats: { zeroCount, oneCount, midCount, binaryExact: midCount === 0 },
      }
      images['t1_size0_mask'] = floatRgbToPngDataUrl(maskData, w, h, { mode: 'gray' })

      pipe.dispose()
      lit.dispose()
      maskPass.dispose()
      prepass.dispose()
    } finally {
      mounted.dispose()
    }
  }

  // =========================================================================
  // 1B: Fragment vs Compute shadow mask benchmark at 1K and 2K
  // =========================================================================
  const fragVsComp: Record<string, unknown> = {}
  for (const sceneName of ['hard-surface-closeup', 'grounded-objects']) {
    for (const [resLabel, w, h] of [
      ['1k', 1024, 683],
      ['2k', 2048, 1365],
    ] as const) {
      setStatus(`Track 1B: Fragment vs Compute shadow mask on ${sceneName} @ ${resLabel} (${w}x${h})...`)
      const raw = await loadReferenceScene(sceneName)
      raw.render.engine = 'realtime_gi'
      const mounted = await mountScene(raw, { width: w, height: h, engine: 'realtime_gi', initTrace: true, warmProbes: false })
      try {
        const mapping = buildShadowLightMapping(mounted.scene)
        const renderer = mounted.gpu.renderer
        const prepass = pass(mounted.scene, mounted.camera, { samples: 0 })
        prepass.transparent = false
        prepass.setLayers(layersOf(0))
        prepass.setMRT(prepassMRT)
        prepass.getTexture('geomNormal').type = UnsignedByteType

        mounted.gpu.advanceFrame()
        const st = RendererUtils.resetRendererState(renderer, undefined as never)
        try {
          prepass.updateBefore({ renderer } as never)
        } finally {
          RendererUtils.restoreRendererState(renderer, st)
        }
        await mounted.gpu.settle()

        const fragStart = wgslModules().length
        const fragPass = buildShadowMaskPass({
          mode: 'fragment',
          layer: mounted.handle!.reflect,
          tables: mounted.handle!.tables,
          scene: mounted.scene,
          camera: mounted.camera,
          depthTex: prepass.getTextureNode('depth'),
          geomNormalTex: prepass.getTextureNode('geomNormal'),
          normalTex: prepass.getTextureNode('output'),
          slots: mapping.slots,
          width: w,
          height: h,
        })
        const fragTiming = await measureGpuMs(
          mounted.gpu,
          async () => {
            fragPass.sampleSeed.value = (fragPass.sampleSeed.value + 1) >>> 0
            await fragPass.run(renderer)
          },
          { warmup: 3, iters: 12 },
        )
        const fragAudit = classifyWGSL(wgslModules().slice(fragStart))

        const compStart = wgslModules().length
        const compPass = buildShadowMaskPass({
          mode: 'compute',
          layer: mounted.handle!.reflect,
          tables: mounted.handle!.tables,
          scene: mounted.scene,
          camera: mounted.camera,
          depthTex: prepass.getTextureNode('depth'),
          geomNormalTex: prepass.getTextureNode('geomNormal'),
          normalTex: prepass.getTextureNode('output'),
          slots: mapping.slots,
          width: w,
          height: h,
        })
        const compTiming = await measureGpuMs(
          mounted.gpu,
          async () => {
            compPass.sampleSeed.value = (compPass.sampleSeed.value + 1) >>> 0
            await compPass.run(renderer)
          },
          { warmup: 3, iters: 12 },
        )
        const compAudit = classifyWGSL(wgslModules().slice(compStart))

        // Verify pixel-for-pixel agreement at fixed seed = 42 (on 1k)
        let maxAbsDiff = -1
        if (resLabel === '1k') {
          fragPass.sampleSeed.value = 42
          compPass.sampleSeed.value = 42
          await fragPass.run(renderer)
          await compPass.run(renderer)
          await compPass.syncReadbackTarget!(renderer)
          await mounted.gpu.settle()
          const fBuf = await readTargetFloat(renderer, fragPass.renderTarget)
          const cBuf = await readTargetFloat(renderer, compPass.renderTarget)
          maxAbsDiff = 0
          for (let i = 0; i < w * h * 4; i++) {
            const diff = Math.abs(fBuf[i] - cBuf[i])
            if (diff > maxAbsDiff) maxAbsDiff = diff
          }
        }

        fragVsComp[`${sceneName}_${resLabel}`] = {
          lights: mapping.slots.length,
          resolution: `${w}x${h}`,
          fragmentMs: { mean: Number(fragTiming.meanMs.toFixed(2)), p50: Number(fragTiming.p50Ms.toFixed(2)), p95: Number(fragTiming.p95Ms.toFixed(2)) },
          computeMs: { mean: Number(compTiming.meanMs.toFixed(2)), p50: Number(compTiming.p50Ms.toFixed(2)), p95: Number(compTiming.p95Ms.toFixed(2)) },
          fragmentTextures: fragAudit.maxTraceTextures,
          computeTextures: compAudit.maxTraceTextures,
          fragmentStorageBufs: Math.max(0, ...fragAudit.traceModules.map((m) => m.storageBuf)),
          computeStorageBufs: Math.max(0, ...compAudit.traceModules.map((m) => m.storageBuf)),
          seed42MaxAbsDiff: maxAbsDiff >= 0 ? Number(maxAbsDiff.toFixed(6)) : null,
        }

        fragPass.dispose()
        compPass.dispose()
        prepass.dispose()
      } finally {
        mounted.dispose()
      }
    }
  }
  results.fragmentVsCompute = fragVsComp

  // =========================================================================
  // 1D: 64-frame & 16-frame accumulated shadow mask vs 1024-sample unbiased reference
  // =========================================================================
  const refErrorReport: Record<string, unknown> = {}
  for (const sceneName of ['hard-surface-closeup', 'area-studio', 'grounded-objects']) {
    setStatus(`Track 1D: 64f/16f vs 1024-sample visibility reference on ${sceneName}...`)
    const raw = await loadReferenceScene(sceneName)
    raw.render.engine = 'realtime_gi'
    const w = 768
    const h = 512
    const mounted = await mountScene(raw, { width: w, height: h, engine: 'realtime_gi', initTrace: true, warmProbes: false })
    try {
      const mapping = buildShadowLightMapping(mounted.scene)
      const renderer = mounted.gpu.renderer
      const prepass = pass(mounted.scene, mounted.camera, { samples: 0 })
      prepass.transparent = false
      prepass.setLayers(layersOf(0))
      prepass.setMRT(prepassMRT)
      prepass.getTexture('geomNormal').type = UnsignedByteType

      mounted.gpu.advanceFrame()
      const st = RendererUtils.resetRendererState(renderer, undefined as never)
      try {
        prepass.updateBefore({ renderer } as never)
      } finally {
        RendererUtils.restoreRendererState(renderer, st)
      }
      await mounted.gpu.settle()

      // 16 samples/pass x 64 passes = 1024 samples per pixel reference!
      const refPass = buildShadowMaskPass({
        mode: 'fragment',
        layer: mounted.handle!.reflect,
        tables: mounted.handle!.tables,
        scene: mounted.scene,
        camera: mounted.camera,
        depthTex: prepass.getTextureNode('depth'),
        geomNormalTex: prepass.getTextureNode('geomNormal'),
        normalTex: prepass.getTextureNode('output'),
        slots: mapping.slots,
        width: w,
        height: h,
        samplesPerCall: 16,
      })
      const onePass = buildShadowMaskPass({
        mode: 'fragment',
        layer: mounted.handle!.reflect,
        tables: mounted.handle!.tables,
        scene: mounted.scene,
        camera: mounted.camera,
        depthTex: prepass.getTextureNode('depth'),
        geomNormalTex: prepass.getTextureNode('geomNormal'),
        normalTex: prepass.getTextureNode('output'),
        slots: mapping.slots,
        width: w,
        height: h,
        samplesPerCall: 1,
      })

      const nPix = w * h
      const refSum = new Float64Array(nPix * 4)
      for (let p = 0; p < 64; p++) {
        refPass.sampleSeed.value = 10000 + p
        await refPass.run(renderer)
        const buf = await readTargetFloat(renderer, refPass.renderTarget)
        for (let i = 0; i < nPix * 4; i++) refSum[i] += buf[i]
      }
      const refAvg = new Float32Array(nPix * 4)
      for (let i = 0; i < nPix * 4; i++) refAvg[i] = refSum[i] / 64

      const acc16 = new Float64Array(nPix * 4)
      const acc64 = new Float64Array(nPix * 4)
      for (let f = 0; f < 64; f++) {
        onePass.sampleSeed.value = f
        await onePass.run(renderer)
        const buf = await readTargetFloat(renderer, onePass.renderTarget)
        for (let i = 0; i < nPix * 4; i++) {
          acc64[i] += buf[i]
          if (f < 16) acc16[i] += buf[i]
        }
      }
      const avg16 = new Float32Array(nPix * 4)
      const avg64 = new Float32Array(nPix * 4)
      for (let i = 0; i < nPix * 4; i++) {
        avg16[i] = acc16[i] / 16
        avg64[i] = acc64[i] / 64
      }

      const evalAgainstRef = (cand: Float32Array) => {
        const chCount = Math.min(mapping.slots.length, 4)
        let absSum = 0
        let over005 = 0
        let over010 = 0
        let penumbraPixels = 0
        let penumbraAbsSum = 0
        const totalSamples = nPix * chCount
        for (let i = 0; i < nPix; i++) {
          for (let c = 0; c < chCount; c++) {
            const rv = refAvg[i * 4 + c]
            const cv = cand[i * 4 + c]
            const err = Math.abs(cv - rv)
            absSum += err
            if (err > 0.05) over005++
            if (err > 0.1) over010++
            if (rv > 0.02 && rv < 0.98) {
              penumbraPixels++
              penumbraAbsSum += err
            }
          }
        }
        const regions = GI_REGIONS[sceneName] ?? {}
        const roiErrors: Record<string, { meanVisRef: number; meanVisCand: number; meanBias: number; mae: number; over005Pct: number }> = {}
        for (const [rName, roi] of Object.entries(regions)) {
          const x0 = Math.floor(roi[0] * w)
          const y0 = Math.floor(roi[1] * h)
          const x1 = Math.ceil(roi[2] * w)
          const y1 = Math.ceil(roi[3] * h)
          let cnt = 0
          let sRef = 0
          let sCand = 0
          let sAbs = 0
          let o5 = 0
          for (let y = y0; y < y1; y++) {
            for (let x = x0; x < x1; x++) {
              const i = y * w + x
              for (let c = 0; c < chCount; c++) {
                const rv = refAvg[i * 4 + c]
                const cv = cand[i * 4 + c]
                sRef += rv
                sCand += cv
                const e = Math.abs(cv - rv)
                sAbs += e
                if (e > 0.05) o5++
                cnt++
              }
            }
          }
          roiErrors[rName] = {
            meanVisRef: Number((sRef / Math.max(cnt, 1)).toFixed(4)),
            meanVisCand: Number((sCand / Math.max(cnt, 1)).toFixed(4)),
            meanBias: Number(((sCand - sRef) / Math.max(cnt, 1)).toFixed(5)),
            mae: Number((sAbs / Math.max(cnt, 1)).toFixed(5)),
            over005Pct: Number(((o5 / Math.max(cnt, 1)) * 100).toFixed(2)),
          }
        }
        return {
          fullImageMAE: Number((absSum / Math.max(totalSamples, 1)).toFixed(5)),
          over005Pct: Number(((over005 / Math.max(totalSamples, 1)) * 100).toFixed(2)),
          over010Pct: Number(((over010 / Math.max(totalSamples, 1)) * 100).toFixed(2)),
          penumbraSharePct: Number(((penumbraPixels / Math.max(totalSamples, 1)) * 100).toFixed(2)),
          penumbraMAE: Number((penumbraAbsSum / Math.max(penumbraPixels, 1)).toFixed(5)),
          rois: roiErrors,
        }
      }

      refErrorReport[sceneName] = {
        lights: mapping.slots.length,
        f64: evalAgainstRef(avg64),
        f16: evalAgainstRef(avg16),
      }
      if (sceneName === 'hard-surface-closeup') {
        images['t1_hsc_mask_64f'] = floatRgbToPngDataUrl(avg64, w, h, { mode: 'gray' })
        images['t1_hsc_mask_1024ref'] = floatRgbToPngDataUrl(refAvg, w, h, { mode: 'gray' })
        images['t1_hsc_mask_diff8x'] = floatRgbToPngDataUrl(avg64, w, h, { mode: 'diff8x', baseline: refAvg })
      }

      refPass.dispose()
      onePass.dispose()
      prepass.dispose()
    } finally {
      mounted.dispose()
    }
  }
  results.referenceAccuracy = refErrorReport

  // =========================================================================
  // 1E: Tier-2 (proxy-only) self-shadowing comparison on curved geometry
  // =========================================================================
  setStatus('Track 1E: Tier-2 proxy-only self-shadowing vs original geometry...')
  const proxySelfShadow: Record<string, unknown> = {}
  {
    // Test 1: hard-surface-closeup (smooth 64-seg cylinder, bevels, 2.4cm small_gap_contact, 1.6cm thin slab)
    const raw = await loadReferenceScene('hard-surface-closeup')
    raw.render.engine = 'realtime_gi'
    const w = 640
    const h = 427
    const mounted = await mountScene(raw, { width: w, height: h, engine: 'realtime_gi', initTrace: true, warmProbes: false })
    try {
      const mapping = buildShadowLightMapping(mounted.scene)
      const renderer = mounted.gpu.renderer
      const prepass = pass(mounted.scene, mounted.camera, { samples: 0 })
      prepass.transparent = false
      prepass.setLayers(layersOf(0))
      prepass.setMRT(prepassMRT)
      prepass.getTexture('geomNormal').type = UnsignedByteType

      mounted.gpu.advanceFrame()
      const st = RendererUtils.resetRendererState(renderer, undefined as never)
      try {
        prepass.updateBefore({ renderer } as never)
      } finally {
        RendererUtils.restoreRendererState(renderer, st)
      }
      await mounted.gpu.settle()

      const evalLayer = async (layer: TraceLayer, liftMeters: number) => {
        const p = buildShadowMaskPass({
          mode: 'fragment',
          layer,
          tables: mounted.handle!.tables,
          scene: mounted.scene,
          camera: mounted.camera,
          depthTex: prepass.getTextureNode('depth'),
          geomNormalTex: prepass.getTextureNode('geomNormal'),
          normalTex: prepass.getTextureNode('output'),
          slots: mapping.slots,
          width: w,
          height: h,
          liftMeters,
          samplesPerCall: 16,
        })
        const sum = new Float64Array(w * h * 4)
        for (let k = 0; k < 4; k++) {
          p.sampleSeed.value = 500 + k
          await p.run(renderer)
          const buf = await readTargetFloat(renderer, p.renderTarget)
          for (let i = 0; i < sum.length; i++) sum[i] += buf[i]
        }
        p.dispose()
        const out = new Float32Array(w * h * 4)
        for (let i = 0; i < out.length; i++) out[i] = sum[i] / 4
        return out
      }

      const origBuf = await evalLayer(mounted.handle!.reflect, 0)
      const hscProxy: Record<string, unknown> = {}
      for (const lift of [0, 0.003, 0.006, 0.01]) {
        const pBuf = await evalLayer(mounted.handle!.probes, lift)
        const chCount = Math.min(mapping.slots.length, 4)
        let absSum = 0
        let falseDark = 0 // orig > 0.8 && proxy < 0.2 (self-shadow artifact)
        let falseLit = 0 // orig < 0.2 && proxy > 0.8 (detachment / light leak)
        let total = w * h * chCount
        for (let i = 0; i < w * h; i++) {
          for (let c = 0; c < chCount; c++) {
            const ov = origBuf[i * 4 + c]
            const pv = pBuf[i * 4 + c]
            absSum += Math.abs(pv - ov)
            if (ov > 0.8 && pv < 0.2) falseDark++
            if (ov < 0.2 && pv > 0.8) falseLit++
          }
        }
        // Check small_gap_contact ROI specifically
        const roi = GI_REGIONS['hard-surface-closeup'].small_gap_contact
        const x0 = Math.floor(roi[0] * w), y0 = Math.floor(roi[1] * h), x1 = Math.ceil(roi[2] * w), y1 = Math.ceil(roi[3] * h)
        let gapOrig = 0, gapProxy = 0, gapN = 0
        for (let y = y0; y < y1; y++) {
          for (let x = x0; x < x1; x++) {
            const i = y * w + x
            for (let c = 0; c < chCount; c++) {
              gapOrig += origBuf[i * 4 + c]
              gapProxy += pBuf[i * 4 + c]
              gapN++
            }
          }
        }
        hscProxy[`lift_${lift === 0 ? 'default_1mm' : `${Math.round(lift * 1000)}mm`}`] = {
          maeVsOrig: Number((absSum / total).toFixed(5)),
          falseSelfShadowPct: Number(((falseDark / total) * 100).toFixed(3)),
          falseLightLeakPct: Number(((falseLit / total) * 100).toFixed(3)),
          smallGapOrigVis: Number((gapOrig / Math.max(gapN, 1)).toFixed(4)),
          smallGapProxyVis: Number((gapProxy / Math.max(gapN, 1)).toFixed(4)),
        }
      }
      proxySelfShadow.hardSurfaceCloseup = hscProxy
      prepass.dispose()
    } finally {
      mounted.dispose()
    }

    // Test 2: High-curvature displaced sphere + torus knot from scene-stress generator (simplified significantly at ε = 3mm!)
    setStatus('Track 1E: Tier-2 proxy self-shadowing on high-curvature scene-stress meshes...')
    const rawStress = await loadReferenceScene('cornell')
    rawStress.render.engine = 'realtime_gi'
    rawStress.objects = rawStress.objects.filter((o) => o.id === 'sobj_ground' || o.kind === 'camera')
    rawStress.environment.sky = { kind: 'procedural', elevation_deg: 35, azimuth_deg: 120, turbidity: 3 }
    const mountedStress = await mountScene(rawStress, { width: 640, height: 427, engine: 'realtime_gi', initTrace: false, warmProbes: false })
    try {
      // Generate 2 curved stress geometries (blob-00 & knot-15, ~300k tris each, strongly simplified at ε=3mm!)
      const pickIds = ['blob-00', 'knot-15']
      const gen = generateStress(stressSpec, { only: pickIds })
      const addedMeshes: Mesh[] = []
      const { makeMaterial } = await import('../../../src/creative-scene/materials/instances.ts')
      const { catalogMaterial } = await import('../../../src/creative-scene/materials/resolve.ts')

      const mat = makeMaterial(catalogMaterial('principled@1', { color: '#d8d4cc', roughness: 0.6, metalness: 0 })!, false)
      gen.geometries.forEach((g: { id: string; positions: Float32Array; normals: Float32Array; indices: Uint32Array }, idx: number) => {
        const bg = new THREE.BufferGeometry()
        bg.setAttribute('position', new THREE.BufferAttribute(g.positions, 3))
        bg.setAttribute('normal', new THREE.BufferAttribute(g.normals, 3))
        bg.setIndex(new THREE.BufferAttribute(g.indices, 1))
        bg.userData.traceKey = `spike_stress_${g.id}`
        const m = new THREE.Mesh(bg, mat)
        m.userData.objectID = `sobj_stress_mesh_${idx}`
        m.position.set(idx === 0 ? -0.9 : 0.9, 0, 1.1) // view space Z up
        m.scale.setScalar(1.3)
        m.castShadow = true
        m.receiveShadow = true
        mountedStress.scene.add(m)
        addedMeshes.push(m)
      })
      // Point camera directly at the two curved stress meshes
      mountedStress.camera.position.set(0, -3.8, 1.4)
      mountedStress.camera.lookAt(0, 0, 1.0)
      mountedStress.camera.updateMatrixWorld(true)
      mountedStress.scene.updateMatrixWorld(true)

      const base = new TraceBase(mountedStress.gpu, mountedStress.scene, { incremental: false })
      await base.ready(60_000)
      base.sync()
      const handle = base.handle()!
      const mapping = buildShadowLightMapping(mountedStress.scene)
      const renderer = mountedStress.gpu.renderer
      const w = 640, h = 427
      const prepass = pass(mountedStress.scene, mountedStress.camera, { samples: 0 })
      prepass.transparent = false
      prepass.setLayers(layersOf(0))
      prepass.setMRT(prepassMRT)
      prepass.getTexture('geomNormal').type = UnsignedByteType

      mountedStress.gpu.advanceFrame()
      const st = RendererUtils.resetRendererState(renderer, undefined as never)
      try {
        prepass.updateBefore({ renderer } as never)
      } finally {
        RendererUtils.restoreRendererState(renderer, st)
      }
      await mountedStress.gpu.settle()

      const evalCurved = async (layer: TraceLayer, liftMeters: number) => {
        const p = buildShadowMaskPass({
          mode: 'fragment',
          layer,
          tables: handle.tables,
          scene: mountedStress.scene,
          camera: mountedStress.camera,
          depthTex: prepass.getTextureNode('depth'),
          geomNormalTex: prepass.getTextureNode('geomNormal'),
          normalTex: prepass.getTextureNode('output'),
          slots: mapping.slots,
          width: w,
          height: h,
          liftMeters,
          samplesPerCall: 16,
        })
        p.sampleSeed.value = 777
        await p.run(renderer)
        const buf = await readTargetFloat(renderer, p.renderTarget)
        p.dispose()
        return buf
      }

      const origBuf = await evalCurved(handle.reflect, 0)
      const stressProxy: Record<string, unknown> = {}
      for (const lift of [0, 0.003, 0.006, 0.01, 0.015]) {
        const pBuf = await evalCurved(handle.probes, lift)
        let absSum = 0, falseDark = 0, falseLit = 0
        for (let i = 0; i < w * h; i++) {
          const ov = origBuf[i * 4]
          const pv = pBuf[i * 4]
          absSum += Math.abs(pv - ov)
          if (ov > 0.8 && pv < 0.2) falseDark++
          if (ov < 0.2 && pv > 0.8) falseLit++
        }
        stressProxy[`lift_${lift === 0 ? 'default_1mm' : `${Math.round(lift * 1000)}mm`}`] = {
          maeVsOrig: Number((absSum / (w * h)).toFixed(5)),
          falseSelfShadowPct: Number(((falseDark / (w * h)) * 100).toFixed(3)),
          falseLightLeakPct: Number(((falseLit / (w * h)) * 100).toFixed(3)),
        }
        if (lift === 0) images['t1_stress_proxy_1mm'] = floatRgbToPngDataUrl(pBuf, w, h, { mode: 'gray' })
        if (lift === 0.006) images['t1_stress_proxy_6mm'] = floatRgbToPngDataUrl(pBuf, w, h, { mode: 'gray' })
      }
      images['t1_stress_orig'] = floatRgbToPngDataUrl(origBuf, w, h, { mode: 'gray' })
      proxySelfShadow.curvedStressMeshes = stressProxy

      prepass.dispose()
      base.dispose()
      for (const m of addedMeshes) {
        mountedStress.scene.remove(m)
        m.geometry.dispose()
      }
      mat.dispose()
    } finally {
      mountedStress.dispose()
    }
  }
  results.tier2ProxySelfShadow = proxySelfShadow

  setStatus('Track 1 DONE.')
  return { track: 1, results, images }
}

/** Focused Track 1 supplement: exact glass vs 3-map+clip WGSL audit, real blob-00/knot-15 Tier-2 proxy self-shadow, CSM far-boundary bypass & smooth-normal terminator check. */
export async function runTrack1Fixups() {
  setStatus('Track 1 Fixups: WGSL glass/3-map breakdown, blob-00/knot-15 proxy self-shadow & CSM far bypass...')
  installGISplit()
  const results: Record<string, unknown> = {}
  const images: Record<string, string> = {}

  // 1. Exact per-material WGSL breakdown on sun_plus_4 & eight_single (checking glass vs opaque 3-map+clip)
  const wgslBreakdown: Record<string, unknown> = {}
  for (const combo of ['sun_plus_4', 'eight_single'] as const) {
    const raw = await buildFullBudgetShadowScene(combo)
    const mounted = await mountScene(raw, { width: 640, height: 427, engine: 'realtime_gi', initTrace: true, warmProbes: false })
    const injected = injectThreeMapClipMaterial(mounted.scene)
    const errors: string[] = []
    const unsubErr = mounted.gpu.onError((msg) => errors.push(msg))
    try {
      const mapping = buildShadowLightMapping(mounted.scene)
      const renderer = mounted.gpu.renderer
      const w = 640, h = 427
      const prepass = pass(mounted.scene, mounted.camera, { samples: 0 })
      prepass.transparent = false
      prepass.setLayers(layersOf(0))
      prepass.setMRT(prepassMRT)
      prepass.getTexture('geomNormal').type = UnsignedByteType

      const maskPass = buildShadowMaskPass({
        mode: 'fragment',
        layer: mounted.handle!.reflect,
        tables: mounted.handle!.tables,
        scene: mounted.scene,
        camera: mounted.camera,
        depthTex: prepass.getTextureNode('depth'),
        geomNormalTex: prepass.getTextureNode('geomNormal'),
        normalTex: prepass.getTextureNode('output'),
        slots: mapping.slots,
        width: w,
        height: h,
      })

      const maskTexNodes = maskPass.textures.map((t) => texture(t))
      const getShadow = (lightNode: N, builder: NodeBuilder) => {
        const mat = builder.material as { transparent?: boolean; transmission?: number }
        if (mat?.transparent || (mat?.transmission ?? 0) > 0) return lightNode.shadowColorNode
        const slot = mapping.byLight.get(lightNode.light as Light)
        if (!slot) return lightNode.shadowColorNode
        const texNode = maskTexNodes[slot.texIndex]
        const sizeI = ivec2(texNode.size()).toConst()
        const coord = clamp(ivec2(floor(screenCoordinate.xy)), ivec2(0), sizeI.sub(ivec2(1)).max(ivec2(0))).toConst()
        const mv = texNode.load(coord)
        const vis = slot.channel === 0 ? mv.r : slot.channel === 1 ? mv.g : slot.channel === 2 ? mv.b : mv.a
        return lightNode.baseColorNode.mul(vis)
      }

      const lit = new TracedShadowLightingPass(mounted.scene, mounted.camera, getShadow)
      lit.setLayers(layersOf(0, SKY_LAYER))
      lit.setMRT(lightingMRT)

      const startIdx = wgslModules().length
      mounted.gpu.advanceFrame()
      const st = RendererUtils.resetRendererState(renderer, undefined as never)
      try {
        prepass.updateBefore({ renderer } as never)
      } finally {
        RendererUtils.restoreRendererState(renderer, st)
      }
      await maskPass.run(renderer)
      const pipe = new RenderPipeline(renderer)
      pipe.outputNode = lit.getTextureNode('output')
      pipe.render()
      await mounted.gpu.settle()

      const mods = wgslModules()
        .slice(startIdx)
        .filter((m) => m.stage === 'fragment')
        .map((m) => ({
          label: m.label,
          totalTex: m.totalTex,
          sampledTex: m.sampledTex,
          depthTex: m.depthTex,
          storageBuf: m.storageBuf,
          hasGIAmbient: m.code.includes('GIAmbient'),
          hasAlphaDiscard: m.code.includes('discard'),
          hasShadowCompare: m.code.includes('textureSampleCompare') || m.depthTex > 0,
          hasMaskLoad: m.code.includes('textureLoad'),
        }))
      wgslBreakdown[combo] = { gpuErrors: errors, fragmentShaders: mods }

      pipe.dispose()
      lit.dispose()
      maskPass.dispose()
      prepass.dispose()
    } finally {
      unsubErr()
      injected.dispose()
      mounted.dispose()
    }
  }
  results.wgslBreakdown = wgslBreakdown

  // 2. Real curved stress meshes (blob-00 & knot-15, ~600k tris simplified to ε=3mm proxy!)
  setStatus('Track 1 Fixups: Testing blob-00 + knot-15 Tier-2 proxy self-shadowing...')
  {
    const rawStress = await loadReferenceScene('cornell')
    rawStress.render.engine = 'realtime_gi'
    rawStress.objects = rawStress.objects.filter((o) => o.id === 'sobj_ground' || o.kind === 'camera')
    rawStress.environment.sky = { kind: 'procedural', elevation_deg: 35, azimuth_deg: 120, turbidity: 3 }
    const mountedStress = await mountScene(rawStress, { width: 640, height: 427, engine: 'realtime_gi', initTrace: false, warmProbes: false })
    try {
      const gen = generateStress(stressSpec, { only: ['blob-00', 'knot-15'] })
      const { makeMaterial } = await import('../../../src/creative-scene/materials/instances.ts')
      const { catalogMaterial } = await import('../../../src/creative-scene/materials/resolve.ts')
      const mat = makeMaterial(catalogMaterial('principled@1', { color: '#d8d4cc', roughness: 0.6, metalness: 0 })!, false)
      const addedMeshes: Mesh[] = []
      const triCounts: Record<string, number> = {}
      gen.geometries.forEach((g: { id: string; positions: Float32Array; normals: Float32Array; indices: Uint32Array }, idx: number) => {
        const bg = new THREE.BufferGeometry()
        bg.setAttribute('position', new THREE.BufferAttribute(g.positions, 3))
        bg.setAttribute('normal', new THREE.BufferAttribute(g.normals, 3))
        bg.setIndex(new THREE.BufferAttribute(g.indices, 1))
        bg.userData.traceKey = `spike_stress_${g.id}`
        triCounts[g.id] = g.indices.length / 3
        const m = new THREE.Mesh(bg, mat)
        m.userData.objectID = `sobj_stress_mesh_${idx}`
        m.position.set(idx === 0 ? -0.65 : 0.65, 0, 0.35)
        m.scale.setScalar(1.4)
        m.castShadow = true
        m.receiveShadow = true
        mountedStress.scene.add(m)
        addedMeshes.push(m)
      })
      mountedStress.camera.position.set(0, -2.5, 1.0)
      mountedStress.camera.lookAt(0, 0, 0.7)
      mountedStress.camera.updateMatrixWorld(true)
      mountedStress.scene.updateMatrixWorld(true)

      const base = new TraceBase(mountedStress.gpu, mountedStress.scene, { incremental: false })
      await base.ready(60_000)
      base.sync()
      const handle = base.handle()!
      const mapping = buildShadowLightMapping(mountedStress.scene)
      const renderer = mountedStress.gpu.renderer
      const w = 640, h = 427
      const prepass = pass(mountedStress.scene, mountedStress.camera, { samples: 0 })
      prepass.transparent = false
      prepass.setLayers(layersOf(0))
      prepass.setMRT(prepassMRT)
      prepass.getTexture('geomNormal').type = UnsignedByteType

      mountedStress.gpu.advanceFrame()
      const st = RendererUtils.resetRendererState(renderer, undefined as never)
      try {
        prepass.updateBefore({ renderer } as never)
      } finally {
        RendererUtils.restoreRendererState(renderer, st)
      }
      await mountedStress.gpu.settle()

      const evalCurved = async (layer: TraceLayer, liftMeters: number) => {
        const p = buildShadowMaskPass({
          mode: 'fragment',
          layer,
          tables: handle.tables,
          scene: mountedStress.scene,
          camera: mountedStress.camera,
          depthTex: prepass.getTextureNode('depth'),
          geomNormalTex: prepass.getTextureNode('geomNormal'),
          normalTex: prepass.getTextureNode('output'),
          slots: mapping.slots,
          width: w,
          height: h,
          liftMeters,
          samplesPerCall: 16,
        })
        p.sampleSeed.value = 777
        await p.run(renderer)
        const buf = await readTargetFloat(renderer, p.renderTarget)
        p.dispose()
        return buf
      }

      const origBuf = await evalCurved(handle.reflect, 0)
      const stressProxy: Record<string, unknown> = { origTriangles: triCounts }
      for (const lift of [0, 0.003, 0.006, 0.01, 0.015]) {
        const pBuf = await evalCurved(handle.probes, lift)
        let absSum = 0, falseDark = 0, falseLit = 0
        for (let i = 0; i < w * h; i++) {
          const ov = origBuf[i * 4]
          const pv = pBuf[i * 4]
          absSum += Math.abs(pv - ov)
          if (ov > 0.8 && pv < 0.2) falseDark++
          if (ov < 0.2 && pv > 0.8) falseLit++
        }
        stressProxy[`lift_${lift === 0 ? 'default_1mm' : `${Math.round(lift * 1000)}mm`}`] = {
          maeVsOrig: Number((absSum / (w * h)).toFixed(5)),
          falseSelfShadowPct: Number(((falseDark / (w * h)) * 100).toFixed(3)),
          falseLightLeakPct: Number(((falseLit / (w * h)) * 100).toFixed(3)),
        }
        if (lift === 0) images['t1_stress_proxy_1mm'] = floatRgbToPngDataUrl(pBuf, w, h, { mode: 'gray' })
        if (lift === 0.006) images['t1_stress_proxy_6mm'] = floatRgbToPngDataUrl(pBuf, w, h, { mode: 'gray' })
        if (lift === 0.01) images['t1_stress_proxy_10mm'] = floatRgbToPngDataUrl(pBuf, w, h, { mode: 'gray' })
      }
      images['t1_stress_orig'] = floatRgbToPngDataUrl(origBuf, w, h, { mode: 'gray' })
      results.curvedStressProxy = stressProxy

      prepass.dispose()
      base.dispose()
      for (const m of addedMeshes) {
        mountedStress.scene.remove(m)
        m.geometry.dispose()
      }
      mat.dispose()
    } finally {
      mountedStress.dispose()
    }
  }

  // 3. CSM far-boundary bypass check: place a tall occluder + receiver 85m away from camera (outside CSM frustum!)
  setStatus('Track 1 Fixups: Testing CSM far-boundary (85m) bypass...')
  {
    const raw = await loadReferenceScene('grounded-objects')
    raw.render.engine = 'realtime_gi'
    raw.objects = raw.objects.filter((o) => o.id === 'sobj_ground' || o.kind === 'camera')
    raw.environment.sky = { kind: 'procedural', elevation_deg: 25, azimuth_deg: 135, turbidity: 3 }
    raw.objects.push(
      {
        id: 'sobj_farfloor0000000000000',
        kind: 'primitive',
        name: 'far_floor',
        parent_id: null,
        order: 10,
        transform: { position: [0, 0.02, -85], rotation: [0, 0, 0, 1], scale: [1, 1, 1] },
        visible: true,
        locked: false,
        primitive: { builtin: 'box@1', params: { width: 30, height: 0.04, depth: 30 } },
        material_slots: { main: { preset: 'principled@1', params: { color: '#dcdcd8', roughness: 0.9, metalness: 0 } } },
      } as Scene['objects'][number],
      {
        id: 'sobj_farwall00000000000000',
        kind: 'primitive',
        name: 'far_pillar',
        parent_id: null,
        order: 11,
        transform: { position: [0, 3.0, -85], rotation: [0, 0, 0, 1], scale: [1, 1, 1] },
        visible: true,
        locked: false,
        primitive: { builtin: 'box@1', params: { width: 4.0, height: 6.0, depth: 4.0 } },
        material_slots: { main: { preset: 'principled@1', params: { color: '#776655', roughness: 0.8, metalness: 0 } } },
      } as Scene['objects'][number],
    )
    const mounted = await mountScene(raw, { width: 512, height: 341, engine: 'realtime_gi', initTrace: true, warmProbes: false })
    try {
      // Camera at origin looking toward (0, +85, 2) in view space (doc -Z => view +Y!)
      mounted.camera.position.set(0, 0, 14)
      mounted.camera.lookAt(0, 85, 1)
      mounted.camera.fov = 20
      mounted.camera.updateProjectionMatrix()
      mounted.camera.updateMatrixWorld(true)
      const mapping = buildShadowLightMapping(mounted.scene)
      const renderer = mounted.gpu.renderer
      const w = 512, h = 341
      const prepass = pass(mounted.scene, mounted.camera, { samples: 0 })
      prepass.transparent = false
      prepass.setLayers(layersOf(0))
      prepass.setMRT(prepassMRT)
      prepass.getTexture('geomNormal').type = UnsignedByteType

      mounted.gpu.advanceFrame()
      const st = RendererUtils.resetRendererState(renderer, undefined as never)
      try {
        prepass.updateBefore({ renderer } as never)
      } finally {
        RendererUtils.restoreRendererState(renderer, st)
      }
      const maskPass = buildShadowMaskPass({
        mode: 'fragment',
        layer: mounted.handle!.reflect,
        tables: mounted.handle!.tables,
        scene: mounted.scene,
        camera: mounted.camera,
        depthTex: prepass.getTextureNode('depth'),
        geomNormalTex: prepass.getTextureNode('geomNormal'),
        normalTex: prepass.getTextureNode('output'),
        slots: mapping.slots,
        width: w,
        height: h,
        samplesPerCall: 8,
      })
      maskPass.sampleSeed.value = 1
      await maskPass.run(renderer)
      const maskBuf = await readTargetFloat(renderer, maskPass.renderTarget)
      let shadowedPixels = 0
      let litPixels = 0
      for (let i = 0; i < w * h; i++) {
        const v = maskBuf[i * 4]
        if (v < 0.5) shadowedPixels++
        else litPixels++
      }
      results.csmFarBoundary85m = {
        shadowedPixelsAt85m: shadowedPixels,
        litPixelsAt85m: litPixels,
        castShadowBeyondCSM: shadowedPixels > 1000,
      }
      images['t1_csm_far_85m_mask'] = floatRgbToPngDataUrl(maskBuf, w, h, { mode: 'gray' })
      maskPass.dispose()
      prepass.dispose()
    } finally {
      mounted.dispose()
    }
  }

  setStatus('Track 1 Fixups DONE.')
  return { track: '1Fixups', results, images }
}
