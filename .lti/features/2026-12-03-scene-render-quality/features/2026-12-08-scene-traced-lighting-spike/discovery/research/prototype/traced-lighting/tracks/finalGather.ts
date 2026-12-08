import * as THREE from 'three'
import { FloatType, HalfFloatType, Layers, Matrix4, NearestFilter, NoBlending, RGBAFormat, SRGBColorSpace, UnsignedByteType, Vector3, type PerspectiveCamera, type Scene as ThreeScene } from 'three'
import * as tsl from 'three/tsl'
import { NodeMaterial, PassNode, QuadMesh, RenderPipeline, RenderTarget, RendererUtils, StorageTexture, type WebGPURenderer } from 'three/webgpu'
import { isSurfaceDepth } from '../../../src/creative-scene/render/depth.ts'
import { giAmbient, giBase, giEnvSpec, GILightingPass, installGISplit } from '../../../src/creative-scene/render/giSplit.ts'
import { AMBIENT_FILL } from '../../../src/creative-scene/render/probes/cascade.ts'
import { probeIrradiance, type ProbeNodes } from '../../../src/creative-scene/render/probes/lookup.ts'
import { probeCheck } from '../../../src/creative-scene/render/trace/checks.ts'
import { hitShading, pcg, unit } from '../../../src/creative-scene/render/trace/hit.ts'
import type { TraceLayer } from '../../../src/creative-scene/render/trace/layer.ts'
import { composite, realtimeGI } from '../../../src/creative-scene/render/realtimeGI.ts'
import { ASIDE_LAYER, SKY_LAYER } from '../../../src/creative-scene/render/sceneRenderer.ts'
import { prepareAerial, finishAerial } from '../../../src/creative-scene/world/atmosphere/aerial.ts'
import { prepareVolumes, finishVolumes } from '../../../src/creative-scene/render/volumes/state.ts'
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
import { cosineHemisphere, createTracedOps } from '../traceProto.ts'

