import * as THREE from 'three'
import { FloatType, HalfFloatType, Layers, Matrix4, NearestFilter, NoBlending, RGBAFormat, SRGBColorSpace, UnsignedByteType, Vector3, type Camera, type Light, type PerspectiveCamera, type Scene as ThreeScene, type Texture } from 'three'
import * as tsl from 'three/tsl'
import { NodeMaterial, PassNode, QuadMesh, RenderPipeline, RenderTarget, RendererUtils, type NodeBuilder, type WebGPURenderer } from 'three/webgpu'
import { isSurfaceDepth } from '../../../src/creative-scene/render/depth.ts'
import { giAmbient, giBase, giEnvSpec, GILightingPass, installGISplit, splitContext } from '../../../src/creative-scene/render/giSplit.ts'
import { gpuTestHooks } from '../../../src/creative-scene/render/gpu.ts'
import { withExportJitter } from '../../../src/creative-scene/render/jitter.ts'
import type { PassContext } from '../../../src/creative-scene/render/passContext.ts'
import { AMBIENT_FILL } from '../../../src/creative-scene/render/probes/cascade.ts'
import { probeIrradiance, type ProbeNodes } from '../../../src/creative-scene/render/probes/lookup.ts'
import { composite, realtimeGI } from '../../../src/creative-scene/render/realtimeGI.ts'
import { AccumulateNode, ASIDE_LAYER, SKY_LAYER } from '../../../src/creative-scene/render/sceneRenderer.ts'
import { hitShading, pcg } from '../../../src/creative-scene/render/trace/hit.ts'
import type { TraceLayer } from '../../../src/creative-scene/render/trace/layer.ts'
import { finishAerial, prepareAerial } from '../../../src/creative-scene/world/atmosphere/aerial.ts'
import { finishVolumes, prepareVolumes } from '../../../src/creative-scene/render/volumes/state.ts'
import {
  GI_REGIONS,
  classifyWGSL,
  flatRegionNoise,
  floatRgbToPngDataUrl,
  loadReferenceScene,
  lumaOf,
  measureGpuMs,
  mountScene,
  readTargetFloat,
  setStatus,
  wgslModules,
  type MountedScene,
} from '../common.ts'
import { buildShadowLightMapping, cosineHemisphere, createTracedOps, randPair, type ShadowLightSlot } from '../traceProto.ts'

