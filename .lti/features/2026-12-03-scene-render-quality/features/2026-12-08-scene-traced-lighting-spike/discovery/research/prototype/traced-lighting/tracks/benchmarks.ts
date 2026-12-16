import * as THREE from 'three'
import { BufferAttribute, BufferGeometry, FloatType, HalfFloatType, Layers, Matrix4, NearestFilter, NoBlending, RGBAFormat, SRGBColorSpace, UnsignedByteType, Vector3, type Camera, type Light, type PerspectiveCamera, type Scene as ThreeScene } from 'three'
import * as tsl from 'three/tsl'
import { MeshStandardNodeMaterial, NodeMaterial, PassNode, QuadMesh, RenderPipeline, RenderTarget, RendererUtils, type NodeBuilder, type WebGPURenderer } from 'three/webgpu'
import { makeMaterial } from '../../../src/creative-scene/materials/instances.ts'
import { catalogMaterial } from '../../../src/creative-scene/materials/resolve.ts'
import { isSurfaceDepth } from '../../../src/creative-scene/render/depth.ts'
import { estimateMs, PROBE_WARMUP } from '../../../src/creative-scene/render/engines.ts'
import { giAmbient, giBase, giEnvSpec, GILightingPass, installGISplit, splitContext } from '../../../src/creative-scene/render/giSplit.ts'
import { gpuTestHooks } from '../../../src/creative-scene/render/gpu.ts'
import { withExportJitter } from '../../../src/creative-scene/render/jitter.ts'
import type { PassContext } from '../../../src/creative-scene/render/passContext.ts'
import { AMBIENT_FILL } from '../../../src/creative-scene/render/probes/cascade.ts'
import { probeIrradiance } from '../../../src/creative-scene/render/probes/lookup.ts'
import { ProbeVolume } from '../../../src/creative-scene/render/probes/volume.ts'
import { composite, realtimeGI } from '../../../src/creative-scene/render/realtimeGI.ts'
import { AccumulateNode, ASIDE_LAYER, SKY_LAYER } from '../../../src/creative-scene/render/sceneRenderer.ts'
import { traceBase } from '../../../src/creative-scene/render/trace/base.ts'
import { hitShading, pcg } from '../../../src/creative-scene/render/trace/hit.ts'
import type { TraceLayer } from '../../../src/creative-scene/render/trace/layer.ts'
import { finishAerial, prepareAerial } from '../../../src/creative-scene/world/atmosphere/aerial.ts'
import { finishVolumes, prepareVolumes } from '../../../src/creative-scene/render/volumes/state.ts'
import { generate as generateStress, counts as stressCounts } from '../../../scripts/fixtures/scene-stress/generate.mjs'
import stressSpec from '../../../scripts/fixtures/scene-stress/spec.json'
import {
  loadReferenceScene,
  measureGpuMs,
  mountScene,
  setStatus,
  type MountedScene,
} from '../common.ts'
import { buildShadowLightMapping, cosineHemisphere, createTracedOps, randPair } from '../traceProto.ts'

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