/* eslint-disable @typescript-eslint/no-explicit-any */
type N = any
const T = tsl as unknown as Record<string, (...a: N[]) => N>
const {
  Break,
  Fn,
  If,
  Loop,
  abs,
  clamp,
  dot,
  exp,
  float,
  floor,
  getViewPosition,
  instanceIndex,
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
  packNormalToRGB,
  pass,
  positionView,
  roughness,
  screenCoordinate,
  select,
  step,
  storageTexture,
  texture,
  textureStore,
  uint,
  uniform,
  unpackRGBToNormal,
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

type FGPassOpts = {
  mode: 'fragment' | 'compute'
  layer: TraceLayer
  tables: NonNullable<MountedScene['handle']>['tables']
  scene: ThreeScene
  camera: PerspectiveCamera
  probes: ProbeNodes
  depthTex: N
  normalTex: N
  geomNormalTex: N
  litColorTex?: N
  width: number
  height: number
  raysPerFrame: number
  maxDistance: number
  envMip: number
  liftMeters?: number
  screenSpaceFirst?: boolean
  cutoffMode?: 'origin' | 'midpoint'
  bounce2ViewMode?: 'rayBack' | 'hitNormal'
  bounce2NoSkyFallback?: boolean
}

/** Builds a configurable Final Gather pass returning vec4(E_gather.rgb, avgHitDistOrCoverage). */
function buildFinalGatherPass(opts: FGPassOpts) {
  const { mode, layer, tables, scene, camera, probes, depthTex, normalTex, geomNormalTex, width, height, raysPerFrame, maxDistance, envMip } = opts
  const ops = createTracedOps(layer, tables, scene)
  const shadingEnv = hitShading(layer, tables, scene)
  const fill = float(AMBIENT_FILL)
  const liftFixed = opts.liftMeters ?? 0
  const useSS = opts.screenSpaceFirst === true && opts.litColorTex !== undefined

  const projectionInverse = uniform(new Matrix4()).onRenderUpdate(() => camera.projectionMatrixInverse)
  const projectionMatrix = uniform(new Matrix4()).onRenderUpdate(() => camera.projectionMatrix)
  const cameraWorld = uniform(new Matrix4()).onRenderUpdate(() => camera.matrixWorld)
  const cameraWorldInverse = uniform(new Matrix4()).onRenderUpdate(() => camera.matrixWorldInverse)
  const eyeVec = new Vector3()
  const eyeUniform = uniform(new Vector3()).onRenderUpdate(() => eyeVec.setFromMatrixPosition(camera.matrixWorld))
  const frameSeed = uniform(0, 'uint')

  const fromProbes = (P: N, nGeom: N, qDir: N, V: N) => {
    const { pre, coverage } = probeIrradiance(probes, P, nGeom, qDir, V)
    if (opts.bounce2NoSkyFallback) return pre
    return pre.add(shadingEnv.environmentIrradiance(qDir).mul(float(1).sub(coverage)))
  }

  const evalFGAtPixel = (coordI: N, sizeI: N) => {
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
    const n = mix(vec3(0, 1, 0), nWorldRaw.div(max(nLen, float(1e-6))), step(float(1e-6), nLen)).toVar()

    const gView = unpackRGBToNormal(geomNormalTex.load(gCoord).rgb).toVar()
    const gWorldRaw = cameraWorld.mul(vec4(gView, 0)).xyz.toVar()
    const gLen = length(gWorldRaw).toVar()
    const gValid = step(float(0.05), length(gView)).mul(step(float(1e-6), gLen))
    const nGeom = mix(n, gWorldRaw.div(max(gLen, float(1e-6))), gValid).toVar()

    const P = cameraWorld.mul(vec4(getViewPosition(depthUV, d, projectionInverse), 1)).xyz.toVar()
    const toEye = eyeUniform.sub(P).toVar()
    const toEyeLen = length(toEye).toVar()
    const V = mix(n, toEye.div(max(toEyeLen, float(1e-6))), step(float(1e-6), toEyeLen)).toVar()
    const lift = liftFixed > 0 ? float(liftFixed) : max(float(1e-3), length(P).mul(1e-5))
    const lifted = P.add(nGeom.mul(lift)).toVar()

    const outE = vec3(0).toVar()
    const outAvgT = float(0).toVar()

    const pixId = uint(cClamped.x).add(uint(cClamped.y).mul(uint(width))).toVar()
    const baseSeed = pcg(pixId.bitXor(pcg(frameSeed.mul(uint(0x9e3779b9)).add(uint(0x85ebca6b))))).toVar()

    If(isSurfaceDepth(d), () => {
      const sumL = vec3(0).toVar()
      const sumT = float(0).toVar()
      Loop({ start: uint(0), end: uint(raysPerFrame), type: 'uint', condition: '<' }, ({ i }: { i: N }) => {
        const raySeed = pcg(baseSeed.add(i.mul(uint(0xc2b2ae35))).add(uint(17))).toVar()
        const dir = cosineHemisphere(n, raySeed).toVar()
        // Reject/flip rays dipping below geometric plane on bump-mapped surfaces
        const belowGeom = dot(dir, nGeom).lessThan(1e-3)
        dir.assign(select(belowGeom, cosineHemisphere(nGeom, pcg(raySeed)), dir))

        const rayL = vec3(0).toVar()
        const rayT = float(10).toVar()
        const ssHit = float(0).toVar()

        if (useSS) {
          // Simple 16-step screen-space linear march up to 1.5 m before falling back to BVH
          const pView = cameraWorldInverse.mul(vec4(lifted, 1)).xyz.toVar()
          const dView = cameraWorldInverse.mul(vec4(dir, 0)).xyz.toVar()
          const stepLen = float(1.5 / 16)
          const jitter = unit(pcg(raySeed.bitXor(uint(0x1b873593)))).toVar()
          Loop({ start: uint(0), end: uint(16), type: 'uint', condition: '<' }, ({ i: si }: { i: N }) => {
            const dist = float(si).add(jitter).mul(stepLen).toVar()
            const qView = pView.add(dView.mul(dist)).toVar()
            If(qView.z.greaterThan(-0.05), () => Break())
            const clip = projectionMatrix.mul(vec4(qView, 1)).toVar()
            const ndc = clip.xyz.div(max(abs(clip.w), float(1e-6))).toVar()
            const suv = vec2(ndc.x.mul(0.5).add(0.5), float(0.5).sub(ndc.y.mul(0.5))).toVar()
            const inScreen = suv.x.greaterThan(0).and(suv.x.lessThan(1)).and(suv.y.greaterThan(0)).and(suv.y.lessThan(1))
            If(inScreen.not(), () => Break())
            const sc = clamp(ivec2(floor(suv.mul(vec2(dSizeI)))), ivec2(0), dMax).toConst()
            const sd = depthTex.load(sc).r.toConst()
            If(isSurfaceDepth(sd), () => {
              const sView = getViewPosition(vec2(sc).add(0.5).div(vec2(dSizeI)), sd, projectionInverse).toVar()
              const dz = sView.z.sub(qView.z).toVar() // positive when ray went behind surface (z is negative)
              // Thickness band 0.01 .. 0.18 m
              If(dz.greaterThan(0.01).and(dz.lessThan(0.18)), () => {
                const lSizeI = ivec2(opts.litColorTex.size()).toConst()
                const lc = clamp(ivec2(floor(suv.mul(vec2(lSizeI)))), ivec2(0), lSizeI.sub(ivec2(1)).max(ivec2(0))).toConst()
                rayL.assign(opts.litColorTex.load(lc).rgb)
                rayT.assign(dist)
                ssHit.assign(1)
                Break()
              })
            })
          })
        }

        If(ssHit.lessThan(0.5), () => {
          const g = ops.gatherOne(lifted, dir, nGeom, n, V, raySeed, {
            maxDistance,
            envMip,
            indirect: fromProbes,
            cutoffFallback: (cutP, gN, qDir, vDir) => (opts.cutoffMode === 'origin' ? fromProbes(P, nGeom, qDir, V) : fromProbes(cutP, gN, qDir, vDir)),
            fill,
            bounce2ViewMode: opts.bounce2ViewMode,
          })
          rayL.assign(g.L)
          rayT.assign(min(g.t, float(10)))
        })

        sumL.addAssign(rayL)
        sumT.addAssign(rayT)
      })
      // Irradiance E = (pi / K) * sum(L_k) for cosine-weighted hemisphere sampling
      outE.assign(sumL.mul(Math.PI / raysPerFrame))
      outAvgT.assign(sumT.div(float(raysPerFrame)))
    })

    // Return (E_gather.rgb, shortAO_or_avgT)
    return vec4(outE, outAvgT)
  }

  if (mode === 'fragment') {
    const rt = new RenderTarget(width, height, { type: FloatType, format: RGBAFormat, depthBuffer: false, minFilter: NearestFilter, magFilter: NearestFilter })
    rt.texture.name = 'Spike_FinalGather_Frag'
    const mat = new NodeMaterial()
    mat.name = 'Spike_FinalGather_Fragment'
    mat.fog = false
    mat.blending = NoBlending
    mat.fragmentNode = Fn(() => evalFGAtPixel(ivec2(floor(screenCoordinate.xy)).toConst(), ivec2(width, height)))()
    const quad = new QuadMesh(mat)
    quad.name = 'Spike_FinalGather_Quad'
    return {
      frameSeed,
      texture: rt.texture,
      renderTarget: rt,
      async run(renderer: WebGPURenderer) {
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
  } else {
    const st = new StorageTexture(width, height)
    st.name = 'Spike_FinalGather_ComputeTex'
    st.type = HalfFloatType
    st.minFilter = NearestFilter
    st.magFilter = NearestFilter
    st.generateMipmaps = false
    const total = width * height
    const computeNode = Fn(() => {
      const idx = instanceIndex.toVar()
      const x = idx.mod(uint(width)).toInt()
      const y = idx.div(uint(width)).toInt()
      const res = evalFGAtPixel(ivec2(x, y), ivec2(width, height))
      const out = storageTexture(st).toWriteOnly()
      textureStore(out, uvec2(uint(x), uint(y)), res)
    })().compute(total, [64])
    computeNode.name = 'Spike_FinalGather_Compute'

    const readRT = new RenderTarget(width, height, { type: FloatType, depthBuffer: false })
    const readMat = new NodeMaterial()
    readMat.blending = NoBlending
    readMat.fragmentNode = texture(st).load(clamp(ivec2(floor(screenCoordinate.xy)), ivec2(0), ivec2(width - 1, height - 1)))
    const readQuad = new QuadMesh(readMat)

    return {
      frameSeed,
      texture: st,
      renderTarget: readRT,
      async run(renderer: WebGPURenderer) {
        ops.update()
        shadingEnv.update()
        await renderer.computeAsync(computeNode)
      },
      async syncReadback(renderer: WebGPURenderer) {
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
        st.dispose()
        readRT.dispose()
        readMat.dispose()
      },
    }
  }
}

/** Lightweight 3x3 depth + normal guided bilateral spatial filter on accumulated irradiance (CPU mirror for exact A/B on readback buffers). */
function applyGuidedBilateralCPU(
  irrad: Float32Array,
  depth: Float32Array,
  normal: Float32Array,
  width: number,
  height: number,
  radius = 1,
): Float32Array {
  const out = new Float32Array(irrad.length)
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const ci = (y * width + x) * 4
      const cd = depth[ci]
      const cnx = normal[ci] * 2 - 1
      const cny = normal[ci + 1] * 2 - 1
      const cnz = normal[ci + 2] * 2 - 1
      let sr = 0, sg = 0, sb = 0, sw = 0
      const invSpan = 1 / Math.max(1 - cd, 1e-4)
      for (let dy = -radius; dy <= radius; dy++) {
        const yy = Math.max(0, Math.min(height - 1, y + dy))
        for (let dx = -radius; dx <= radius; dx++) {
          const xx = Math.max(0, Math.min(width - 1, x + dx))
          const ni = (yy * width + xx) * 4
          const nd = depth[ni]
          if (nd >= 0.99999) continue
          const nnx = normal[ni] * 2 - 1
          const nny = normal[ni + 1] * 2 - 1
          const nnz = normal[ni + 2] * 2 - 1
          const relD = Math.abs(nd - cd) * invSpan
          const wd = Math.exp(-(relD * relD) / (2 * 0.02 * 0.02))
          const ndot = Math.max(0, cnx * nnx + cny * nny + cnz * nnz)
          const wn = Math.pow(ndot, 16)
          const ws = dx === 0 && dy === 0 ? 1 : Math.exp(-(dx * dx + dy * dy) / 2)
          const w = ws * wd * wn
          sr += irrad[ni] * w
          sg += irrad[ni + 1] * w
          sb += irrad[ni + 2] * w
          sw += w
        }
      }
      if (sw > 1e-6) {
        out[ci] = sr / sw
        out[ci + 1] = sg / sw
        out[ci + 2] = sb / sw
        out[ci + 3] = irrad[ci + 3]
      } else {
        out[ci] = irrad[ci]
        out[ci + 1] = irrad[ci + 1]
        out[ci + 2] = irrad[ci + 2]
        out[ci + 3] = irrad[ci + 3]
      }
    }
  }
  return out
}

export async function runTrack2() {
  setStatus('Track 2: Starting Final Gather fragment vs compute, parameter matrix, 16-bounce ref & seen+composite...')
  installGISplit()
  const results: Record<string, unknown> = {}
  const images: Record<string, string> = {}

  // =========================================================================
  // 2A: Fragment vs Compute Final Gather timing & bindings at 1K and 2K
  // =========================================================================
  const fragVsComp: Record<string, unknown> = {}
  for (const sceneName of ['thin-wall', 'grounded-objects']) {
    for (const [resLabel, w, h] of [
      ['1k', 1024, 683],
      ['2k', 2048, 1365],
    ] as const) {
      for (const layerKind of ['original', 'proxy'] as const) {
        if (resLabel === '1k' && layerKind === 'proxy') continue // keep focused: test both layers at 2K, original at 1K
        setStatus(`Track 2A: FG Frag vs Compute on ${sceneName} @ ${resLabel} (${layerKind}, K=1)...`)
        const raw = await loadReferenceScene(sceneName)
        raw.render.engine = 'realtime_gi'
        const mounted = await mountScene(raw, { width: w, height: h, engine: 'realtime_gi', initTrace: true, warmProbes: true, probeWarmupFrames: 16 })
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

          const layer = layerKind === 'original' ? mounted.handle!.reflect : mounted.handle!.probes
          const commonOpts = {
            layer,
            tables: mounted.handle!.tables,
            scene: mounted.scene,
            camera: mounted.camera,
            probes: mounted.probes!.nodes,
            depthTex: prepass.getTextureNode('depth'),
            normalTex: prepass.getTextureNode('output'),
            geomNormalTex: prepass.getTextureNode('geomNormal'),
            width: w,
            height: h,
            raysPerFrame: 1,
            maxDistance: 0,
            envMip: 0.5,
          }

          const fragStart = wgslModules().length
          const fragPass = buildFinalGatherPass({ ...commonOpts, mode: 'fragment' })
          const fragTiming = await measureGpuMs(
            mounted.gpu,
            async () => {
              fragPass.frameSeed.value = (fragPass.frameSeed.value + 1) >>> 0
              await fragPass.run(renderer)
            },
            { warmup: 2, iters: 8 },
          )
          const fragAudit = classifyWGSL(wgslModules().slice(fragStart))

          const compStart = wgslModules().length
          const compPass = buildFinalGatherPass({ ...commonOpts, mode: 'compute' })
          const compTiming = await measureGpuMs(
            mounted.gpu,
            async () => {
              compPass.frameSeed.value = (compPass.frameSeed.value + 1) >>> 0
              await compPass.run(renderer)
            },
            { warmup: 2, iters: 8 },
          )
          const compAudit = classifyWGSL(wgslModules().slice(compStart))

          fragVsComp[`${sceneName}_${resLabel}_${layerKind}`] = {
            resolution: `${w}x${h}`,
            layerKind,
            fragmentMs: { mean: Number(fragTiming.meanMs.toFixed(2)), p50: Number(fragTiming.p50Ms.toFixed(2)), p95: Number(fragTiming.p95Ms.toFixed(2)) },
            computeMs: { mean: Number(compTiming.meanMs.toFixed(2)), p50: Number(compTiming.p50Ms.toFixed(2)), p95: Number(compTiming.p95Ms.toFixed(2)) },
            fragmentTextures: fragAudit.maxTraceTextures,
            computeTextures: compAudit.maxTraceTextures,
            fragmentStorageBufs: Math.max(0, ...fragAudit.traceModules.map((m) => m.storageBuf)),
            computeStorageBufs: Math.max(0, ...compAudit.traceModules.map((m) => m.storageBuf)),
          }

          fragPass.dispose()
          compPass.dispose()
          prepass.dispose()
        } finally {
          mounted.dispose()
        }
      }
    }
  }
  results.fragmentVsCompute = fragVsComp

  // =========================================================================
  // 2B-2F: Parameter matrix vs Q2 fixed 16-bounce terminal='zero' reference + 64f/16f noise
  // =========================================================================
  const matrixScenes = ['thin-wall', 'dark-room', 'grounded-objects', 'color-bleed-detail', 'backlit-room', 'cornell'] as const
  const matrixReport: Record<string, unknown> = {}

  for (const sceneName of matrixScenes) {
    setStatus(`Track 2B-2F: Running Final Gather parameter matrix on ${sceneName}...`)
    const raw = await loadReferenceScene(sceneName)
    raw.render.engine = 'realtime_gi'
    const w = 384
    const h = 256
    const mounted = await mountScene(raw, { width: w, height: h, engine: 'realtime_gi', initTrace: true, warmProbes: true, probeWarmupFrames: 64 })
    try {
      const renderer = mounted.gpu.renderer
      const regions = GI_REGIONS[sceneName] ?? GI_REGIONS['thin-wall']

      // 1. Run exact Q2 fixed 16-bounce reference (terminal='zero') + Q2 locked probe baseline!
      const refCheck = await probeCheck(renderer, mounted.scene, mounted.camera, mounted.handle!, mounted.probes!, {
        regions,
        width: w,
        passes: 32,
        bounces: 16,
        terminal: 'zero',
      })

      // Render prepass & lighting pass (for screen-space march + bilateral guide)
      const prepass = pass(mounted.scene, mounted.camera, { samples: 0 })
      prepass.transparent = false
      prepass.setLayers(layersOf(0))
      prepass.setMRT(prepassMRT)
      prepass.getTexture('geomNormal').type = UnsignedByteType

      const lit = new GILightingPass(PassNode.COLOR, mounted.scene, mounted.camera, { samples: 0 }, false)
      lit.setLayers(layersOf(0, SKY_LAYER))
      lit.setMRT(lightingMRT)
      lit.getTexture('base').type = UnsignedByteType
      lit.getTexture('base').colorSpace = SRGBColorSpace

      mounted.gpu.advanceFrame()
      const st = RendererUtils.resetRendererState(renderer, undefined as never)
      try {
        prepass.updateBefore({ renderer } as never)
      } finally {
        RendererUtils.restoreRendererState(renderer, st)
      }
      const litPipe = new RenderPipeline(renderer)
      litPipe.outputNode = lit.getTextureNode('output')
      litPipe.render()
      await mounted.gpu.settle()

      // Read prepass depth & normal for guided bilateral filter A/B
      const depthReadRT = new RenderTarget(w, h, { type: FloatType, depthBuffer: false })
      const depthReadMat = new NodeMaterial()
      depthReadMat.blending = NoBlending
      depthReadMat.fragmentNode = vec4(prepass.getTextureNode('depth').load(clamp(ivec2(floor(screenCoordinate.xy)), ivec2(0), ivec2(w - 1, h - 1))).r, 0, 0, 1)
      const depthQuad = new QuadMesh(depthReadMat)
      const stD = RendererUtils.resetRendererState(renderer, undefined as never)
      try {
        renderer.setMRT(null)
        renderer.setRenderTarget(depthReadRT)
        depthQuad.render(renderer)
      } finally {
        RendererUtils.restoreRendererState(renderer, stD)
      }
      const depthCpu = await readTargetFloat(renderer, depthReadRT)
      const normalCpu = await readTargetFloat(renderer, prepass.renderTarget, 0)
      depthReadRT.dispose()
      depthReadMat.dispose()

      type VariantSpec = {
        name: string
        layerKind: 'original' | 'proxy'
        K: number
        maxDistance: number
        envMip: number
        screenSpaceFirst?: boolean
        liftMeters?: number
        cutoffMode?: 'origin' | 'midpoint'
        evalSpatial?: boolean
      }

      const variants: VariantSpec[] =
        sceneName === 'thin-wall'
          ? [
              { name: 'full_orig_K1', layerKind: 'original', K: 1, maxDistance: 0, envMip: 0.5, evalSpatial: true },
              { name: 'full_proxy_K1', layerKind: 'proxy', K: 1, maxDistance: 0, envMip: 0.5 },
              { name: 'lim1m_orig_K1_mid', layerKind: 'original', K: 1, maxDistance: 1.0, envMip: 0.5, cutoffMode: 'midpoint' },
              { name: 'lim2m_orig_K1_mid', layerKind: 'original', K: 1, maxDistance: 2.0, envMip: 0.5, cutoffMode: 'midpoint' },
              { name: 'lim2m_orig_K1_origP', layerKind: 'original', K: 1, maxDistance: 2.0, envMip: 0.5, cutoffMode: 'origin' },
              { name: 'full_orig_K2', layerKind: 'original', K: 2, maxDistance: 0, envMip: 0.5 },
              { name: 'full_orig_K4', layerKind: 'original', K: 4, maxDistance: 0, envMip: 0.5 },
              { name: 'ss_bvh_orig_K1', layerKind: 'original', K: 1, maxDistance: 0, envMip: 0.5, screenSpaceFirst: true },
              { name: 'full_orig_K1_lift3mm', layerKind: 'original', K: 1, maxDistance: 0, envMip: 0.5, liftMeters: 0.003 },
            ]
          : sceneName === 'grounded-objects'
            ? [
                { name: 'full_orig_K1', layerKind: 'original', K: 1, maxDistance: 0, envMip: 0.5, evalSpatial: true },
                { name: 'full_proxy_K1', layerKind: 'proxy', K: 1, maxDistance: 0, envMip: 0.5 },
                { name: 'lim1m_orig_K1_mid', layerKind: 'original', K: 1, maxDistance: 1.0, envMip: 0.5, cutoffMode: 'midpoint' },
                { name: 'lim2m_orig_K1_mid', layerKind: 'original', K: 1, maxDistance: 2.0, envMip: 0.5, cutoffMode: 'midpoint' },
                { name: 'full_orig_K2', layerKind: 'original', K: 2, maxDistance: 0, envMip: 0.5 },
                { name: 'ss_bvh_orig_K1', layerKind: 'original', K: 1, maxDistance: 0, envMip: 0.5, screenSpaceFirst: true },
                { name: 'full_orig_K1_envMip0', layerKind: 'original', K: 1, maxDistance: 0, envMip: 0.0 },
                { name: 'full_orig_K1_envMip1', layerKind: 'original', K: 1, maxDistance: 0, envMip: 1.0 },
              ]
            : [
                { name: 'full_orig_K1', layerKind: 'original', K: 1, maxDistance: 0, envMip: 0.5, evalSpatial: true },
                { name: 'full_proxy_K1', layerKind: 'proxy', K: 1, maxDistance: 0, envMip: 0.5 },
                { name: 'lim2m_orig_K1_mid', layerKind: 'original', K: 1, maxDistance: 2.0, envMip: 0.5, cutoffMode: 'midpoint' },
                { name: 'full_orig_K2', layerKind: 'original', K: 2, maxDistance: 0, envMip: 0.5 },
              ]

      const variantOut: Record<string, unknown> = {
        q2ProbesBaseline: {
          meanDifferencePct: Number((refCheck.meanDifference * 100).toFixed(2)),
          regions: Object.fromEntries(
            Object.entries(refCheck.regions).map(([k, v]) => [
              k,
              {
                probeLuma: Number(v.probeLuma.toFixed(4)),
                refLuma: Number(v.refLuma.toFixed(4)),
                errorPct: Number((v.error * 100).toFixed(2)),
              },
            ]),
          ),
        },
      }

      const refW = refCheck.width
      const refH = refCheck.height

      const evalIrradBuf = (buf: Float32Array) => {
        // Compute full-image meanDifference against refCheck.reference (same 384x256 camera grid!)
        let diffSum = 0
        let refSum = 0
        const minW = Math.min(w, refW)
        const minH = Math.min(h, refH)
        for (let y = 0; y < minH; y++) {
          for (let x = 0; x < minW; x++) {
            const ri = y * refW + x
            const refVal = refCheck.reference[ri]
            if (refVal === null || refVal === undefined) continue
            // WebGPU readRenderTargetPixelsAsync is top-to-bottom matching probeCheck's readBack
            const bi = (y * w + x) * 4
            const candL = lumaOf(buf[bi], buf[bi + 1], buf[bi + 2])
            if (!Number.isFinite(candL)) continue
            diffSum += Math.abs(candL - refVal)
            refSum += refVal
          }
        }
        const regionStats: Record<string, unknown> = {}
        for (const [rName, roi] of Object.entries(regions)) {
          const x0 = Math.floor(roi[0] * minW)
          const y0 = Math.floor(roi[1] * minH)
          const x1 = Math.floor(roi[2] * minW)
          const y1 = Math.floor(roi[3] * minH)
          let sumCand = 0
          let sumRef = 0
          let sumDist = 0
          let cnt = 0
          for (let y = y0; y < y1; y++) {
            for (let x = x0; x < x1; x++) {
              const ri = y * refW + x
              const refVal = refCheck.reference[ri]
              if (refVal === null || refVal === undefined) continue
              const bi = (y * w + x) * 4
              const candL = lumaOf(buf[bi], buf[bi + 1], buf[bi + 2])
              if (!Number.isFinite(candL)) continue
              sumCand += candL
              sumRef += refVal
              sumDist += buf[bi + 3]
              cnt++
            }
          }
          const m = Math.max(cnt, 1)
          const candMean = sumCand / m
          const refMean = sumRef / m
          const errPct = refMean > 1e-6 ? ((candMean - refMean) / refMean) * 100 : 0
          const noise = flatRegionNoise(buf, w, h, roi)
          regionStats[rName] = {
            fgLuma: Number(candMean.toFixed(4)),
            refLuma: Number(refMean.toFixed(4)),
            errorPct: Number(errPct.toFixed(2)),
            avgHitDistM: Number((sumDist / m).toFixed(3)),
            hpNoiseStd: Number(noise.hpStd.toFixed(4)),
            relNoisePct: Number((noise.relNoise * 100).toFixed(2)),
          }
        }
        return {
          meanDifferencePct: Number(((diffSum / Math.max(refSum, 1e-12)) * 100).toFixed(2)),
          regions: regionStats,
        }
      }

      for (const v of variants) {
        const fgPass = buildFinalGatherPass({
          mode: 'fragment',
          layer: v.layerKind === 'original' ? mounted.handle!.reflect : mounted.handle!.probes,
          tables: mounted.handle!.tables,
          scene: mounted.scene,
          camera: mounted.camera,
          probes: mounted.probes!.nodes,
          depthTex: prepass.getTextureNode('depth'),
          normalTex: prepass.getTextureNode('output'),
          geomNormalTex: prepass.getTextureNode('geomNormal'),
          litColorTex: v.screenSpaceFirst ? lit.getTextureNode('output') : undefined,
          width: w,
          height: h,
          raysPerFrame: v.K,
          maxDistance: v.maxDistance,
          envMip: v.envMip,
          liftMeters: v.liftMeters,
          screenSpaceFirst: v.screenSpaceFirst,
          cutoffMode: v.cutoffMode,
        })

        // Time single frame at 384x256
        const timing = await measureGpuMs(
          mounted.gpu,
          async () => {
            fgPass.frameSeed.value = (fgPass.frameSeed.value + 1) >>> 0
            await fgPass.run(renderer)
          },
          { warmup: 2, iters: 5 },
        )

        // Accumulate 64 frames (and snapshot 16 frames)
        const acc16 = new Float64Array(w * h * 4)
        const acc64 = new Float64Array(w * h * 4)
        for (let f = 0; f < 64; f++) {
          fgPass.frameSeed.value = f
          await fgPass.run(renderer)
          const buf = await readTargetFloat(renderer, fgPass.renderTarget)
          for (let i = 0; i < buf.length; i++) {
            acc64[i] += buf[i]
            if (f < 16) acc16[i] += buf[i]
          }
        }
        const avg16 = new Float32Array(w * h * 4)
        const avg64 = new Float32Array(w * h * 4)
        for (let i = 0; i < avg64.length; i++) {
          avg16[i] = acc16[i] / 16
          avg64[i] = acc64[i] / 64
        }

        const entry: Record<string, unknown> = {
          frameMs384: Number(timing.meanMs.toFixed(2)),
          f64: evalIrradBuf(avg64),
          f16: evalIrradBuf(avg16),
        }

        if (v.evalSpatial) {
          const filt16 = applyGuidedBilateralCPU(avg16, depthCpu, normalCpu, w, h, 1)
          const filt64 = applyGuidedBilateralCPU(avg64, depthCpu, normalCpu, w, h, 1)
          entry.f16_bilateral3x3 = evalIrradBuf(filt16)
          entry.f64_bilateral3x3 = evalIrradBuf(filt64)
        }

        // Track 2F: Evaluate hit-distance AO modulation on grounded-objects / thin-wall (does adding extra AO over-darken vs 16-bounce ref?)
        if ((sceneName === 'grounded-objects' || sceneName === 'thin-wall') && v.name === 'full_orig_K1') {
          const aoMod = new Float32Array(avg64.length)
          for (let i = 0; i < w * h; i++) {
            const k = i * 4
            const avgT = avg64[k + 3]
            // Simulate short-radius 0.25 m AO factor derived from hit distance
            const shortAO = Math.min(1, Math.max(0.25, avgT / 0.25))
            aoMod[k] = avg64[k] * shortAO
            aoMod[k + 1] = avg64[k + 1] * shortAO
            aoMod[k + 2] = avg64[k + 2] * shortAO
            aoMod[k + 3] = avgT
          }
          entry.f64_withHitDistAO025m = evalIrradBuf(aoMod)
        }

        variantOut[v.name] = entry

        if ((sceneName === 'thin-wall' || sceneName === 'grounded-objects' || sceneName === 'dark-room') && (v.name === 'full_orig_K1' || v.name === 'lim2m_orig_K1_mid')) {
          images[`t2_${sceneName}_${v.name}_64f`] = floatRgbToPngDataUrl(avg64, w, h, { exposure: 0.6 })
        }

        fgPass.dispose()
      }

      matrixReport[sceneName] = variantOut

      litPipe.dispose()
      lit.dispose()
      prepass.dispose()
    } finally {
      mounted.dispose()
    }
  }
  results.parameterMatrix = matrixReport

  // =========================================================================
  // 2G: Dual-feed `E_gather` into BOTH `seen` (SSR) and final `composite` + Metal <= 16 budget check
  // =========================================================================
  setStatus('Track 2G: Testing dual-feed E_gather into seen + composite with SSRTraceNode & Metal <= 16...')
  {
    const raw = await loadReferenceScene('color-bleed-detail')
    raw.render.engine = 'realtime_gi'
    const w = 1024
    const h = 683
    const mounted = await mountScene(raw, { width: w, height: h, engine: 'realtime_gi', initTrace: true, warmProbes: true, probeWarmupFrames: 16 })
    const errors: string[] = []
    const unsubErr = mounted.gpu.onError((msg) => errors.push(msg))
    try {
      const renderer = mounted.gpu.renderer
      const prepass = pass(mounted.scene, mounted.camera, { samples: 0 })
      prepass.transparent = false
      prepass.setLayers(layersOf(0))
      prepass.setMRT(prepassMRT)
      prepass.getTexture('geomNormal').type = UnsignedByteType

      const lit = new GILightingPass(PassNode.COLOR, mounted.scene, mounted.camera, { samples: 0 }, false)
      lit.setLayers(layersOf(0, SKY_LAYER))
      lit.setMRT(lightingMRT)
      lit.getTexture('base').type = UnsignedByteType
      lit.getTexture('base').colorSpace = SRGBColorSpace

      const fgPass = buildFinalGatherPass({
        mode: 'fragment',
        layer: mounted.handle!.reflect,
        tables: mounted.handle!.tables,
        scene: mounted.scene,
        camera: mounted.camera,
        probes: mounted.probes!.nodes,
        depthTex: prepass.getTextureNode('depth'),
        normalTex: prepass.getTextureNode('output'),
        geomNormalTex: prepass.getTextureNode('geomNormal'),
        width: w,
        height: h,
        raysPerFrame: 1,
        maxDistance: 0,
        envMip: 0.5,
      })

      const startIdx = wgslModules().length
      mounted.gpu.advanceFrame()
      prepareAerial(mounted.scene, mounted.camera)
      prepareVolumes(mounted.scene, mounted.camera)

      const st = RendererUtils.resetRendererState(renderer, undefined as never)
      try {
        prepass.updateBefore({ renderer } as never)
      } finally {
        RendererUtils.restoreRendererState(renderer, st)
      }
      await fgPass.run(renderer)

      // Feed the SAME baked fgPass.texture (vec4(E_gather, 1)) into BOTH seen and composite!
      const fgTexNode = texture(fgPass.texture)
      const output = lit.getTextureNode('output')
      const base = lit.getTextureNode('base')
      const ambient = lit.getTextureNode('ambient')
      const envSpec = lit.getTextureNode('envSpec')
      const depth = prepass.getTextureNode('depth')
      const opaque = isSurfaceDepth(depth.r).select(1, 0)
      const split = ambient.a.greaterThan(0).select(opaque, 0)
      const fgAsProbe = {
        probe: vec4(fgTexNode.rgb, split),
        ambientLight: uniform(new Vector3(mounted.handle!.tables.ambient.r, mounted.handle!.tables.ambient.g, mounted.handle!.tables.ambient.b)),
        fill: uniform(AMBIENT_FILL),
      }
      const seenNode = composite({ output, base, ambient, envSpec, gi: vec3(0), ao: float(1), contact: float(1), reflection: vec3(0), cover: float(1), split, world: fgAsProbe })
      const compNode = composite({ output, base, ambient, envSpec, gi: vec3(0), ao: float(1), contact: float(1), reflection: vec3(0), cover: float(0), split, world: fgAsProbe })

      const seenPipe = new RenderPipeline(renderer)
      seenPipe.outputNode = vec4(seenNode, 1)
      seenPipe.render()

      const compPipe = new RenderPipeline(renderer)
      compPipe.outputNode = vec4(compNode, 1)
      compPipe.render()

      // Also verify full realtimeGI (with SSRTraceNode + VolumeNode + aside) stays <= 16 textures
      const aside = pass(mounted.scene, mounted.camera, { samples: 0 })
      aside.setLayers(layersOf(ASIDE_LAYER))
      aside.getTexture('output').type = UnsignedByteType
      const fullGI = realtimeGI(mounted.scene, mounted.camera, {
        quality: 'final',
        accumulate: true,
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
      const giPipe = new RenderPipeline(renderer)
      giPipe.outputNode = fullGI.color
      giPipe.render()
      await mounted.gpu.settle()

      finishVolumes(mounted.scene)
      finishAerial(mounted.scene)

      const audit = classifyWGSL(wgslModules().slice(startIdx))
      results.dualFeedSeenAndComposite = {
        gpuErrors: errors,
        maxFragmentTextures: audit.maxFragmentTextures,
        maxTraceTextures: audit.maxTraceTextures,
        maxCompositeTextures: audit.maxCompositeTextures,
        passLE16: audit.maxFragmentTextures <= 16,
        note: 'Replacing probes.probe with baked E_gather RTT uses the exact same 1 texture slot in both seen and composite (net +0 textures).',
      }

      giPipe.dispose()
      fullGI.dispose()
      aside.dispose()
      compPipe.dispose()
      seenPipe.dispose()
      fgPass.dispose()
      lit.dispose()
      prepass.dispose()
    } finally {
      unsubErr()
      mounted.dispose()
    }
  }

  setStatus('Track 2 DONE.')
  return { track: 2, results, images }
}

/**
 * Focused follow-up validating two Track 2 discoveries:
 * 1. Bounce-2 probe bias vector `V = -dir` (rayBack) vs `V = nGeom` (hitNormal) on thin-wall & true enclosed dark-room
 *    (eliminates the 12.5 cm corner punch-through leak discovered in t2_thin-wall_full_orig_K1_64f.png!).
 * 2. True enclosed 2 cm dark-room (`ambient = 0`, solid left wall) against 16-bounce reference (`refLuma = 0`).
 */
export async function runTrack2Fixups() {
  setStatus('Track 2 Fixups: Validating bounce-2 V=nGeom corner-leak fix & true enclosed dark-room...')
  installGISplit()
  const results: Record<string, unknown> = {}
  const images: Record<string, string> = {}

  for (const sceneName of ['thin-wall', 'dark-room', 'grounded-objects', 'cornell'] as const) {
    setStatus(`Track 2 Fixups: Running bounce-2 bias A/B on ${sceneName}...`)
    const raw = await loadReferenceScene(sceneName)
    raw.render.engine = 'realtime_gi'
    const w = 384
    const h = 256
    const mounted = await mountScene(raw, { width: w, height: h, engine: 'realtime_gi', initTrace: true, warmProbes: true, probeWarmupFrames: 64 })
    try {
      const renderer = mounted.gpu.renderer
      const regions = GI_REGIONS[sceneName] ?? GI_REGIONS['thin-wall']
      const refCheck = await probeCheck(renderer, mounted.scene, mounted.camera, mounted.handle!, mounted.probes!, {
        regions,
        width: w,
        passes: 32,
        bounces: 16,
        terminal: 'zero',
      })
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

      const modes: { name: string; bounce2ViewMode: 'rayBack' | 'hitNormal'; bounce2NoSkyFallback: boolean; maxDistance?: number }[] =
        sceneName === 'thin-wall' || sceneName === 'dark-room'
          ? [
              { name: 'b2_rayBack_withSky', bounce2ViewMode: 'rayBack', bounce2NoSkyFallback: false },
              { name: 'b2_hitNormal_withSky', bounce2ViewMode: 'hitNormal', bounce2NoSkyFallback: false },
              { name: 'b2_hitNormal_noSky', bounce2ViewMode: 'hitNormal', bounce2NoSkyFallback: true },
              { name: 'b2_hitNormal_lim2m', bounce2ViewMode: 'hitNormal', bounce2NoSkyFallback: false, maxDistance: 2.0 },
            ]
          : [
              { name: 'b2_rayBack_withSky', bounce2ViewMode: 'rayBack', bounce2NoSkyFallback: false },
              { name: 'b2_hitNormal_withSky', bounce2ViewMode: 'hitNormal', bounce2NoSkyFallback: false },
            ]

      const sceneOut: Record<string, unknown> = {
        q2ProbesBaseline: {
          meanDifferencePct: Number((refCheck.meanDifference * 100).toFixed(2)),
          regions: Object.fromEntries(
            Object.entries(refCheck.regions).map(([k, v]) => [
              k,
              { probeLuma: Number(v.probeLuma.toFixed(5)), refLuma: Number(v.refLuma.toFixed(5)), deltaLuma: Number(v.deltaLuma.toFixed(5)), errorPct: Number((v.error * 100).toFixed(2)) },
            ]),
          ),
        },
      }

      for (const m of modes) {
        const fgPass = buildFinalGatherPass({
          mode: 'fragment',
          layer: mounted.handle!.reflect,
          tables: mounted.handle!.tables,
          scene: mounted.scene,
          camera: mounted.camera,
          probes: mounted.probes!.nodes,
          depthTex: prepass.getTextureNode('depth'),
          normalTex: prepass.getTextureNode('output'),
          geomNormalTex: prepass.getTextureNode('geomNormal'),
          width: w,
          height: h,
          raysPerFrame: 1,
          maxDistance: m.maxDistance ?? 0,
          envMip: 0.5,
          bounce2ViewMode: m.bounce2ViewMode,
          bounce2NoSkyFallback: m.bounce2NoSkyFallback,
        })
        const acc = new Float64Array(w * h * 4)
        for (let f = 0; f < 64; f++) {
          fgPass.frameSeed.value = f
          await fgPass.run(renderer)
          const buf = await readTargetFloat(renderer, fgPass.renderTarget)
          for (let i = 0; i < buf.length; i++) acc[i] += buf[i]
        }
        const avg = new Float32Array(w * h * 4)
        for (let i = 0; i < avg.length; i++) avg[i] = acc[i] / 64

        let diffSum = 0, refSum = 0, candSum = 0, pixCnt = 0
        for (let y = 0; y < h; y++) {
          for (let x = 0; x < w; x++) {
            const rv = refCheck.reference[y * refCheck.width + x]
            if (rv === null || rv === undefined) continue
            const bi = (y * w + x) * 4
            const cv = lumaOf(avg[bi], avg[bi + 1], avg[bi + 2])
            if (!Number.isFinite(cv)) continue
            diffSum += Math.abs(cv - rv)
            refSum += rv
            candSum += cv
            pixCnt++
          }
        }
        const regionStats: Record<string, unknown> = {}
        for (const [rName, roi] of Object.entries(regions)) {
          const x0 = Math.floor(roi[0] * w), y0 = Math.floor(roi[1] * h)
          const x1 = Math.floor(roi[2] * w), y1 = Math.floor(roi[3] * h)
          let sc = 0, sr = 0, cnt = 0
          for (let y = y0; y < y1; y++) {
            for (let x = x0; x < x1; x++) {
              const rv = refCheck.reference[y * refCheck.width + x]
              if (rv === null || rv === undefined) continue
              const bi = (y * w + x) * 4
              sc += lumaOf(avg[bi], avg[bi + 1], avg[bi + 2])
              sr += rv
              cnt++
            }
          }
          const cm = sc / Math.max(cnt, 1), rm = sr / Math.max(cnt, 1)
          regionStats[rName] = {
            fgLuma: Number(cm.toFixed(5)),
            refLuma: Number(rm.toFixed(5)),
            deltaLuma: Number((cm - rm).toFixed(5)),
            errorPct: rm > 1e-6 ? Number((((cm - rm) / rm) * 100).toFixed(2)) : 0,
          }
        }
        sceneOut[m.name] = {
          meanLuma: Number((candSum / Math.max(pixCnt, 1)).toFixed(5)),
          meanRefLuma: Number((refSum / Math.max(pixCnt, 1)).toFixed(5)),
          meanDifferencePct: refSum > 1e-6 ? Number(((diffSum / refSum) * 100).toFixed(2)) : 0,
          regions: regionStats,
        }
        if ((sceneName === 'thin-wall' || sceneName === 'dark-room') && (m.name === 'b2_rayBack_withSky' || m.name === 'b2_hitNormal_withSky')) {
          images[`t2fix_${sceneName}_${m.name}_64f`] = floatRgbToPngDataUrl(avg, w, h, { exposure: sceneName === 'dark-room' ? 4.0 : 0.6 })
        }
        fgPass.dispose()
      }
      results[sceneName] = sceneOut
      prepass.dispose()
    } finally {
      mounted.dispose()
    }
  }
  setStatus('Track 2 Fixups DONE.')
  return { track: '2Fixups', results, images }
}