/* eslint-disable @typescript-eslint/no-explicit-any */
type N = any
const T = tsl as unknown as Record<string, (...a: N[]) => N>
const {
  Fn,
  If,
  clamp,
  context,
  dot,
  float,
  floor,
  getViewPosition,
  ivec2,
  length,
  max,
  min,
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
  screenUV,
  select,
  step,
  struct,
  texture,
  uint,
  uniform,
  unpackRGBToNormal,
  uv,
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

function totalLivePrograms(): number {
  let n = 0
  for (const g of gpuTestHooks.live) n += g.programs
  return n
}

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

/** Builds a Fragment MRT shadow-mask pass (1 spp per frame) using Track 1's recommended 3 mm lift & shading-normal early-out. */
function createShadowMaskPass(opts: {
  layer: TraceLayer
  tables: NonNullable<MountedScene['handle']>['tables']
  scene: ThreeScene
  camera: PerspectiveCamera
  depthTex: N
  normalTex: N
  geomNormalTex: N
  slots: ShadowLightSlot[]
  width: number
  height: number
}) {
  const { layer, tables, scene, camera, depthTex, normalTex, geomNormalTex, slots, width, height } = opts
  const ops = createTracedOps(layer, tables, scene)
  const projectionInverse = uniform(new Matrix4()).onRenderUpdate(() => camera.projectionMatrixInverse)
  const cameraWorld = uniform(new Matrix4()).onRenderUpdate(() => camera.matrixWorld)
  const sampleSeed = uniform(0, 'uint')
  const maskCount = slots.length <= 4 ? 1 : 2

  const evalMask = (coordI: N, sizeI: N) => {
    const sizeF = vec2(sizeI).max(vec2(1)).toConst()
    const maxC = sizeI.sub(ivec2(1)).max(ivec2(0)).toConst()
    const cClamped = clamp(coordI, ivec2(0), maxC).toConst()
    const centerUV = vec2(cClamped).add(0.5).div(sizeF).toConst()

    const dSizeI = ivec2(depthTex.size()).toConst()
    const dCoord = clamp(ivec2(floor(centerUV.mul(vec2(dSizeI)))), ivec2(0), dSizeI.sub(ivec2(1)).max(ivec2(0))).toConst()
    const d = depthTex.load(dCoord).r.toConst()
    const depthUV = vec2(dCoord).add(0.5).div(vec2(dSizeI).max(vec2(1))).toConst()

    const nSizeI = ivec2(normalTex.size()).toConst()
    const nCoord = clamp(ivec2(floor(depthUV.mul(vec2(nSizeI)))), ivec2(0), nSizeI.sub(ivec2(1)).max(ivec2(0))).toConst()
    const gSizeI = ivec2(geomNormalTex.size()).toConst()
    const gCoord = clamp(ivec2(floor(depthUV.mul(vec2(gSizeI)))), ivec2(0), gSizeI.sub(ivec2(1)).max(ivec2(0))).toConst()

    const nView = unpackRGBToNormal(normalTex.load(nCoord).rgb).toVar()
    const nWorldRaw = cameraWorld.mul(vec4(nView, 0)).xyz.toVar()
    const nShad = mix(vec3(0, 1, 0), nWorldRaw.div(max(length(nWorldRaw), float(1e-6))), step(float(1e-6), length(nWorldRaw))).toVar()

    const gView = unpackRGBToNormal(geomNormalTex.load(gCoord).rgb).toVar()
    const gWorldRaw = cameraWorld.mul(vec4(gView, 0)).xyz.toVar()
    const gLen = length(gWorldRaw).toVar()
    const nGeom = mix(nShad, gWorldRaw.div(max(gLen, float(1e-6))), step(float(0.05), length(gView)).mul(step(float(1e-6), gLen))).toVar()

    const P = cameraWorld.mul(vec4(getViewPosition(depthUV, d, projectionInverse), 1)).xyz.toVar()
    const lift = max(float(3e-3), length(P).mul(1e-5))
    const lifted = P.add(nGeom.mul(lift)).toVar()

    const m0 = vec4(1, 1, 1, 1).toVar()
    const m1 = vec4(1, 1, 1, 1).toVar()
    const pixId = uint(cClamped.x).add(uint(cClamped.y).mul(uint(width))).toVar()
    const baseSeed = pcg(pixId.bitXor(pcg(sampleSeed.mul(uint(0x9e3779b9)).add(uint(0x85ebca6b))))).toVar()

    If(isSurfaceDepth(d), () => {
      const ch = Array.from({ length: 8 }, () => float(1).toVar())
      for (const s of slots) {
        const [u1, u2] = randPair(baseSeed, uint(s.maskSlot + 1))
        ch[s.maskSlot].assign(ops.traceLightVisibility(s.tableIndex, P, nShad, lifted, u1, u2))
      }
      m0.assign(vec4(ch[0], ch[1], ch[2], ch[3]))
      if (maskCount === 2) m1.assign(vec4(ch[4], ch[5], ch[6], ch[7]))
    })
    return { m0, m1 }
  }

  const rt = new RenderTarget(width, height, { count: maskCount, type: HalfFloatType, format: RGBAFormat, depthBuffer: false, minFilter: NearestFilter, magFilter: NearestFilter })
  const mat = new NodeMaterial()
  mat.name = 'Spike_VP_ShadowMask'
  mat.fog = false
  mat.blending = NoBlending
  if (maskCount === 2) {
    const MaskPair = (struct as unknown as (f: Record<string, string>) => N)({ m0: 'vec4', m1: 'vec4' })
    const p = Fn(() => {
      const { m0, m1 } = evalMask(ivec2(floor(screenCoordinate.xy)).toConst(), ivec2(width, height))
      return MaskPair(m0, m1)
    })()
    mat.fragmentNode = outputStruct(p.get('m0'), p.get('m1'))
  } else {
    mat.fragmentNode = Fn(() => evalMask(ivec2(floor(screenCoordinate.xy)).toConst(), ivec2(width, height)).m0)()
  }
  const quad = new QuadMesh(mat)
  return {
    sampleSeed,
    textures: (maskCount === 2 ? [rt.textures[0], rt.textures[1]] : [rt.textures[0]]) as Texture[],
    renderTarget: rt,
    run(renderer: WebGPURenderer) {
      const st = RendererUtils.resetRendererState(renderer, undefined as never)
      try {
        renderer.setMRT(null)
        renderer.setRenderTarget(rt)
        quad.render(renderer)
      } finally {
        RendererUtils.restoreRendererState(renderer, st)
      }
    },
    dispose() {
      rt.dispose()
      mat.dispose()
    },
  }
}

/** Builds a Fragment Final Gather pass (K=1) for refining or half-res motion evaluation. */
function createFGPass(opts: {
  layer: TraceLayer
  tables: NonNullable<MountedScene['handle']>['tables']
  scene: ThreeScene
  camera: PerspectiveCamera
  probes: ProbeNodes
  depthTex: N
  normalTex: N
  geomNormalTex: N
  width: number
  height: number
  maxDistance?: number
}) {
  const { layer, tables, scene, camera, probes, depthTex, normalTex, geomNormalTex, width, height } = opts
  const maxDistance = opts.maxDistance ?? 0
  const ops = createTracedOps(layer, tables, scene)
  const shadingEnv = hitShading(layer, tables, scene)
  const projectionInverse = uniform(new Matrix4()).onRenderUpdate(() => camera.projectionMatrixInverse)
  const cameraWorld = uniform(new Matrix4()).onRenderUpdate(() => camera.matrixWorld)
  const eyeVec = new Vector3()
  const eyeUniform = uniform(new Vector3()).onRenderUpdate(() => eyeVec.setFromMatrixPosition(camera.matrixWorld))
  const frameSeed = uniform(0, 'uint')
  const fill = float(AMBIENT_FILL)

  const fromProbes = (P: N, nGeom: N, qDir: N, V: N) => {
    const { pre, coverage } = probeIrradiance(probes, P, nGeom, qDir, V)
    return pre.add(shadingEnv.environmentIrradiance(qDir).mul(float(1).sub(coverage)))
  }

  const rt = new RenderTarget(width, height, { type: FloatType, format: RGBAFormat, depthBuffer: false, minFilter: NearestFilter, magFilter: NearestFilter })
  const mat = new NodeMaterial()
  mat.name = `Spike_VP_FG_${width}x${height}`
  mat.fog = false
  mat.blending = NoBlending
  mat.fragmentNode = Fn(() => {
    const cClamped = clamp(ivec2(floor(screenCoordinate.xy)), ivec2(0), ivec2(width - 1, height - 1)).toConst()
    const centerUV = vec2(cClamped).add(0.5).div(vec2(width, height)).toConst()
    const dSizeI = ivec2(depthTex.size()).toConst()
    const dCoord = clamp(ivec2(floor(centerUV.mul(vec2(dSizeI)))), ivec2(0), dSizeI.sub(ivec2(1)).max(ivec2(0))).toConst()
    const d = depthTex.load(dCoord).r.toConst()
    const depthUV = vec2(dCoord).add(0.5).div(vec2(dSizeI).max(vec2(1))).toConst()

    const nSizeI = ivec2(normalTex.size()).toConst()
    const nCoord = clamp(ivec2(floor(depthUV.mul(vec2(nSizeI)))), ivec2(0), nSizeI.sub(ivec2(1)).max(ivec2(0))).toConst()
    const gSizeI = ivec2(geomNormalTex.size()).toConst()
    const gCoord = clamp(ivec2(floor(depthUV.mul(vec2(gSizeI)))), ivec2(0), gSizeI.sub(ivec2(1)).max(ivec2(0))).toConst()

    const nView = unpackRGBToNormal(normalTex.load(nCoord).rgb).toVar()
    const nWorldRaw = cameraWorld.mul(vec4(nView, 0)).xyz.toVar()
    const n = mix(vec3(0, 1, 0), nWorldRaw.div(max(length(nWorldRaw), float(1e-6))), step(float(1e-6), length(nWorldRaw))).toVar()
    const gView = unpackRGBToNormal(geomNormalTex.load(gCoord).rgb).toVar()
    const gWorldRaw = cameraWorld.mul(vec4(gView, 0)).xyz.toVar()
    const gLen = length(gWorldRaw).toVar()
    const nGeom = mix(n, gWorldRaw.div(max(gLen, float(1e-6))), step(float(0.05), length(gView)).mul(step(float(1e-6), gLen))).toVar()

    const P = cameraWorld.mul(vec4(getViewPosition(depthUV, d, projectionInverse), 1)).xyz.toVar()
    const toEye = eyeUniform.sub(P).toVar()
    const V = mix(n, toEye.div(max(length(toEye), float(1e-6))), step(float(1e-6), length(toEye))).toVar()
    const lifted = P.add(nGeom.mul(max(float(1e-3), length(P).mul(1e-5)))).toVar()

    const outE = vec3(0).toVar()
    const pixId = uint(cClamped.x).add(uint(cClamped.y).mul(uint(width))).toVar()
    const raySeed = pcg(pixId.bitXor(pcg(frameSeed.mul(uint(0x9e3779b9)).add(uint(0x85ebca6b))))).toVar()

    If(isSurfaceDepth(d), () => {
      const dir = cosineHemisphere(n, raySeed).toVar()
      dir.assign(select(dot(dir, nGeom).lessThan(1e-3), cosineHemisphere(nGeom, pcg(raySeed)), dir))
      const g = ops.gatherOne(lifted, dir, nGeom, n, V, raySeed, {
        maxDistance,
        envMip: 0.5,
        indirect: fromProbes,
        cutoffFallback: fromProbes,
        fill,
        bounce2ViewMode: 'hitNormal',
      })
      outE.assign(g.L.mul(Math.PI))
    })
    return vec4(outE, 1)
  })()
  const quad = new QuadMesh(mat)
  return {
    frameSeed,
    texture: rt.texture,
    renderTarget: rt,
    run(renderer: WebGPURenderer) {
      ops.update()
      shadingEnv.update()
      const st = RendererUtils.resetRendererState(renderer, undefined as never)
      try {
        renderer.setMRT(null)
        renderer.setRenderTarget(rt)
        quad.render(renderer)
      } finally {
        RendererUtils.restoreRendererState(renderer, st)
      }
    },
    dispose() {
      rt.dispose()
      mat.dispose()
    },
  }
}

/** Builds a self-contained refining pipeline (prepass + traced shadow mask + TracedShadowLightingPass + FG + composite + AccumulateNode). */
function createRefiningPipeline(mounted: MountedScene, physW: number, physH: number, opts: { useFG?: boolean; maskW?: number; maskH?: number } = {}) {
  const { scene, camera, handle, probes } = mounted
  const maskW = opts.maskW ?? physW
  const maskH = opts.maskH ?? physH
  const useFG = opts.useFG !== false

  const prepass = pass(scene, camera, { samples: 0 })
  prepass.transparent = false
  prepass.setLayers(layersOf(0))
  prepass.setMRT(prepassMRT)
  prepass.getTexture('geomNormal').type = UnsignedByteType

  const mapping = buildShadowLightMapping(scene)
  const maskPass = createShadowMaskPass({
    layer: handle!.probes, // Tier-2 proxy (Track 1 verified with 3mm lift)
    tables: handle!.tables,
    scene,
    camera,
    depthTex: prepass.getTextureNode('depth'),
    normalTex: prepass.getTextureNode('output'),
    geomNormalTex: prepass.getTextureNode('geomNormal'),
    slots: mapping.slots,
    width: maskW,
    height: maskH,
  })

  const maskTex0 = texture(maskPass.textures[0])
  const maskTex1 = maskPass.textures[1] ? texture(maskPass.textures[1]) : null
  const getShadowFn = (lightNode: N, builder: NodeBuilder) => {
    const isOpaqueGI = builder.context?.giSplit === true && !(builder.material as { transparent?: boolean; transmission?: number } | undefined)?.transparent && !((builder.material as { transmission?: number } | undefined)?.transmission ?? 0)
    if (!isOpaqueGI) return lightNode.shadowNode
    const slot = mapping.byLight.get(lightNode.light as Light)
    if (!slot) return lightNode.shadowNode
    const tex = slot.texIndex === 0 ? maskTex0 : maskTex1!
    const szI = ivec2(tex.size()).toConst()
    const coord = clamp(ivec2(floor(screenUV.mul(vec2(szI)))), ivec2(0), szI.sub(ivec2(1)).max(ivec2(0))).toConst()
    const px = tex.load(coord)
    const vis = slot.channel === 0 ? px.r : slot.channel === 1 ? px.g : slot.channel === 2 ? px.b : px.a
    return lightNode.baseColorNode.mul(vis)
  }

  const lit = new TracedShadowLightingPass(scene, camera, getShadowFn)
  lit.setLayers(layersOf(0, SKY_LAYER))
  lit.setMRT(lightingMRT)
  lit.getTexture('base').type = UnsignedByteType
  lit.getTexture('base').colorSpace = SRGBColorSpace

  const fgPass = useFG
    ? createFGPass({
        layer: handle!.reflect,
        tables: handle!.tables,
        scene,
        camera,
        probes: probes!.nodes,
        depthTex: prepass.getTextureNode('depth'),
        normalTex: prepass.getTextureNode('output'),
        geomNormalTex: prepass.getTextureNode('geomNormal'),
        width: physW,
        height: physH,
        maxDistance: 0,
      })
    : null

  const output = lit.getTextureNode('output')
  const base = lit.getTextureNode('base')
  const ambient = lit.getTextureNode('ambient')
  const envSpec = lit.getTextureNode('envSpec')
  const depth = prepass.getTextureNode('depth')
  const opaque = isSurfaceDepth(depth.r).select(1, 0)
  const split = ambient.a.greaterThan(0).select(opaque, 0)

  const fgTex = fgPass ? texture(fgPass.texture) : null
  const probeInput = fgTex
    ? {
        probe: vec4(fgTex.sample(uv()).rgb, split),
        ambientLight: uniform(new Vector3(handle!.tables.ambient.r, handle!.tables.ambient.g, handle!.tables.ambient.b)),
        fill: uniform(AMBIENT_FILL),
      }
    : undefined

  const compNode = vec4(
    composite({
      output,
      base,
      ambient,
      envSpec,
      gi: vec3(0),
      ao: float(1),
      contact: float(1),
      reflection: vec3(0),
      cover: float(0),
      split,
      world: probeInput,
    }),
    1,
  )

  const acc = new AccumulateNode(compNode, 0)
  const pipe = new RenderPipeline(mounted.gpu.renderer)
  pipe.outputNode = acc

  const outReadRT = new RenderTarget(physW, physH, { type: FloatType, depthBuffer: false })
  let snapMat: NodeMaterial | null = null
  let snapQuad: QuadMesh | null = null

  return {
    prepass,
    maskPass,
    lit,
    fgPass,
    acc,
    pipe,
    outReadRT,
    async drawFrame(k: number, optsRun: { jitter?: boolean } = {}) {
      const renderer = mounted.gpu.renderer
      mounted.gpu.advanceFrame()
      const runInner = () => {
        const st = RendererUtils.resetRendererState(renderer, undefined as never)
        try {
          prepass.updateBefore({ renderer } as never)
        } finally {
          RendererUtils.restoreRendererState(renderer, st)
        }
        maskPass.sampleSeed.value = k >>> 0
        maskPass.run(renderer)
        if (fgPass) {
          fgPass.frameSeed.value = k >>> 0
          fgPass.run(renderer)
        }
        acc.setSampleIndex(k)
        pipe.render()
      }
      if (optsRun.jitter !== false) {
        withExportJitter(camera, physW, physH, k, runInner)
      } else {
        runInner()
      }
    },
    async readAccumulated(): Promise<Float32Array> {
      const renderer = mounted.gpu.renderer
      if (!snapMat) {
        snapMat = new NodeMaterial()
        snapMat.blending = NoBlending
        const latestTex = (acc as unknown as { latest: N }).latest
        snapMat.fragmentNode = latestTex.sample(uv())
        snapQuad = new QuadMesh(snapMat)
      }
      const st = RendererUtils.resetRendererState(renderer, undefined as never)
      try {
        renderer.setMRT(null)
        renderer.setRenderTarget(outReadRT)
        snapQuad!.render(renderer)
      } finally {
        RendererUtils.restoreRendererState(renderer, st)
      }
      return readTargetFloat(renderer, outReadRT)
    },
    dispose() {
      pipe.dispose()
      acc.dispose()
      fgPass?.dispose()
      lit.dispose()
      maskPass.dispose()
      prepass.dispose()
      outReadRT.dispose()
      snapMat?.dispose()
    },
  }
}

export async function runTrack4() {
  setStatus('Track 4: Starting viewport cold/warm zero-recompile switch, progressive convergence, S2 & motion half-res FG...')
  installGISplit()
  const results: Record<string, unknown> = { coldMode: (globalThis as unknown as { __spikeCold?: boolean }).__spikeCold === true }
  const images: Record<string, string> = {}

  // =========================================================================
  // 4A: Candidate S1 (Prebuilt dual-pipeline pointer switch) — Cold & Warm zero-recompile + Edit reset
  //     PLUS Candidate S2 (Interactive 1-spp shadow mask vs cubePCSS on hard-surface-closeup & grounded-objects)
  // =========================================================================
  const switchReport: Record<string, unknown> = {}
  const cssW = 800
  const cssH = 533
  const dpr = 2
  const physW = cssW * dpr
  const physH = cssH * dpr

  for (const sceneName of ['grounded-objects', 'hard-surface-closeup'] as const) {
    setStatus(`Track 4A: Testing S1 dual-pipeline switch & S2 interactive shadow-mask on ${sceneName} (2x ${physW}x${physH})...`)
    const raw = await loadReferenceScene(sceneName)
    raw.render.engine = 'realtime_gi'
    const mounted = await mountScene(raw, {
      width: cssW,
      height: cssH,
      pixelRatio: dpr,
      engine: 'realtime_gi',
      initTrace: true,
      warmProbes: true,
      probeWarmupFrames: 32,
    })
    const errors: string[] = []
    const unsubErr = mounted.gpu.onError((m) => errors.push(m))
    try {
      const renderer = mounted.gpu.renderer
      const aside = pass(mounted.scene, mounted.camera, { samples: 0 })
      aside.setLayers(layersOf(ASIDE_LAYER))
      aside.getTexture('output').type = UnsignedByteType

      // 1. Build & warm Interactive Scheme B+ pipeline (1x CSS effectScale=0.5, native DPR prepass/lit/TRAA)
      const interT0 = performance.now()
      const interGI = realtimeGI(mounted.scene, mounted.camera, {
        quality: 'interactive',
        accumulate: false,
        effectScale: 0.5,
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
        trace: hitShading(mounted.handle!.reflect, mounted.handle!.tables, mounted.scene, { probes: mounted.probes!.nodes, fill: AMBIENT_FILL }),
        world: { probes: mounted.probes!.nodes, ambient: mounted.handle!.tables.ambient, fill: AMBIENT_FILL },
      })
      const interPipe = new RenderPipeline(renderer)
      interPipe.outputNode = interGI.color

      const drawInteractive = () => {
        mounted.gpu.advanceFrame()
        prepareAerial(mounted.scene, mounted.camera)
        prepareVolumes(mounted.scene, mounted.camera)
        interPipe.render()
        finishVolumes(mounted.scene)
        finishAerial(mounted.scene)
      }

      // First interactive render compiles interactive shaders
      drawInteractive()
      await mounted.gpu.settle()
      const interColdCompileMs = performance.now() - interT0
      const programsAfterInteractive = totalLivePrograms()

      // Measure steady-state interactive motion frame time (orbiting camera slightly each frame)
      const origCamPos = mounted.camera.position.clone()
      let stepIdx = 0
      const interTiming = await measureGpuMs(
        mounted.gpu,
        () => {
          stepIdx++
          mounted.camera.position.set(origCamPos.x + Math.sin(stepIdx * 0.04) * 0.05, origCamPos.y, origCamPos.z)
          mounted.camera.updateMatrixWorld()
          drawInteractive()
        },
        { warmup: 3, iters: 10 },
      )
      mounted.camera.position.copy(origCamPos)
      mounted.camera.updateMatrixWorld()

      // 2. Background pre-build of Refining pipeline (shadow mask + TracedShadowLightingPass + FG + AccumulateNode)
      //    Simulating deferred background compile BEFORE the user stops moving!
      const progBeforePrebuild = totalLivePrograms()
      const wgslBeforePrebuild = wgslModules().length
      const prebuildT0 = performance.now()
      const refining = createRefiningPipeline(mounted, physW, physH, { useFG: true })
      // Pre-warm/compile all refining shaders off-screen (analogous to deferredBuild / next pipeline)
      await refining.drawFrame(0, { jitter: false })
      await mounted.gpu.settle()
      const prebuildWallMs = performance.now() - prebuildT0
      const prebuildProgramsDelta = totalLivePrograms() - progBeforePrebuild
      const prebuildWgslDelta = wgslModules().length - wgslBeforePrebuild
      refining.acc.reset()

      // Keep drawing interactive frames to verify interactive pipeline was NOT evicted by refining prebuild!
      const progBeforeInterAfterPrebuild = totalLivePrograms()
      drawInteractive()
      await mounted.gpu.settle()
      const interAfterPrebuildProgramsDelta = totalLivePrograms() - progBeforeInterAfterPrebuild

      // 3. FIRST IDLE STOP (Cold if ?cold=1, Warm otherwise): pure pointer switch + acc.reset()
      const progBeforeFirstStop = totalLivePrograms()
      const wgslBeforeFirstStop = wgslModules().length
      refining.acc.reset()
      const stop1T0 = performance.now()
      await refining.drawFrame(0, { jitter: true })
      await mounted.gpu.settle()
      const firstStopFrame0Ms = performance.now() - stop1T0
      const programsDeltaOnFirstStop = totalLivePrograms() - progBeforeFirstStop
      const wgslDeltaOnFirstStop = wgslModules().length - wgslBeforeFirstStop

      // Run 7 more idle refining frames (k=1..7)
      const idleFrameTimes: number[] = [firstStopFrame0Ms]
      for (let k = 1; k < 8; k++) {
        const tf = performance.now()
        await refining.drawFrame(k, { jitter: true })
        await mounted.gpu.settle()
        idleFrameTimes.push(performance.now() - tf)
      }

      // 4. Resume interactive motion -> SECOND IDLE STOP
      const progBeforeResume = totalLivePrograms()
      const resumeT0 = performance.now()
      for (let m = 0; m < 3; m++) {
        mounted.camera.position.set(origCamPos.x + (m + 1) * 0.02, origCamPos.y, origCamPos.z)
        mounted.camera.updateMatrixWorld()
        drawInteractive()
        await mounted.gpu.settle()
      }
      const resumeFirst3Ms = performance.now() - resumeT0
      const programsDeltaOnResume = totalLivePrograms() - progBeforeResume

      mounted.camera.position.copy(origCamPos)
      mounted.camera.updateMatrixWorld()
      const progBeforeSecondStop = totalLivePrograms()
      const wgslBeforeSecondStop = wgslModules().length
      refining.acc.reset()
      const stop2T0 = performance.now()
      await refining.drawFrame(0, { jitter: true })
      await mounted.gpu.settle()
      const secondStopFrame0Ms = performance.now() - stop2T0
      const programsDeltaOnSecondStop = totalLivePrograms() - progBeforeSecondStop
      const wgslDeltaOnSecondStop = wgslModules().length - wgslBeforeSecondStop

      // 5. Edit-triggered reset verification (on grounded-objects: move a non-floor object +0.6 m, reset acc, check 0 ghosting)
      let editResetCheck: Record<string, unknown> | null = null
      if (sceneName === 'grounded-objects') {
        const layer0 = layersOf(0)
        let targetMesh: THREE.Mesh | null = null
        mounted.scene.traverse((o) => {
          if (targetMesh) return
          const m = o as THREE.Mesh
          if (!m.isMesh || !m.visible || !m.layers.test(layer0)) return
          m.geometry.computeBoundingSphere()
          const r = m.geometry.boundingSphere?.radius ?? 999
          if (r > 0.15 && r < 1.5) targetMesh = m
        })
        if (targetMesh) {
          const tm = targetMesh as THREE.Mesh
          // ShotScene wraps each object in a Group; translate the mesh directly in local space + update world matrix.
          const origPos = tm.position.clone()
          // Converge 8 frames in State A
          refining.acc.reset()
          for (let k = 0; k < 8; k++) await refining.drawFrame(k, { jitter: true })
          await mounted.gpu.settle()
          const bufA = await refining.readAccumulated()

          // Move object -> sync trace -> reset acc -> converge 8 frames in State B
          tm.position.x = origPos.x + 0.8
          tm.position.z = origPos.z + 0.4
          tm.updateMatrixWorld(true)
          mounted.base!.sync()
          refining.acc.reset()
          const resetT0 = performance.now()
          await refining.drawFrame(0, { jitter: true })
          await mounted.gpu.settle()
          const resetFrame0Ms = performance.now() - resetT0
          for (let k = 1; k < 8; k++) await refining.drawFrame(k, { jitter: true })
          await mounted.gpu.settle()
          const bufB = await refining.readAccumulated()

          // Compare State B (after A->B reset) against a clean second pass in State B (same seeds k=0..7)
          refining.acc.reset()
          for (let k = 0; k < 8; k++) await refining.drawFrame(k, { jitter: true })
          await mounted.gpu.settle()
          const bufBRef = await refining.readAccumulated()

          let diffAB = 0, diffBvsRef = 0, maxGhost = 0
          const np = physW * physH
          for (let i = 0; i < np; i++) {
            const c = i * 4
            const lA = lumaOf(bufA[c], bufA[c + 1], bufA[c + 2])
            const lB = lumaOf(bufB[c], bufB[c + 1], bufB[c + 2])
            const lR = lumaOf(bufBRef[c], bufBRef[c + 1], bufBRef[c + 2])
            diffAB += Math.abs(lA - lB)
            const g = Math.abs(lB - lR)
            diffBvsRef += g
            if (g > maxGhost) maxGhost = g
          }
          tm.position.copy(origPos)
          tm.updateMatrixWorld(true)
          mounted.base!.sync()
          editResetCheck = {
            movedMesh: tm.parent?.name || tm.name || tm.uuid,
            sceneChangeMeanLumaDiff: Number((diffAB / np).toFixed(5)),
            ghostingMeanDiffVsCleanB: Number((diffBvsRef / np).toFixed(6)),
            ghostingMaxDiffVsCleanB: Number(maxGhost.toFixed(6)),
            resetFrame0Ms: Number(resetFrame0Ms.toFixed(2)),
            zeroGhostingPass: diffBvsRef / np < 1e-4 && diffAB / np > 1e-3,
          }
        }
      }

      // 6. Candidate S2 (Q3-U1): Interactive 1-spp shadow mask at 1x CSS (800x533) + TracedShadowLightingPass (NO FG, probes only)
      const s2MaskOnly = createRefiningPipeline(mounted, physW, physH, { useFG: false, maskW: cssW, maskH: cssH })
      const s2Timing = await measureGpuMs(
        mounted.gpu,
        async () => {
          await s2MaskOnly.drawFrame((stepIdx++) >>> 0, { jitter: false })
        },
        { warmup: 3, iters: 10 },
      )
      const s2Audit = classifyWGSL(wgslModules().slice(wgslBeforePrebuild))

      switchReport[sceneName] = {
        viewportCss: `${cssW}x${cssH}`,
        viewportPhysical: `${physW}x${physH}`,
        gpuErrors: errors,
        interactiveSchemeBPlus: {
          coldOrInitialCompileMs: Number(interColdCompileMs.toFixed(1)),
          programsAfterInteractive,
          motionFrameMs: {
            mean: Number(interTiming.meanMs.toFixed(2)),
            p50: Number(interTiming.p50Ms.toFixed(2)),
            p95: Number(interTiming.p95Ms.toFixed(2)),
          },
        },
        s1PrebuildAndSwitch: {
          prebuildWallMs: Number(prebuildWallMs.toFixed(1)),
          prebuildProgramsDelta,
          prebuildWgslDelta,
          interAfterPrebuildProgramsDelta,
          programsDeltaOnFirstStop,
          wgslDeltaOnFirstStop,
          firstStopFrame0Ms: Number(firstStopFrame0Ms.toFixed(2)),
          idleSteadyMeanMs: Number((idleFrameTimes.slice(1).reduce((a, b) => a + b, 0) / 7).toFixed(2)),
          programsDeltaOnResume,
          resume3FramesMs: Number(resumeFirst3Ms.toFixed(2)),
          programsDeltaOnSecondStop,
          wgslDeltaOnSecondStop,
          secondStopFrame0Ms: Number(secondStopFrame0Ms.toFixed(2)),
          zeroRecompilePass:
            interAfterPrebuildProgramsDelta === 0 &&
            programsDeltaOnFirstStop === 0 &&
            wgslDeltaOnFirstStop === 0 &&
            programsDeltaOnResume === 0 &&
            programsDeltaOnSecondStop === 0 &&
            wgslDeltaOnSecondStop === 0,
        },
        s2Interactive1sppMask: {
          maskRes: `${cssW}x${cssH}`,
          frameMs: {
            mean: Number(s2Timing.meanMs.toFixed(2)),
            p50: Number(s2Timing.p50Ms.toFixed(2)),
            p95: Number(s2Timing.p95Ms.toFixed(2)),
          },
          speedupVsSchemeBPlus: Number((interTiming.p50Ms / Math.max(s2Timing.p50Ms, 0.1)).toFixed(2)),
          maxFragmentTextures: s2Audit.maxFragmentTextures,
        },
        editResetCheck,
      }

      s2MaskOnly.dispose()
      refining.dispose()
      interPipe.dispose()
      interGI.dispose()
      aside.dispose()
    } finally {
      unsubErr()
      mounted.dispose()
    }
  }
  results.dualPipelineSwitch = switchReport

  // =========================================================================
  // 4B: Native-DPR Idle Progressive Convergence vs 64f Export Reference
  // =========================================================================
  const convergeReport: Record<string, unknown> = {}
  const convergeScenes = ['grounded-objects', 'thin-wall', 'hard-surface-closeup', 'color-bleed-detail'] as const
  const checkpoints = [1, 2, 4, 8, 16, 32, 64]

  for (const sceneName of convergeScenes) {
    setStatus(`Track 4B: Measuring idle progressive convergence (1..64f) on ${sceneName}...`)
    const raw = await loadReferenceScene(sceneName)
    raw.render.engine = 'realtime_gi'
    const w = 1024
    const h = 683
    const mounted = await mountScene(raw, { width: w, height: h, engine: 'realtime_gi', initTrace: true, warmProbes: true, probeWarmupFrames: 32 })
    try {
      const refining = createRefiningPipeline(mounted, w, h, { useFG: true })
      // Warmup shader compile once, then reset
      await refining.drawFrame(0, { jitter: false })
      await mounted.gpu.settle()
      refining.acc.reset()

      const snapshots = new Map<number, { buf: Float32Array; cumMs: number }>()
      let cumMs = 0
      for (let k = 0; k < 64; k++) {
        const tf = performance.now()
        await refining.drawFrame(k, { jitter: true })
        await mounted.gpu.settle()
        cumMs += performance.now() - tf
        const frameNum = k + 1
        if (checkpoints.includes(frameNum)) {
          const buf = await refining.readAccumulated()
          snapshots.set(frameNum, { buf, cumMs })
        }
      }

      const ref64 = snapshots.get(64)!.buf
      let refMeanLuma = 0
      const np = w * h
      for (let i = 0; i < np; i++) refMeanLuma += lumaOf(ref64[i * 4], ref64[i * 4 + 1], ref64[i * 4 + 2])
      refMeanLuma /= np

      const curve: Record<string, unknown> = {}
      const roiMap = GI_REGIONS[sceneName]
      const firstRoi = roiMap ? Object.values(roiMap)[0] : ([0.25, 0.25, 0.75, 0.75] as const)
      for (const n of checkpoints) {
        const snap = snapshots.get(n)!
        let absSum = 0
        let over5Pct = 0
        for (let i = 0; i < np; i++) {
          const c = i * 4
          const lN = lumaOf(snap.buf[c], snap.buf[c + 1], snap.buf[c + 2])
          const lR = lumaOf(ref64[c], ref64[c + 1], ref64[c + 2])
          const d = Math.abs(lN - lR)
          absSum += d
          if (d > Math.max(0.05 * lR, 0.01)) over5Pct++
        }
        const mae = absSum / np
        const noise = flatRegionNoise(snap.buf, w, h, firstRoi)
        curve[`f${n}`] = {
          cumMs: Number(snap.cumMs.toFixed(1)),
          msPerFrame: Number((snap.cumMs / n).toFixed(2)),
          maeVs64f: Number(mae.toFixed(5)),
          relMaePct: Number(((mae / Math.max(refMeanLuma, 1e-4)) * 100).toFixed(2)),
          over5PctPixels: Number(((over5Pct / np) * 100).toFixed(2)),
          roiRelNoisePct: Number((noise.relNoise * 100).toFixed(2)),
        }
      }

      if (sceneName === 'grounded-objects' || sceneName === 'thin-wall') {
        for (const n of [1, 8, 16, 64]) {
          images[`t4_conv_${sceneName}_f${n}`] = floatRgbToPngDataUrl(snapshots.get(n)!.buf, w, h, { exposure: 1.0 })
        }
      }

      convergeReport[sceneName] = { resolution: `${w}x${h}`, refMeanLuma: Number(refMeanLuma.toFixed(4)), curve }
      refining.dispose()
    } finally {
      mounted.dispose()
    }
  }
  results.idleProgressiveConvergence = convergeReport

  // =========================================================================
  // 4C: Motion-Time Half-Res Final Gather (0.5x CSS & 1x CSS, K=1) vs Pure Q2 Probes
  // =========================================================================
  const motionFgReport: Record<string, unknown> = {}
  for (const sceneName of ['thin-wall', 'grounded-objects'] as const) {
    setStatus(`Track 4C: Evaluating motion-time half-res FG (0.5x & 1x CSS) vs Q2 probes on ${sceneName}...`)
    const raw = await loadReferenceScene(sceneName)
    raw.render.engine = 'realtime_gi'
    const mounted = await mountScene(raw, {
      width: cssW,
      height: cssH,
      pixelRatio: dpr,
      engine: 'realtime_gi',
      initTrace: true,
      warmProbes: true,
      probeWarmupFrames: 64,
    })
    try {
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

      const evalW = 416
      const evalH = 277
      // 1. Reference idle irradiance (64f full-trace FG at evalW x evalH)
      const refFG = createFGPass({
        layer: mounted.handle!.reflect,
        tables: mounted.handle!.tables,
        scene: mounted.scene,
        camera: mounted.camera,
        probes: mounted.probes!.nodes,
        depthTex: prepass.getTextureNode('depth'),
        normalTex: prepass.getTextureNode('output'),
        geomNormalTex: prepass.getTextureNode('geomNormal'),
        width: evalW,
        height: evalH,
        maxDistance: 0,
      })
      const acc64 = new Float64Array(evalW * evalH * 4)
      for (let f = 0; f < 64; f++) {
        refFG.frameSeed.value = f
        refFG.run(renderer)
        const b = await readTargetFloat(renderer, refFG.renderTarget)
        for (let i = 0; i < b.length; i++) acc64[i] += b[i]
      }
      const idleRef = new Float32Array(evalW * evalH * 4)
      for (let i = 0; i < idleRef.length; i++) idleRef[i] = acc64[i] / 64

      // 2. Pure Q2 Probes evaluated at evalW x evalH
      const probeRT = new RenderTarget(evalW, evalH, { type: FloatType, depthBuffer: false })
      const shadingEnv = hitShading(mounted.handle!.reflect, mounted.handle!.tables, mounted.scene)
      const projInv = uniform(new Matrix4()).onRenderUpdate(() => mounted.camera.projectionMatrixInverse)
      const camWorld = uniform(new Matrix4()).onRenderUpdate(() => mounted.camera.matrixWorld)
      const eyeVec = new Vector3()
      const eyeU = uniform(new Vector3()).onRenderUpdate(() => eyeVec.setFromMatrixPosition(mounted.camera.matrixWorld))
      const probeMat = new NodeMaterial()
      probeMat.blending = NoBlending
      probeMat.fragmentNode = Fn(() => {
        const c = clamp(ivec2(floor(screenCoordinate.xy)), ivec2(0), ivec2(evalW - 1, evalH - 1)).toConst()
        const uvC = vec2(c).add(0.5).div(vec2(evalW, evalH)).toConst()
        const dTex = prepass.getTextureNode('depth')
        const nTex = prepass.getTextureNode('output')
        const gTex = prepass.getTextureNode('geomNormal')
        const dSize = ivec2(dTex.size()).toConst()
        const dC = clamp(ivec2(floor(uvC.mul(vec2(dSize)))), ivec2(0), dSize.sub(ivec2(1)).max(ivec2(0))).toConst()
        const d = dTex.load(dC).r.toConst()
        const depthUV = vec2(dC).add(0.5).div(vec2(dSize)).toConst()
        const nSize = ivec2(nTex.size()).toConst()
        const nC = clamp(ivec2(floor(depthUV.mul(vec2(nSize)))), ivec2(0), nSize.sub(ivec2(1)).max(ivec2(0))).toConst()
        const gSize = ivec2(gTex.size()).toConst()
        const gC = clamp(ivec2(floor(depthUV.mul(vec2(gSize)))), ivec2(0), gSize.sub(ivec2(1)).max(ivec2(0))).toConst()
        const nW = camWorld.mul(vec4(unpackRGBToNormal(nTex.load(nC).rgb), 0)).xyz
        const n = mix(vec3(0, 1, 0), nW.div(max(length(nW), float(1e-6))), step(float(1e-6), length(nW))).toVar()
        const gW = camWorld.mul(vec4(unpackRGBToNormal(gTex.load(gC).rgb), 0)).xyz
        const nG = mix(n, gW.div(max(length(gW), float(1e-6))), step(float(1e-6), length(gW))).toVar()
        const P = camWorld.mul(vec4(getViewPosition(depthUV, d, projInv), 1)).xyz.toVar()
        const V = mix(n, eyeU.sub(P).div(max(length(eyeU.sub(P)), float(1e-6))), step(float(1e-6), length(eyeU.sub(P)))).toVar()
        const out = vec3(0).toVar()
        If(isSurfaceDepth(d), () => {
          const { pre, coverage } = probeIrradiance(mounted.probes!.nodes, P, nG, n, V)
          out.assign(pre.add(shadingEnv.environmentIrradiance(n).mul(float(1).sub(coverage))))
        })
        return vec4(out, 1)
      })()
      const probeQuad = new QuadMesh(probeMat)
      const stP = RendererUtils.resetRendererState(renderer, undefined as never)
      try {
        renderer.setMRT(null)
        renderer.setRenderTarget(probeRT)
        probeQuad.render(renderer)
      } finally {
        RendererUtils.restoreRendererState(renderer, stP)
      }
      await mounted.gpu.settle()
      const probeBuf = await readTargetFloat(renderer, probeRT)

      // Measure 0.5x CSS (416x277, 256-byte row aligned) and 1x CSS (800x533) motion FG frame costs (full & 2m cutoff)
      const fg05Full = createFGPass({ layer: mounted.handle!.reflect, tables: mounted.handle!.tables, scene: mounted.scene, camera: mounted.camera, probes: mounted.probes!.nodes, depthTex: prepass.getTextureNode('depth'), normalTex: prepass.getTextureNode('output'), geomNormalTex: prepass.getTextureNode('geomNormal'), width: evalW, height: evalH, maxDistance: 0 })
      const fg05Lim2 = createFGPass({ layer: mounted.handle!.reflect, tables: mounted.handle!.tables, scene: mounted.scene, camera: mounted.camera, probes: mounted.probes!.nodes, depthTex: prepass.getTextureNode('depth'), normalTex: prepass.getTextureNode('output'), geomNormalTex: prepass.getTextureNode('geomNormal'), width: evalW, height: evalH, maxDistance: 2.0 })
      const fg10Full = createFGPass({ layer: mounted.handle!.reflect, tables: mounted.handle!.tables, scene: mounted.scene, camera: mounted.camera, probes: mounted.probes!.nodes, depthTex: prepass.getTextureNode('depth'), normalTex: prepass.getTextureNode('output'), geomNormalTex: prepass.getTextureNode('geomNormal'), width: 800, height: 533, maxDistance: 0 })

      const t05Full = await measureGpuMs(mounted.gpu, () => { fg05Full.frameSeed.value++; fg05Full.run(renderer) }, { warmup: 3, iters: 10 })
      const t05Lim2 = await measureGpuMs(mounted.gpu, () => { fg05Lim2.frameSeed.value++; fg05Lim2.run(renderer) }, { warmup: 3, iters: 10 })
      const t10Full = await measureGpuMs(mounted.gpu, () => { fg10Full.frameSeed.value++; fg10Full.run(renderer) }, { warmup: 3, iters: 10 })

      // Simulate 4-frame EMA temporal output at 0.5x CSS during motion to measure motion-to-idle jump
      const ema4 = new Float32Array(evalW * evalH * 4)
      for (let f = 0; f < 8; f++) {
        fg05Full.frameSeed.value = 100 + f
        fg05Full.run(renderer)
        const b = await readTargetFloat(renderer, fg05Full.renderTarget)
        const alpha = f === 0 ? 1 : 0.25
        for (let i = 0; i < b.length; i++) ema4[i] = ema4[i] * (1 - alpha) + b[i] * alpha
      }

      // Compute ROI jump vs idleRef for pure probes vs 0.5x CSS motion FG
      const regions = GI_REGIONS[sceneName] ?? {}
      const roiJumps: Record<string, unknown> = {}
      for (const [rName, roi] of Object.entries(regions)) {
        const x0 = Math.floor(roi[0] * evalW), y0 = Math.floor(roi[1] * evalH)
        const x1 = Math.ceil(roi[2] * evalW), y1 = Math.ceil(roi[3] * evalH)
        let sRef = 0, sProbe = 0, sFg = 0, cnt = 0
        for (let y = y0; y < y1; y++) {
          for (let x = x0; x < x1; x++) {
            const k = (y * evalW + x) * 4
            sRef += lumaOf(idleRef[k], idleRef[k + 1], idleRef[k + 2])
            sProbe += lumaOf(probeBuf[k], probeBuf[k + 1], probeBuf[k + 2])
            sFg += lumaOf(ema4[k], ema4[k + 1], ema4[k + 2])
            cnt++
          }
        }
        const mRef = sRef / Math.max(cnt, 1)
        const mProbe = sProbe / Math.max(cnt, 1)
        const mFg = sFg / Math.max(cnt, 1)
        roiJumps[rName] = {
          idleRefLuma: Number(mRef.toFixed(4)),
          probesOnlyLuma: Number(mProbe.toFixed(4)),
          probesJumpPct: Number((((mProbe - mRef) / Math.max(mRef, 1e-4)) * 100).toFixed(2)),
          motionFg05xLuma: Number(mFg.toFixed(4)),
          motionFg05xJumpPct: Number((((mFg - mRef) / Math.max(mRef, 1e-4)) * 100).toFixed(2)),
        }
      }

      images[`t4_motion_${sceneName}_probes`] = floatRgbToPngDataUrl(probeBuf, evalW, evalH, { exposure: 0.8 })
      images[`t4_motion_${sceneName}_fg05x_ema`] = floatRgbToPngDataUrl(ema4, evalW, evalH, { exposure: 0.8 })
      images[`t4_motion_${sceneName}_idle64f`] = floatRgbToPngDataUrl(idleRef, evalW, evalH, { exposure: 0.8 })

      motionFgReport[sceneName] = {
        addedGpuMs: {
          fg_05x_css_400x267_full: { mean: Number(t05Full.meanMs.toFixed(2)), p50: Number(t05Full.p50Ms.toFixed(2)), p95: Number(t05Full.p95Ms.toFixed(2)) },
          fg_05x_css_400x267_lim2m: { mean: Number(t05Lim2.meanMs.toFixed(2)), p50: Number(t05Lim2.p50Ms.toFixed(2)), p95: Number(t05Lim2.p95Ms.toFixed(2)) },
          fg_1x_css_800x533_full: { mean: Number(t10Full.meanMs.toFixed(2)), p50: Number(t10Full.p50Ms.toFixed(2)), p95: Number(t10Full.p95Ms.toFixed(2)) },
        },
        roiMotionToIdleJump: roiJumps,
      }

      fg05Full.dispose()
      fg05Lim2.dispose()
      fg10Full.dispose()
      refFG.dispose()
      probeRT.dispose()
      probeMat.dispose()
      prepass.dispose()
    } finally {
      mounted.dispose()
    }
  }
  results.motionHalfResFG = motionFgReport

  setStatus('Track 4 DONE.')
  return { track: 4, results, images }
}