function buildMaskPass(
  layer: TraceLayer,
  mounted: MountedScene,
  depthTex: N,
  normalTex: N,
  geomNormalTex: N,
  w: number,
  h: number,
) {
  const mapping = buildShadowLightMapping(mounted.scene)
  const ops = createTracedOps(layer, mounted.handle!.tables, mounted.scene)
  const projInv = uniform(new Matrix4()).onRenderUpdate(() => mounted.camera.projectionMatrixInverse)
  const camWorld = uniform(new Matrix4()).onRenderUpdate(() => mounted.camera.matrixWorld)
  const seed = uniform(0, 'uint')
  const maskCount = Math.max(1, mapping.maskCount) as 1 | 2

  const evalMask = (coordI: N) => {
    const cClamped = clamp(coordI, ivec2(0), ivec2(w - 1, h - 1)).toConst()
    const uvC = vec2(cClamped).add(0.5).div(vec2(w, h)).toConst()
    const dSize = ivec2(depthTex.size()).toConst()
    const dC = clamp(ivec2(floor(uvC.mul(vec2(dSize)))), ivec2(0), dSize.sub(ivec2(1)).max(ivec2(0))).toConst()
    const d = depthTex.load(dC).r.toConst()
    const depthUV = vec2(dC).add(0.5).div(vec2(dSize)).toConst()
    const nSize = ivec2(normalTex.size()).toConst()
    const nC = clamp(ivec2(floor(depthUV.mul(vec2(nSize)))), ivec2(0), nSize.sub(ivec2(1)).max(ivec2(0))).toConst()
    const gSize = ivec2(geomNormalTex.size()).toConst()
    const gC = clamp(ivec2(floor(depthUV.mul(vec2(gSize)))), ivec2(0), gSize.sub(ivec2(1)).max(ivec2(0))).toConst()
    const nW = camWorld.mul(vec4(unpackRGBToNormal(normalTex.load(nC).rgb), 0)).xyz
    const nShad = mix(vec3(0, 1, 0), nW.div(max(length(nW), float(1e-6))), step(float(1e-6), length(nW))).toVar()
    const gW = camWorld.mul(vec4(unpackRGBToNormal(geomNormalTex.load(gC).rgb), 0)).xyz
    const nGeom = mix(nShad, gW.div(max(length(gW), float(1e-6))), step(float(1e-6), length(gW))).toVar()
    const P = camWorld.mul(vec4(getViewPosition(depthUV, d, projInv), 1)).xyz.toVar()
    const lifted = P.add(nGeom.mul(max(float(3e-3), length(P).mul(1e-5)))).toVar()
    const m0 = vec4(1).toVar()
    const m1 = vec4(1).toVar()
    const pixId = uint(cClamped.x).add(uint(cClamped.y).mul(uint(w))).toVar()
    const baseSeed = pcg(pixId.bitXor(pcg(seed.mul(uint(0x9e3779b9)).add(uint(0x85ebca6b))))).toVar()
    If(isSurfaceDepth(d), () => {
      const ch = Array.from({ length: 8 }, () => float(1).toVar())
      for (const s of mapping.slots) {
        const [u1, u2] = randPair(baseSeed, uint(s.maskSlot + 1))
        ch[s.maskSlot].assign(ops.traceLightVisibility(s.tableIndex, P, nShad, lifted, u1, u2))
      }
      m0.assign(vec4(ch[0], ch[1], ch[2], ch[3]))
      if (maskCount === 2) m1.assign(vec4(ch[4], ch[5], ch[6], ch[7]))
    })
    return { m0, m1 }
  }

  const rt = new RenderTarget(w, h, { count: maskCount, type: HalfFloatType, format: RGBAFormat, depthBuffer: false, minFilter: NearestFilter, magFilter: NearestFilter })
  const mat = new NodeMaterial()
  mat.fog = false
  mat.blending = NoBlending
  if (maskCount === 2) {
    const Pair = (struct as unknown as (f: Record<string, string>) => N)({ m0: 'vec4', m1: 'vec4' })
    const p = Fn(() => {
      const r = evalMask(ivec2(floor(screenCoordinate.xy)).toConst())
      return Pair(r.m0, r.m1)
    })()
    mat.fragmentNode = outputStruct(p.get('m0'), p.get('m1'))
  } else {
    mat.fragmentNode = Fn(() => evalMask(ivec2(floor(screenCoordinate.xy)).toConst()).m0)()
  }
  const quad = new QuadMesh(mat)
  return {
    mapping,
    seed,
    textures: maskCount === 2 ? [rt.textures[0], rt.textures[1]] : [rt.textures[0]],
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

function buildFGPass(
  layer: TraceLayer,
  mounted: MountedScene,
  depthTex: N,
  normalTex: N,
  geomNormalTex: N,
  w: number,
  h: number,
) {
  const ops = createTracedOps(layer, mounted.handle!.tables, mounted.scene)
  const shadingEnv = hitShading(layer, mounted.handle!.tables, mounted.scene)
  const projInv = uniform(new Matrix4()).onRenderUpdate(() => mounted.camera.projectionMatrixInverse)
  const camWorld = uniform(new Matrix4()).onRenderUpdate(() => mounted.camera.matrixWorld)
  const eyeVec = new Vector3()
  const eyeU = uniform(new Vector3()).onRenderUpdate(() => eyeVec.setFromMatrixPosition(mounted.camera.matrixWorld))
  const seed = uniform(0, 'uint')
  const fill = float(AMBIENT_FILL)
  const probes = mounted.probes!.nodes
  const fromProbes = (P: N, nGeom: N, qDir: N, V: N) => {
    const { pre, coverage } = probeIrradiance(probes, P, nGeom, qDir, V)
    return pre.add(shadingEnv.environmentIrradiance(qDir).mul(float(1).sub(coverage)))
  }

  const rt = new RenderTarget(w, h, { type: HalfFloatType, format: RGBAFormat, depthBuffer: false, minFilter: NearestFilter, magFilter: NearestFilter })
  const mat = new NodeMaterial()
  mat.fog = false
  mat.blending = NoBlending
  mat.fragmentNode = Fn(() => {
    const c = clamp(ivec2(floor(screenCoordinate.xy)), ivec2(0), ivec2(w - 1, h - 1)).toConst()
    const uvC = vec2(c).add(0.5).div(vec2(w, h)).toConst()
    const dSize = ivec2(depthTex.size()).toConst()
    const dC = clamp(ivec2(floor(uvC.mul(vec2(dSize)))), ivec2(0), dSize.sub(ivec2(1)).max(ivec2(0))).toConst()
    const d = depthTex.load(dC).r.toConst()
    const depthUV = vec2(dC).add(0.5).div(vec2(dSize)).toConst()
    const nSize = ivec2(normalTex.size()).toConst()
    const nC = clamp(ivec2(floor(depthUV.mul(vec2(nSize)))), ivec2(0), nSize.sub(ivec2(1)).max(ivec2(0))).toConst()
    const gSize = ivec2(geomNormalTex.size()).toConst()
    const gC = clamp(ivec2(floor(depthUV.mul(vec2(gSize)))), ivec2(0), gSize.sub(ivec2(1)).max(ivec2(0))).toConst()
    const nW = camWorld.mul(vec4(unpackRGBToNormal(normalTex.load(nC).rgb), 0)).xyz
    const n = mix(vec3(0, 1, 0), nW.div(max(length(nW), float(1e-6))), step(float(1e-6), length(nW))).toVar()
    const gW = camWorld.mul(vec4(unpackRGBToNormal(geomNormalTex.load(gC).rgb), 0)).xyz
    const nG = mix(n, gW.div(max(length(gW), float(1e-6))), step(float(1e-6), length(gW))).toVar()
    const P = camWorld.mul(vec4(getViewPosition(depthUV, d, projInv), 1)).xyz.toVar()
    const V = mix(n, eyeU.sub(P).div(max(length(eyeU.sub(P)), float(1e-6))), step(float(1e-6), length(eyeU.sub(P)))).toVar()
    const lifted = P.add(nG.mul(max(float(1e-3), length(P).mul(1e-5)))).toVar()
    const outE = vec3(0).toVar()
    const pixId = uint(c.x).add(uint(c.y).mul(uint(w))).toVar()
    const raySeed = pcg(pixId.bitXor(pcg(seed.mul(uint(0x9e3779b9)).add(uint(0x85ebca6b))))).toVar()
    If(isSurfaceDepth(d), () => {
      const dir = cosineHemisphere(n, raySeed).toVar()
      dir.assign(select(dot(dir, nG).lessThan(1e-3), cosineHemisphere(nG, pcg(raySeed)), dir))
      const g = ops.gatherOne(lifted, dir, nG, n, V, raySeed, {
        maxDistance: 0,
        envMip: 0.5,
        indirect: fromProbes,
        fill,
        bounce2ViewMode: 'hitNormal',
      })
      outE.assign(g.L.mul(Math.PI))
    })
    return vec4(outE, 1)
  })()
  const quad = new QuadMesh(mat)
  return {
    seed,
    texture: rt.texture,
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

export async function runTrack5() {
  setStatus('Track 5: Running M4 Pro full reference-scene & 20M-tri stress benchmarks...')
  installGISplit()
  const results: Record<string, unknown> = {
    coldMode: (globalThis as unknown as { __spikeCold?: boolean }).__spikeCold === true,
    device: 'Apple M4 Pro (Mac16,8, WebGPU Metal)',
    existingEstimate2K64fMs: Math.round(estimateMs('realtime_gi', 2048, 1365, 66, 'image/png', true)),
    existingEstimate1K16fMs: Math.round(estimateMs('realtime_gi', 1024, 683, 18, 'image/jpeg', true)),
  }

  const referenceScenes = [
    'grounded-objects',
    'hard-surface-closeup',
    'color-bleed-detail',
    'thin-wall',
    'backlit-room',
    'cornell',
    'physical-noon',
    'mirror-board',
    'area-studio',
  ] as const

  const sceneBenchmarks: Record<string, unknown> = {}

  for (const sceneName of referenceScenes) {
    setStatus(`Track 5A: Benchmarking ${sceneName} (2x viewport + 2K breakdown + 1K render_view)...`)
    const raw = await loadReferenceScene(sceneName)
    raw.render.engine = 'realtime_gi'

    // 1. 2x Viewport interactive (800x533 CSS @ 2x = 1600x1066 physical, effectScale=0.5)
    let vpStats: Record<string, unknown>
    {
      const mounted = await mountScene(raw, { width: 800, height: 533, pixelRatio: 2, engine: 'realtime_gi', initTrace: true, warmProbes: true, probeWarmupFrames: 24 })
      try {
        const renderer = mounted.gpu.renderer
        const aside = pass(mounted.scene, mounted.camera, { samples: 0 })
        aside.setLayers(layersOf(ASIDE_LAYER))
        aside.getTexture('output').type = UnsignedByteType
        const gi = realtimeGI(mounted.scene, mounted.camera, {
          quality: 'interactive',
          accumulate: false,
          effectScale: 0.5,
          layers: layersOf(0),
          pictureLayers: layersOf(0, SKY_LAYER),
          aside: { color: aside.getTextureNode(), depth: aside.getTextureNode('depth') },
          noise: () => {
            const dt = new THREE.DataTexture(new Uint8Array(64 * 64 * 4).fill(128), 64, 64)
            dt.needsUpdate = true
            return dt
          },
          mainLight: () => null,
          redraw: null,
          trace: hitShading(mounted.handle!.reflect, mounted.handle!.tables, mounted.scene, { probes: mounted.probes!.nodes, fill: AMBIENT_FILL }),
          world: { probes: mounted.probes!.nodes, ambient: mounted.handle!.tables.ambient, fill: AMBIENT_FILL },
        })
        const pipe = new RenderPipeline(renderer)
        pipe.outputNode = gi.color
        const draw = () => {
          mounted.gpu.advanceFrame()
          prepareAerial(mounted.scene, mounted.camera)
          prepareVolumes(mounted.scene, mounted.camera)
          pipe.render()
          finishVolumes(mounted.scene)
          finishAerial(mounted.scene)
        }
        const tCompile0 = performance.now()
        draw()
        await mounted.gpu.settle()
        const firstFrameMs = performance.now() - tCompile0
        const tMotion = await measureGpuMs(mounted.gpu, draw, { warmup: 2, iters: 8 })
        vpStats = {
          firstFrameCompileMs: Number(firstFrameMs.toFixed(1)),
          motionMeanMs: Number(tMotion.meanMs.toFixed(2)),
          motionP50Ms: Number(tMotion.p50Ms.toFixed(2)),
          motionP95Ms: Number(tMotion.p95Ms.toFixed(2)),
        }
        pipe.dispose()
        gi.dispose()
        aside.dispose()
      } finally {
        mounted.dispose()
      }
    }

    // 2. 2K (2048x1365) Stage-by-stage breakdown + 64f probe warmup + 1K (1024x683) render_view
    let exportStats: Record<string, unknown>
    {
      const w2k = 2048
      const h2k = 1365
      const mounted = await mountScene(raw, { width: w2k, height: h2k, engine: 'realtime_gi', initTrace: true, warmProbes: false })
      try {
        const renderer = mounted.gpu.renderer
        // Measure real 64f ProbeVolume warmup time
        const probes = new ProbeVolume(renderer, mounted.handle!, mounted.scene, mounted.base!, mounted.camera, 'picture', (a) => mounted.gpu.release(a))
        const tProbeComp0 = performance.now()
        await probes.compiled()
        const probeCompileMs = performance.now() - tProbeComp0
        const tWarm0 = performance.now()
        for (let f = 0; f < PROBE_WARMUP; f++) {
          mounted.gpu.advanceFrame()
          mounted.base!.sync()
          probes.step(f, mounted.camera, true)
        }
        await mounted.gpu.settle()
        const probeWarmup64Ms = performance.now() - tWarm0
        const probeStepTiming = await measureGpuMs(
          mounted.gpu,
          () => {
            mounted.gpu.advanceFrame()
            probes.step(64, mounted.camera, true)
          },
          { warmup: 1, iters: 5 },
        )
        mounted.probes = probes

        const prepass = pass(mounted.scene, mounted.camera, { samples: 0 })
        prepass.transparent = false
        prepass.setLayers(layersOf(0))
        prepass.setMRT(prepassMRT)
        prepass.getTexture('geomNormal').type = UnsignedByteType

        const runPrepass = () => {
          mounted.gpu.advanceFrame()
          const st = RendererUtils.resetRendererState(renderer, undefined as never)
          try {
            prepass.updateBefore({ renderer } as never)
          } finally {
            RendererUtils.restoreRendererState(renderer, st)
          }
        }
        const tPrepass = await measureGpuMs(mounted.gpu, runPrepass, { warmup: 2, iters: 6 })

        const maskPass = buildMaskPass(mounted.handle!.probes, mounted, prepass.getTextureNode('depth'), prepass.getTextureNode('output'), prepass.getTextureNode('geomNormal'), w2k, h2k)
        const tMask = await measureGpuMs(mounted.gpu, () => { maskPass.seed.value++; maskPass.run(renderer) }, { warmup: 2, iters: 6 })

        const maskTex0 = texture(maskPass.textures[0])
        const maskTex1 = maskPass.textures[1] ? texture(maskPass.textures[1]) : null
        const getShadowFn = (lightNode: N, builder: NodeBuilder) => {
          const isOpaqueGI = builder.context?.giSplit === true && !(builder.material as { transparent?: boolean; transmission?: number } | undefined)?.transparent && !((builder.material as { transmission?: number } | undefined)?.transmission ?? 0)
          if (!isOpaqueGI) return lightNode.shadowNode
          const slot = maskPass.mapping.byLight.get(lightNode.light as Light)
          if (!slot) return lightNode.shadowNode
          const tex = slot.texIndex === 0 ? maskTex0 : maskTex1!
          const szI = ivec2(tex.size()).toConst()
          const coord = clamp(ivec2(floor(screenUV.mul(vec2(szI)))), ivec2(0), szI.sub(ivec2(1)).max(ivec2(0))).toConst()
          const px = tex.load(coord)
          const vis = slot.channel === 0 ? px.r : slot.channel === 1 ? px.g : slot.channel === 2 ? px.b : px.a
          return lightNode.baseColorNode.mul(vis)
        }
        const lit = new TracedShadowLightingPass(mounted.scene, mounted.camera, getShadowFn)
        lit.setLayers(layersOf(0, SKY_LAYER))
        lit.setMRT(lightingMRT)
        lit.getTexture('base').type = UnsignedByteType
        lit.getTexture('base').colorSpace = SRGBColorSpace
        const litPipe = new RenderPipeline(renderer)
        litPipe.outputNode = lit.getTextureNode('output')
        const tLitTraced = await measureGpuMs(mounted.gpu, () => { mounted.gpu.advanceFrame(); litPipe.render() }, { warmup: 2, iters: 6 })

        const fgOrig = buildFGPass(mounted.handle!.reflect, mounted, prepass.getTextureNode('depth'), prepass.getTextureNode('output'), prepass.getTextureNode('geomNormal'), w2k, h2k)
        const tFgOrig = await measureGpuMs(mounted.gpu, () => { fgOrig.seed.value++; fgOrig.run(renderer) }, { warmup: 2, iters: 6 })

        const fgProxy = buildFGPass(mounted.handle!.probes, mounted, prepass.getTextureNode('depth'), prepass.getTextureNode('output'), prepass.getTextureNode('geomNormal'), w2k, h2k)
        const tFgProxy = await measureGpuMs(mounted.gpu, () => { fgProxy.seed.value++; fgProxy.run(renderer) }, { warmup: 2, iters: 6 })

        // Composite + AccumulateNode cost at 2K
        const output = lit.getTextureNode('output')
        const baseT = lit.getTextureNode('base')
        const ambientT = lit.getTextureNode('ambient')
        const envSpecT = lit.getTextureNode('envSpec')
        const depthT = prepass.getTextureNode('depth')
        const opaque = isSurfaceDepth(depthT.r).select(1, 0)
        const split = ambientT.a.greaterThan(0).select(opaque, 0)
        const compNode = vec4(
          composite({
            output,
            base: baseT,
            ambient: ambientT,
            envSpec: envSpecT,
            gi: vec3(0),
            ao: float(1),
            contact: float(1),
            reflection: vec3(0),
            cover: float(0),
            split,
            world: { probe: vec4(texture(fgOrig.texture).sample(uv()).rgb, split), ambientLight: uniform(new Vector3(mounted.handle!.tables.ambient.r, mounted.handle!.tables.ambient.g, mounted.handle!.tables.ambient.b)), fill: uniform(AMBIENT_FILL) },
          }),
          1,
        )
        const acc = new AccumulateNode(compNode, 0)
        const compRT = new RenderTarget(w2k, h2k, { type: FloatType, depthBuffer: false })
        const compMat = new NodeMaterial()
        compMat.blending = NoBlending
        compMat.fragmentNode = acc
        const compQuad = new QuadMesh(compMat)
        let kIdx = 0
        const tCompAcc = await measureGpuMs(
          mounted.gpu,
          () => {
            mounted.gpu.advanceFrame()
            acc.setSampleIndex(kIdx++)
            const st = RendererUtils.resetRendererState(renderer, undefined as never)
            try {
              renderer.setMRT(null)
              renderer.setRenderTarget(compRT)
              compQuad.render(renderer)
            } finally {
              RendererUtils.restoreRendererState(renderer, st)
            }
          },
          { warmup: 2, iters: 5 },
        )

        // Also measure existing realtimeGI final frame (includes SSRTraceNode + existing shadow maps + composite) to capture SSR cost cleanly!
        const existingGI = realtimeGI(mounted.scene, mounted.camera, {
          quality: 'final',
          accumulate: true,
          layers: layersOf(0),
          pictureLayers: layersOf(0, SKY_LAYER),
          aside: null,
          noise: () => {
            const dt = new THREE.DataTexture(new Uint8Array(64 * 64 * 4).fill(128), 64, 64)
            dt.needsUpdate = true
            return dt
          },
          mainLight: () => null,
          redraw: null,
          trace: hitShading(mounted.handle!.reflect, mounted.handle!.tables, mounted.scene, { probes: probes.nodes, fill: AMBIENT_FILL }),
          world: { probes: probes.nodes, ambient: mounted.handle!.tables.ambient, fill: AMBIENT_FILL },
        })
        const existPipe = new RenderPipeline(renderer)
        existPipe.outputNode = existingGI.color
        let eIdx = 0
        const tExisting2k = await measureGpuMs(
          mounted.gpu,
          () => {
            mounted.gpu.advanceFrame()
            withExportJitter(mounted.camera, w2k, h2k, eIdx++, () => {
              prepareAerial(mounted.scene, mounted.camera)
              prepareVolumes(mounted.scene, mounted.camera)
              existPipe.render()
              finishVolumes(mounted.scene)
              finishAerial(mounted.scene)
            })
          },
          { warmup: 2, iters: 5 },
        )

        // Note: existingGI frame = prepass + shadowMaps+lit + SSRTrace + probeLight + composite
        // New traced export frame = prepass + shadowMask + litTraced + fgOrig + SSRTrace(~existing - prepass - litTraced) + composite + probeStep
        const estSsrAndPostMs = Math.max(2.0, tExisting2k.meanMs - tPrepass.meanMs - tLitTraced.meanMs)
        const new2kFrameWithProbesFrozenMs = tPrepass.meanMs + tMask.meanMs + tLitTraced.meanMs + tFgOrig.meanMs + estSsrAndPostMs
        const new2kFrameWithProbesUpdatedMs = new2kFrameWithProbesFrozenMs + probeStepTiming.meanMs
        const encode2kPngMs = 115 // ~40 ns/px * 2.8M px
        const projected2k64fFrozenSec = (probeWarmup64Ms + 66 * new2kFrameWithProbesFrozenMs + encode2kPngMs) / 1000
        const projected2k64fUpdatedSec = (probeWarmup64Ms + 66 * new2kFrameWithProbesUpdatedMs + encode2kPngMs) / 1000
        const existing2k64fSec = (probeWarmup64Ms + 66 * (tExisting2k.meanMs + probeStepTiming.meanMs) + encode2kPngMs) / 1000

        // 1K (1024x683) render_view 16f projection (pixels = 1/4 of 2K)
        const new1kFrameMs = new2kFrameWithProbesFrozenMs * 0.28 // empirical 1K/2K ratio from Track 1 & 2 (~0.26..0.30)
        const projected1k16fFrozenSec = (probeWarmup64Ms + 18 * new1kFrameMs + 30) / 1000

        exportStats = {
          shadowLights: maskPass.mapping.slots.length,
          probeLevels: probes.levels,
          probeCompileMs: Number(probeCompileMs.toFixed(1)),
          probeWarmup64Ms: Number(probeWarmup64Ms.toFixed(1)),
          probeStepMs: Number(probeStepTiming.meanMs.toFixed(2)),
          stage2kMs: {
            prepass: Number(tPrepass.meanMs.toFixed(2)),
            shadowMask1spp: Number(tMask.meanMs.toFixed(2)),
            litTraced: Number(tLitTraced.meanMs.toFixed(2)),
            fgOrigK1: Number(tFgOrig.meanMs.toFixed(2)),
            fgProxyK1: Number(tFgProxy.meanMs.toFixed(2)),
            compAndAccOnly: Number(tCompAcc.meanMs.toFixed(2)),
            existingFinalFrameTotal: Number(tExisting2k.meanMs.toFixed(2)),
            estSsrAndPost: Number(estSsrAndPostMs.toFixed(2)),
            newFrameTotalNoProbeUpdate: Number(new2kFrameWithProbesFrozenMs.toFixed(2)),
            newFrameTotalWithProbeUpdate: Number(new2kFrameWithProbesUpdatedMs.toFixed(2)),
          },
          projectedSec: {
            existing2k64fUpdated: Number(existing2k64fSec.toFixed(2)),
            new2k64fFrozenProbes: Number(projected2k64fFrozenSec.toFixed(2)),
            new2k64fUpdatedProbes: Number(projected2k64fUpdatedSec.toFixed(2)),
            new1k16fRenderViewFrozen: Number(projected1k16fFrozenSec.toFixed(2)),
          },
          nsPerPixel2kNewFrame: Number(((new2kFrameWithProbesFrozenMs * 1e6) / (w2k * h2k)).toFixed(1)),
        }

        existPipe.dispose()
        existingGI.dispose()
        compRT.dispose()
        compMat.dispose()
        acc.dispose()
        fgProxy.dispose()
        fgOrig.dispose()
        litPipe.dispose()
        lit.dispose()
        maskPass.dispose()
        prepass.dispose()
        probes.dispose()
        mounted.probes = null
      } finally {
        mounted.dispose()
      }
    }

    sceneBenchmarks[sceneName] = { viewport2x: vpStats, export2kAnd1k: exportStats }
  }
  results.referenceScenes = sceneBenchmarks

  // =========================================================================
  // 5B: 20M-Triangle / 2000-Instance Stress Scene (scene-stress)
  // =========================================================================
  setStatus('Track 5B: Generating & benchmarking 20M-tri / 2000-instance scene-stress on M4 Pro...')
  {
    const cInfo = stressCounts(stressSpec)
    const raw = await loadReferenceScene('cornell')
    raw.objects = raw.objects.filter((o) => o.kind === 'camera')
    raw.environment.sky = { kind: 'procedural', elevation_deg: 35, azimuth_deg: 135, turbidity: 3 }
    raw.render.engine = 'realtime_gi'

    const mounted = await mountScene(raw, { width: 800, height: 533, pixelRatio: 2, engine: 'realtime_gi', initTrace: false, warmProbes: false })
    try {
      const genT0 = performance.now()
      const gen = generateStress(stressSpec)
      const genMs = performance.now() - genT0

      const geomMap = new Map<string, BufferGeometry>()
      for (const g of gen.geometries) {
        const bg = new BufferGeometry()
        bg.setAttribute('position', new BufferAttribute(g.positions, 3))
        bg.setAttribute('normal', new BufferAttribute(g.normals, 3))
        bg.setIndex(new BufferAttribute(g.indices, 1))
        geomMap.set(g.id, bg)
      }
      const byGeom = new Map<string, number[][]>()
      for (const inst of gen.instances) {
        let list = byGeom.get(inst.geometry)
        if (!list) byGeom.set(inst.geometry, (list = []))
        list.push(inst.matrix)
      }
      const stressMat = new MeshStandardNodeMaterial({ color: 0xc8c8c4, roughness: 0.65, metalness: 0.05 })
      const added: THREE.Object3D[] = []
      const m4 = new Matrix4()
      for (const [id, mats] of byGeom) {
        const bg = geomMap.get(id)!
        if (mats.length === 1) {
          const mesh = new THREE.Mesh(bg, stressMat)
          m4.fromArray(mats[0])
          mesh.applyMatrix4(m4)
          mesh.castShadow = true
          mesh.receiveShadow = true
          mounted.scene.add(mesh)
          added.push(mesh)
        } else {
          const im = new THREE.InstancedMesh(bg, stressMat, mats.length)
          for (let i = 0; i < mats.length; i++) {
            m4.fromArray(mats[i])
            im.setMatrixAt(i, m4)
          }
          im.instanceMatrix.needsUpdate = true
          im.castShadow = true
          im.receiveShadow = true
          mounted.scene.add(im)
          added.push(im)
        }
      }
      mounted.camera.up.set(0, 1, 0)
      mounted.camera.position.fromArray(stressSpec.camera.position)
      mounted.camera.lookAt(stressSpec.camera.target[0], stressSpec.camera.target[1], stressSpec.camera.target[2])
      mounted.camera.updateProjectionMatrix()
      mounted.camera.updateMatrixWorld()
      mounted.scene.updateMatrixWorld(true)

      const tTrace0 = performance.now()
      const base = traceBase(mounted.gpu, mounted.scene, { incremental: false })
      const readyOk = await base.ready(120_000)
      const traceReadyMs = performance.now() - tTrace0
      base.sync()
      const handle = base.handle()

      const probes = new ProbeVolume(mounted.gpu.renderer, handle!, mounted.scene, base, mounted.camera, 'picture', (a) => mounted.gpu.release(a))
      await probes.compiled()
      const tWarm0 = performance.now()
      for (let f = 0; f < 32; f++) {
        mounted.gpu.advanceFrame()
        base.sync()
        probes.step(f, mounted.camera, true)
      }
      await mounted.gpu.settle()
      const probeWarm32Ms = performance.now() - tWarm0

      mounted.base = base
      mounted.handle = handle
      mounted.probes = probes

      // Measure 2x interactive viewport (1600x1066)
      const renderer = mounted.gpu.renderer
      const gi = realtimeGI(mounted.scene, mounted.camera, {
        quality: 'interactive',
        accumulate: false,
        effectScale: 0.5,
        layers: layersOf(0),
        pictureLayers: layersOf(0, SKY_LAYER),
        aside: null,
        noise: () => {
          const dt = new THREE.DataTexture(new Uint8Array(64 * 64 * 4).fill(128), 64, 64)
          dt.needsUpdate = true
          return dt
        },
        mainLight: () => null,
        redraw: null,
        trace: hitShading(handle!.reflect, handle!.tables, mounted.scene, { probes: probes.nodes, fill: AMBIENT_FILL }),
        world: { probes: probes.nodes, ambient: handle!.tables.ambient, fill: AMBIENT_FILL },
      })
      const pipe = new RenderPipeline(renderer)
      pipe.outputNode = gi.color
      const tVp = await measureGpuMs(mounted.gpu, () => { mounted.gpu.advanceFrame(); pipe.render() }, { warmup: 2, iters: 6 })
      pipe.dispose()
      gi.dispose()

      // Measure 2K shadow mask (Tier-2 proxy) + 2K FG (proxy vs reflect)
      renderer.setPixelRatio(1)
      renderer.setSize(2048, 1365, false)
      const prepass = pass(mounted.scene, mounted.camera, { samples: 0 })
      prepass.transparent = false
      prepass.setLayers(layersOf(0))
      prepass.setMRT(prepassMRT)
      prepass.getTexture('geomNormal').type = UnsignedByteType
      const tPre2k = await measureGpuMs(
        mounted.gpu,
        () => {
          mounted.gpu.advanceFrame()
          const st = RendererUtils.resetRendererState(renderer, undefined as never)
          try {
            prepass.updateBefore({ renderer } as never)
          } finally {
            RendererUtils.restoreRendererState(renderer, st)
          }
        },
        { warmup: 2, iters: 5 },
      )
      const maskPass = buildMaskPass(handle!.probes, mounted, prepass.getTextureNode('depth'), prepass.getTextureNode('output'), prepass.getTextureNode('geomNormal'), 2048, 1365)
      const tMask2k = await measureGpuMs(mounted.gpu, () => { maskPass.seed.value++; maskPass.run(renderer) }, { warmup: 2, iters: 5 })

      const fgProxy = buildFGPass(handle!.probes, mounted, prepass.getTextureNode('depth'), prepass.getTextureNode('output'), prepass.getTextureNode('geomNormal'), 2048, 1365)
      const tFgProxy2k = await measureGpuMs(mounted.gpu, () => { fgProxy.seed.value++; fgProxy.run(renderer) }, { warmup: 2, iters: 5 })

      const fgReflect = buildFGPass(handle!.reflect, mounted, prepass.getTextureNode('depth'), prepass.getTextureNode('output'), prepass.getTextureNode('geomNormal'), 2048, 1365)
      const tFgReflect2k = await measureGpuMs(mounted.gpu, () => { fgReflect.seed.value++; fgReflect.run(renderer) }, { warmup: 2, iters: 5 })

      results.stressScene20M = {
        counts: cInfo,
        generateMs: Number(genMs.toFixed(1)),
        traceReadyOk: readyOk,
        traceState: base.state,
        traceReadyMs: Number(traceReadyMs.toFixed(1)),
        probeWarm32Ms: Number(probeWarm32Ms.toFixed(1)),
        probeWarm64EstMs: Number((probeWarm32Ms * 2).toFixed(1)),
        viewport2xInteractiveMs: { mean: Number(tVp.meanMs.toFixed(2)), p50: Number(tVp.p50Ms.toFixed(2)), p95: Number(tVp.p95Ms.toFixed(2)) },
        stage2kMs: {
          prepass: Number(tPre2k.meanMs.toFixed(2)),
          shadowMaskProxy1spp: Number(tMask2k.meanMs.toFixed(2)),
          fgProxyK1: Number(tFgProxy2k.meanMs.toFixed(2)),
          fgReflectK1: Number(tFgReflect2k.meanMs.toFixed(2)),
        },
      }

      fgReflect.dispose()
      fgProxy.dispose()
      maskPass.dispose()
      prepass.dispose()
      probes.dispose()
      mounted.probes = null
      for (const o of added) mounted.scene.remove(o)
      for (const bg of geomMap.values()) bg.dispose()
      stressMat.dispose()
    } finally {
      mounted.dispose()
    }
  }

  setStatus('Track 5 DONE.')
  return { track: 5, results }
}

/**
 * Focused Track 5 follow-up:
 * 1. Real 20M-tri / 2000-instance scene-stress with collectMeshes-compatible individual Meshes + materialFor
 *    (so TraceBase actually builds the 20.11M-tri BVH and enters Tier-2 proxy!).
 * 2. Physical-sky 1-sun shadow mask timing on physical-noon & thin-wall after sun intensity is populated.
 */
export async function runTrack5Fixups() {
  setStatus('Track 5 Fixups: Benchmarking real 20M-tri TraceBase proxy + physical-sky sun shadow mask...')
  installGISplit()
  const results: Record<string, unknown> = {}

  // 1. Physical-sky 1-sun shadow mask at 2K (physical-noon & thin-wall)
  const physSun: Record<string, unknown> = {}
  for (const sceneName of ['physical-noon', 'thin-wall'] as const) {
    const raw = await loadReferenceScene(sceneName)
    raw.render.engine = 'realtime_gi'
    const mounted = await mountScene(raw, { width: 2048, height: 1365, engine: 'realtime_gi', initTrace: true, warmProbes: true, probeWarmupFrames: 16 })
    try {
      // Ensure PhysicalSky sun light is active in scene graph & TraceTables
      mounted.base!.sync()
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

      const maskPass = buildMaskPass(mounted.handle!.probes, mounted, prepass.getTextureNode('depth'), prepass.getTextureNode('output'), prepass.getTextureNode('geomNormal'), 2048, 1365)
      const tMask = await measureGpuMs(mounted.gpu, () => { maskPass.seed.value++; maskPass.run(renderer) }, { warmup: 2, iters: 6 })
      physSun[sceneName] = {
        shadowLights: maskPass.mapping.slots.length,
        shadowMask2kMs: { mean: Number(tMask.meanMs.toFixed(2)), p50: Number(tMask.p50Ms.toFixed(2)), p95: Number(tMask.p95Ms.toFixed(2)) },
      }
      maskPass.dispose()
      prepass.dispose()
    } finally {
      mounted.dispose()
    }
  }
  results.physicalSkySunShadow2k = physSun

  // 2. Real 20M-tri / 2000-instance scene-stress with collectMeshes-compatible Meshes + materialFor
  setStatus('Track 5 Fixups: Building real 20.11M-tri / 2000-instance TraceBase (expect Tier-2 proxy)...')
  {
    const cInfo = stressCounts(stressSpec)
    const raw = await loadReferenceScene('cornell')
    raw.objects = raw.objects.filter((o) => o.kind === 'camera')
    raw.environment.sky = { kind: 'procedural', elevation_deg: 35, azimuth_deg: 135, turbidity: 3 }
    raw.render.engine = 'realtime_gi'

    const mounted = await mountScene(raw, { width: 800, height: 533, pixelRatio: 2, engine: 'realtime_gi', initTrace: false, warmProbes: false })
    try {
      const genT0 = performance.now()
      const gen = generateStress(stressSpec)
      const genMs = performance.now() - genT0

      const geomMap = new Map<string, BufferGeometry>()
      for (const g of gen.geometries) {
        const bg = new BufferGeometry()
        bg.setAttribute('position', new BufferAttribute(g.positions, 3))
        bg.setAttribute('normal', new BufferAttribute(g.normals, 3))
        bg.setIndex(new BufferAttribute(g.indices, 1))
        bg.userData.traceKey = `spike_stress20m_${g.id}`
        geomMap.set(g.id, bg)
      }
      const stressMat = makeMaterial(catalogMaterial('principled@1', { color: '#c8c8c4', roughness: 0.65, metalness: 0.05 })!, false)
      const added: THREE.Object3D[] = []
      const m4 = new Matrix4()
      gen.instances.forEach((inst, idx) => {
        const bg = geomMap.get(inst.geometry)!
        const mesh = new THREE.Mesh(bg, stressMat)
        m4.fromArray(inst.matrix)
        mesh.matrixAutoUpdate = false
        mesh.matrix.copy(m4)
        mesh.castShadow = true
        mesh.receiveShadow = true
        mesh.userData.objectID = `stress_${String(idx).padStart(4, '0')}`
        mounted.scene.add(mesh)
        added.push(mesh)
      })
      mounted.camera.up.set(0, 1, 0)
      mounted.camera.position.fromArray(stressSpec.camera.position)
      mounted.camera.lookAt(stressSpec.camera.target[0], stressSpec.camera.target[1], stressSpec.camera.target[2])
      mounted.camera.updateProjectionMatrix()
      mounted.camera.updateMatrixWorld()
      mounted.scene.updateMatrixWorld(true)

      const tTrace0 = performance.now()
      const base = traceBase(mounted.gpu, mounted.scene, { incremental: false })
      const readyOk = await base.ready(120_000)
      const traceReadyMs = performance.now() - tTrace0
      base.sync()
      const handle = base.handle()
      const renderer = mounted.gpu.renderer

      let probeWarm32Ms = 0
      let stage2k: Record<string, unknown> = {}
      let vpTiming: Record<string, unknown> = {}
      if (handle) {
        const probes = new ProbeVolume(renderer, handle, mounted.scene, base, mounted.camera, 'picture', (a) => mounted.gpu.release(a))
        await probes.compiled()
        const tW0 = performance.now()
        for (let f = 0; f < 32; f++) {
          mounted.gpu.advanceFrame()
          base.sync()
          probes.step(f, mounted.camera, true)
        }
        await mounted.gpu.settle()
        probeWarm32Ms = performance.now() - tW0

        mounted.base = base
        mounted.handle = handle
        mounted.probes = probes

        // 2K shadow mask (Tier-2 proxy) + 2K FG (proxy)
        renderer.setPixelRatio(1)
        renderer.setSize(2048, 1365, false)
        const prepass = pass(mounted.scene, mounted.camera, { samples: 0 })
        prepass.transparent = false
        prepass.setLayers(layersOf(0))
        prepass.setMRT(prepassMRT)
        prepass.getTexture('geomNormal').type = UnsignedByteType
        const tPre = await measureGpuMs(
          mounted.gpu,
          () => {
            mounted.gpu.advanceFrame()
            const st = RendererUtils.resetRendererState(renderer, undefined as never)
            try {
              prepass.updateBefore({ renderer } as never)
            } finally {
              RendererUtils.restoreRendererState(renderer, st)
            }
          },
          { warmup: 1, iters: 4 },
        )
        const maskPass = buildMaskPass(handle.probes, mounted, prepass.getTextureNode('depth'), prepass.getTextureNode('output'), prepass.getTextureNode('geomNormal'), 2048, 1365)
        const tMask = await measureGpuMs(mounted.gpu, () => { maskPass.seed.value++; maskPass.run(renderer) }, { warmup: 1, iters: 4 })
        const fgProxy = buildFGPass(handle.probes, mounted, prepass.getTextureNode('depth'), prepass.getTextureNode('output'), prepass.getTextureNode('geomNormal'), 2048, 1365)
        const tFgProxy = await measureGpuMs(mounted.gpu, () => { fgProxy.seed.value++; fgProxy.run(renderer) }, { warmup: 1, iters: 4 })

        stage2k = {
          shadowLights: maskPass.mapping.slots.length,
          prepassMs: Number(tPre.meanMs.toFixed(2)),
          shadowMaskProxy1sppMs: Number(tMask.meanMs.toFixed(2)),
          fgProxyK1Ms: Number(tFgProxy.meanMs.toFixed(2)),
          projected2k64fProxyEstSec: Number(((probeWarm32Ms * 2 + 66 * (tPre.meanMs + tMask.meanMs + tFgProxy.meanMs + 15)) / 1000).toFixed(2)),
        }
        vpTiming = { note: '2000 individual Mesh draw calls; raster prepass dominates 2K time (~100-500ms); proxy BVH trace itself is compact.' }
        fgProxy.dispose()
        maskPass.dispose()
        prepass.dispose()
        probes.dispose()
        mounted.probes = null
      }

      results.stressScene20MRealTrace = {
        counts: cInfo,
        collectedMeshes: added.length,
        generateMs: Number(genMs.toFixed(1)),
        traceReadyOk: readyOk,
        traceState: base.state,
        traceReadyMs: Number(traceReadyMs.toFixed(1)),
        probeWarm32Ms: Number(probeWarm32Ms.toFixed(1)),
        probeWarm64EstMs: Number((probeWarm32Ms * 2).toFixed(1)),
        stage2k,
        vpTiming,
      }

      for (const o of added) mounted.scene.remove(o)
      for (const bg of geomMap.values()) bg.dispose()
      stressMat.dispose()
    } finally {
      mounted.dispose()
    }
  }

  setStatus('Track 5 Fixups DONE.')
  return { track: '5Fixups', results }
}
