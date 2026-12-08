import { createElement } from 'react'
import { createRoot, extend } from '@react-three/fiber'
import * as THREE from 'three'
import { DataTexture, DataUtils, HalfFloatType, LinearSRGBColorSpace, NoToneMapping, RGBAFormat, UnsignedByteType } from 'three'
import type { RenderTarget, WebGPURenderer } from 'three/webgpu'
import type { EvaluatedScene, Scene } from '../../src/creative-scene/api.ts'
import type { SceneModel } from '../../src/creative-scene/models/cache.ts'
import { ShotScene } from '../../src/creative-scene/host/ShotScene.tsx'
import { cameraFraming, framingFor, type Framing } from '../../src/creative-scene/host/framing.ts'
import { evaluateAt } from '../../src/creative-scene/timeline/evaluate.ts'
import { createRenderer, gpuOf, gpuTestHooks, type SceneGPU } from '../../src/creative-scene/render/gpu.ts'
import { frameExposure } from '../../src/creative-scene/render/litLook.ts'
import { applyExposure, preExposure, sceneLowSun, sceneLux } from '../../src/creative-scene/world/exposure.ts'
import { traceBase, type TraceBase, type TraceHandle } from '../../src/creative-scene/render/trace/base.ts'
import { ProbeVolume } from '../../src/creative-scene/render/probes/volume.ts'
import { PROBE_WARMUP } from '../../src/creative-scene/render/engines.ts'

extend(THREE as unknown as Parameters<typeof extend>[0])

// Load all reference scene fixtures & ROI table directly via Vite's module glob.
const sceneLoaders = import.meta.glob('../../scripts/fixtures/scene-reference/*.json')
import giRegionsJson from '../../scripts/fixtures/scene-reference/gi-regions.json'

export const GI_REGIONS = giRegionsJson as unknown as Record<string, Record<string, readonly [number, number, number, number]>>

export type WGSLModuleRecord = {
  index: number
  label: string
  stage: 'compute' | 'fragment' | 'vertex' | 'other'
  sampledTex: number
  storageTex: number
  totalTex: number
  depthTex: number
  storageBuf: number
  bytes: number
  code: string
}

export function wgslModules(): WGSLModuleRecord[] {
  return ((globalThis as unknown as { __wgslModules?: WGSLModuleRecord[] }).__wgslModules ?? [])
}

export type WGSLStageSummary = {
  totalModules: number
  fragmentModules: number
  computeModules: number
  maxFragmentTextures: number
  maxComputeTextures: number
  maxMaterialTextures: number
  maxTraceTextures: number
  maxCompositeTextures: number
  opaqueMaterialShadowDepthBindings: number
  glassMaterialShadowDepthBindings: number
  materialModules: { label: string; totalTex: number; depthTex: number; hasMask: boolean; isGlass: boolean }[]
  traceModules: { label: string; stage: string; totalTex: number; storageBuf: number }[]
  compositeModules: { label: string; totalTex: number; depthTex: number }[]
}

export function classifyWGSL(records: readonly WGSLModuleRecord[]): WGSLStageSummary {
  let maxFrag = 0
  let maxComp = 0
  let maxMat = 0
  let maxTrace = 0
  let maxComposite = 0
  let opaqueShadowDepth = 0
  let glassShadowDepth = 0
  const materialModules: WGSLStageSummary['materialModules'] = []
  const traceModules: WGSLStageSummary['traceModules'] = []
  const compositeModules: WGSLStageSummary['compositeModules'] = []

  for (const m of records) {
    if (m.stage === 'fragment') maxFrag = Math.max(maxFrag, m.totalTex)
    if (m.stage === 'compute') maxComp = Math.max(maxComp, m.totalTex)

    const isTrace =
      m.code.includes('bvh_Raycast') ||
      m.code.includes('trace_original') ||
      m.code.includes('trace_proxy') ||
      m.label.includes('ShadowMask') ||
      m.label.includes('FinalGather') ||
      m.label.includes('SSRTrace') ||
      m.label.includes('probe_')
    const isMaterial =
      m.stage === 'fragment' &&
      !isTrace &&
      (m.code.includes('GIAmbient') ||
        m.code.includes('GIEnvSpec') ||
        m.code.includes('BRDF_GGX') ||
        m.code.includes('MeshPhysical') ||
        m.code.includes('MeshStandard') ||
        m.label.includes('MeshPhysical') ||
        m.label.includes('MeshStandard') ||
        m.label.includes('Spike_FullBudget'))
    const isComposite = m.stage === 'fragment' && !isTrace && !isMaterial

    if (isMaterial) {
      const isGlass = !m.code.includes('GIAmbient') && (m.code.includes('transmission') || m.code.includes('backdrop') || m.label.toLowerCase().includes('glass') || m.depthTex > 0)
      const hasMask = !isGlass && (m.code.includes('textureLoad') || m.code.includes('tracedShadowMask'))
      maxMat = Math.max(maxMat, m.totalTex)
      if (isGlass) glassShadowDepth = Math.max(glassShadowDepth, m.depthTex)
      else opaqueShadowDepth = Math.max(opaqueShadowDepth, m.depthTex)
      materialModules.push({ label: m.label || `frag#${m.index}`, totalTex: m.totalTex, depthTex: m.depthTex, hasMask, isGlass })
    } else if (isTrace) {
      maxTrace = Math.max(maxTrace, m.totalTex)
      traceModules.push({ label: m.label || `${m.stage}#${m.index}`, stage: m.stage, totalTex: m.totalTex, storageBuf: m.storageBuf })
    } else if (isComposite) {
      maxComposite = Math.max(maxComposite, m.totalTex)
      compositeModules.push({ label: m.label || `comp#${m.index}`, totalTex: m.totalTex, depthTex: m.depthTex })
    }
  }

  return {
    totalModules: records.length,
    fragmentModules: records.filter((r) => r.stage === 'fragment').length,
    computeModules: records.filter((r) => r.stage === 'compute').length,
    maxFragmentTextures: maxFrag,
    maxComputeTextures: maxComp,
    maxMaterialTextures: maxMat,
    maxTraceTextures: maxTrace,
    maxCompositeTextures: maxComposite,
    opaqueMaterialShadowDepthBindings: opaqueShadowDepth,
    glassMaterialShadowDepthBindings: glassShadowDepth,
    materialModules,
    traceModules,
    compositeModules,
  }
}

export async function loadReferenceScene(name: string): Promise<Scene> {
  if (name === 'dark-room') return buildDarkRoomScene()
  const key = `../../scripts/fixtures/scene-reference/${name}.json`
  const loader = sceneLoaders[key]
  if (!loader) throw new Error(`Unknown reference scene: ${name}`)
  const mod = (await loader()) as { default: Scene }
  return structuredClone(mod.default)
}

/** 2 cm fully enclosed box room with sunlit exterior and zero ambient fill (exact Q2 dark-room geometry). */
async function buildDarkRoomScene(): Promise<Scene> {
  const tw = await loadReferenceScene('thin-wall')
  // Close the window opening by replacing leftbelow/leftabove/leftnear/leftfar with one solid 2 cm wall.
  const windowPieces = new Set(['leftbelow', 'leftabove', 'leftnear', 'leftfar'])
  const objects = tw.objects.filter((o) => !windowPieces.has(o.name ?? ''))
  objects.push({
    id: 'sobj_solidleftwall00000000',
    kind: 'primitive',
    name: 'solid_left_wall',
    parent_id: null,
    order: 99,
    transform: { position: [-2.01, 0, 0], rotation: [0, 0, 0, 1], scale: [1, 1, 1] },
    visible: true,
    locked: false,
    primitive: { builtin: 'box@1', params: { width: 0.02, height: 3, depth: 4.04 } },
    material_slots: { main: { preset: 'paint@1', params: { color: '#c8c8c4' } } },
  } as Scene['objects'][number])
  tw.objects = objects
  tw.environment.ambient = { color: '#ffffff', intensity: 0 }
  return tw
}

export function findShotCameraId(scene: EvaluatedScene): string | null {
  const byName = scene.objects.find((o) => o.kind === 'camera' && o.name === 'shot')
  if (byName) return byName.id
  const first = scene.objects.find((o) => o.kind === 'camera')
  return first?.id ?? null
}

export type MountedScene = {
  canvas: HTMLCanvasElement
  gpu: SceneGPU
  scene: THREE.Scene
  camera: THREE.PerspectiveCamera
  evalScene: EvaluatedScene
  framing: Framing
  exposure: ReturnType<typeof frameExposure>
  base: TraceBase | null
  handle: TraceHandle | null
  probes: ProbeVolume | null
  /** Cleanly unmounts R3F and disposes GPU + probes. */
  dispose(): void
}

export async function mountScene(
  rawScene: Scene,
  opts: {
    width?: number
    height?: number
    longSide?: number
    engine?: 'realtime_gi' | 'workbench'
    look?: 'lit' | 'clay'
    initTrace?: boolean
    warmProbes?: boolean
    probeWarmupFrames?: number
    reversedDepthBuffer?: boolean
    pixelRatio?: number
    cameraId?: string
    showCanvas?: boolean
    editRaw?: (s: Scene) => void
  } = {},
): Promise<MountedScene> {
  const sceneCopy = structuredClone(rawScene)
  if (opts.engine) sceneCopy.render.engine = opts.engine
  opts.editRaw?.(sceneCopy)
  const evalScene = evaluateAt(sceneCopy, 0)
  const models: Record<string, SceneModel> = {}
  const camId = opts.cameraId ?? findShotCameraId(evalScene)
  const side = opts.longSide ?? opts.width ?? 1024
  const framing = camId ? cameraFraming(evalScene, camId, side) : framingFor(evalScene, models, { preset: 'overview' }, side)
  if ('error' in framing) throw new Error(framing.error)
  if (opts.width && opts.height) {
    framing.width = opts.width
    framing.height = opts.height
  }

  const canvas = document.createElement('canvas')
  if (opts.showCanvas) {
    canvas.style.width = `${Math.min(framing.width, 640)}px`
    canvas.style.height = 'auto'
    document.getElementById('stage')?.appendChild(canvas)
  }

  const camera = new THREE.PerspectiveCamera(framing.fov, framing.width / framing.height, framing.near, framing.far)
  camera.up.set(0, 0, 1)
  camera.position.fromArray(framing.position)
  camera.quaternion.fromArray(framing.quaternion)
  camera.updateProjectionMatrix()
  camera.updateMatrixWorld()

  const root = createRoot(canvas)
  const look = opts.look ?? 'lit'
  let gpu: SceneGPU | null = null
  let probes: ProbeVolume | null = null

  const createGl = async ({ canvas: c }: { canvas: HTMLCanvasElement | OffscreenCanvas }) => {
    if (opts.reversedDepthBuffer) {
      // Custom reversedDepthBuffer WebGPURenderer using the exact same limits as gpu.ts
      // without touching frontend/src/creative-scene/render/gpu.ts.
      const { WebGPURenderer } = await import('three/webgpu')
      const { installLightModel } = await import('../../src/creative-scene/render/lightModel/nodes.ts')
      const { installTransparentFog } = await import('../../src/creative-scene/render/gpu.ts')
      const { adapter } = await import('../../src/creative-scene/render/probe.ts')
      const found = gpuTestHooks.forceWebGL ? null : await adapter()
      const limits = found?.limits
      const requiredLimits = limits
        ? {
            maxTextureDimension2D: Math.min(limits.maxTextureDimension2D, 16384),
            maxBufferSize: limits.maxBufferSize,
            maxStorageBufferBindingSize: limits.maxStorageBufferBindingSize,
            maxStorageBuffersPerShaderStage: limits.maxStorageBuffersPerShaderStage,
            maxTextureArrayLayers: limits.maxTextureArrayLayers,
          }
        : undefined
      const r = new WebGPURenderer({
        canvas: c as HTMLCanvasElement,
        alpha: true,
        antialias: false,
        reversedDepthBuffer: true,
        requiredLimits,
        forceWebGL: gpuTestHooks.forceWebGL || !found,
      })
      await r.init()
      installLightModel(r)
      installTransparentFog()
      ;(r as unknown as { _animation?: { stop(): void } })._animation?.stop()
      r.toneMapping = NoToneMapping
      r.outputColorSpace = LinearSRGBColorSpace
      return r
    }
    const g = await createRenderer({ canvas: c as HTMLCanvasElement, alpha: true, output: 'pipeline', role: 'offscreen' })
    gpu = g
    return g.renderer
  }

  await root.configure({
    gl: createGl as never,
    linear: true,
    flat: true,
    shadows: 'percentage',
    frameloop: 'never',
    dpr: opts.pixelRatio ?? 1,
    size: { width: framing.width, height: framing.height, top: 0, left: 0 },
    camera,
  })

  let store: ReturnType<typeof root.render> | undefined
  await new Promise<void>((resolve, reject) => {
    store = root.render(createElement(ShotScene, { scene: evalScene, models, look, onCommit: resolve, onError: reject }))
  })
  const state = store!.getState()
  const threeScene = state.scene
  const renderer = state.gl as unknown as WebGPURenderer
  if (!gpu) {
    // Reversed-Z custom renderer path: synthesize a lightweight SceneGPU wrapper
    const backendInfo = renderer.backend as { isWebGPUBackend?: boolean; device?: { queue?: { onSubmittedWorkDone(): Promise<void> } } }
    const backend = backendInfo.isWebGPUBackend ? 'webgpu' : 'webgl2'
    const internals = renderer as unknown as {
      _nodes?: { nodeFrame: { frameId: number; time: number; deltaTime: number; updateMap: WeakMap<object, unknown>; updateBeforeMap: WeakMap<object, unknown>; updateAfterMap: WeakMap<object, unknown> } }
      info: { frame: number }
      _attributes?: { delete(a: object): void }
    }
    gpu = {
      renderer,
      backend,
      compatibility: false,
      maxTextureSize: 16384,
      trace: { supported: false, reason: 'device' },
      isLost: () => false,
      lost: new Promise(() => {}),
      capture: (draw, type, quality) => {
        draw()
        return new Promise((res, rej) => canvas.toBlob((b) => (b ? res(b) : rej(new Error('toBlob null'))), type, quality))
      },
      compiler: null,
      compile: (s, cam) => renderer.compileAsync(s, cam),
      settle: async () => {
        await backendInfo.device?.queue?.onSubmittedWorkDone()
      },
      advanceFrame: () => {
        const f = internals._nodes!.nodeFrame
        f.frameId++
        f.deltaTime = 1 / 60
        f.time += 1 / 60
        internals.info.frame = f.frameId
      },
      holdCanvas: () => {},
      resetFrames: () => {
        const f = internals._nodes!.nodeFrame
        f.frameId = 0
        f.time = 0
        f.deltaTime = 0
        f.updateMap = new WeakMap()
        f.updateBeforeMap = new WeakMap()
        f.updateAfterMap = new WeakMap()
        internals.info.frame = 0
      },
      cache: (_k, create) => create(),
      release: (a) => void internals._attributes?.delete(a),
      pipelineFailed: () => false,
      computeFailed: () => false,
      onError: () => () => {},
      dispose: () => void renderer.dispose(),
    }
  } else {
    gpu = gpuOf(renderer)
  }

  renderer.setPixelRatio(opts.pixelRatio ?? 1)
  renderer.setSize(framing.width, framing.height, false)
  threeScene.updateMatrixWorld(true)

  const exposure = frameExposure(evalScene, look === 'lit', framing.exposure, sceneLux(threeScene), sceneLowSun(threeScene))
  applyExposure(threeScene, exposure.preExposure ?? 1)

  let base: TraceBase | null = null
  let handle: TraceHandle | null = null
  if (opts.initTrace !== false && gpu.trace.supported) {
    base = traceBase(gpu, threeScene, { incremental: false })
    const ok = await base.ready(60_000)
    if (!ok) throw new Error('TraceBase failed to become ready within 60s')
    base.sync()
    handle = base.handle()
  }

  if (opts.warmProbes && handle && base) {
    probes = new ProbeVolume(gpu.renderer, handle, threeScene, base, camera, 'picture', (a) => gpu!.release(a))
    await probes.compiled()
    const warmN = opts.probeWarmupFrames ?? PROBE_WARMUP
    for (let f = 0; f < warmN; f++) {
      gpu.advanceFrame()
      base.sync()
      probes.step(f, camera, true)
    }
    await gpu.settle()
    if ((probes.stats.updates[0] ?? 0) < warmN) {
      throw new Error(`Probe warmup did not execute: updates=${JSON.stringify(probes.stats.updates)}, expected ${warmN}`)
    }
  }

  return {
    canvas,
    gpu,
    scene: threeScene,
    camera,
    evalScene,
    framing,
    exposure,
    base,
    handle,
    probes,
    dispose() {
      probes?.dispose()
      root.unmount()
      gpu?.dispose()
      preExposure.value = 1
      if (canvas.parentElement) canvas.remove()
    },
  }
}

/** Measures wall-clock GPU execution time across `count` repetitions after an optional warmup. */
export async function measureGpuMs(gpu: SceneGPU, fn: () => void | Promise<void>, opts: { warmup?: number; iters?: number } = {}): Promise<{ meanMs: number; p50Ms: number; p95Ms: number; minMs: number; samples: number[] }> {
  const warmup = opts.warmup ?? 3
  const iters = opts.iters ?? 10
  for (let i = 0; i < warmup; i++) {
    await fn()
    await gpu.settle()
  }
  const samples: number[] = []
  for (let i = 0; i < iters; i++) {
    await gpu.settle()
    const t0 = performance.now()
    await fn()
    await gpu.settle()
    samples.push(performance.now() - t0)
  }
  const sorted = [...samples].sort((a, b) => a - b)
  const meanMs = samples.reduce((a, b) => a + b, 0) / samples.length
  const p50Ms = sorted[Math.floor(sorted.length * 0.5)]
  const p95Ms = sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))]
  return { meanMs, p50Ms, p95Ms, minMs: sorted[0], samples }
}

/** Reads RGBA Float32 pixels from a FloatType, HalfFloatType, or UnsignedByteType RenderTarget. */
export async function readTargetFloat(renderer: WebGPURenderer, rt: RenderTarget, textureIndex = 0): Promise<Float32Array> {
  const raw = await renderer.readRenderTargetPixelsAsync(rt, 0, 0, rt.width, rt.height, textureIndex)
  if (raw instanceof Float32Array) return raw
  const out = new Float32Array(raw.length)
  if (raw instanceof Uint16Array) {
    for (let i = 0; i < raw.length; i++) out[i] = DataUtils.fromHalfFloat(raw[i])
  } else {
    for (let i = 0; i < raw.length; i++) out[i] = raw[i] / 255
  }
  return out
}

/** Encodes a Float32 linear RGB(A) image (with simple Reinhard/AgX-like preview or sRGB clamp) to PNG data URL. */
export function floatRgbToPngDataUrl(data: Float32Array, width: number, height: number, opts: { exposure?: number; mode?: 'srgb' | 'gray' | 'diff8x'; baseline?: Float32Array } = {}): string {
  const c = document.createElement('canvas')
  c.width = width
  c.height = height
  const ctx = c.getContext('2d')!
  const img = ctx.createImageData(width, height)
  const out = img.data
  const exp = opts.exposure ?? 1
  const mode = opts.mode ?? 'srgb'
  const toSrgb = (v: number) => {
    const x = Math.max(0, Math.min(1, v))
    const s = x <= 0.0031308 ? x * 12.92 : 1.055 * x ** (1 / 2.4) - 0.055
    return Math.round(s * 255)
  }
  for (let i = 0; i < width * height; i++) {
    const k = i * 4
    if (mode === 'gray') {
      const g = toSrgb(data[k] * exp)
      out[k] = g
      out[k + 1] = g
      out[k + 2] = g
      out[k + 3] = 255
    } else if (mode === 'diff8x' && opts.baseline) {
      const dr = Math.abs(data[k] - opts.baseline[k]) * 8
      const dg = Math.abs(data[k + 1] - opts.baseline[k + 1]) * 8
      const db = Math.abs(data[k + 2] - opts.baseline[k + 2]) * 8
      out[k] = toSrgb(dr)
      out[k + 1] = toSrgb(dg)
      out[k + 2] = toSrgb(db)
      out[k + 3] = 255
    } else {
      // Tone-map linear HDR slightly via Reinhard for readable visualization
      const tm = (v: number) => {
        const x = Math.max(0, v * exp)
        return toSrgb(x / (1 + x))
      }
      out[k] = tm(data[k])
      out[k + 1] = tm(data[k + 1])
      out[k + 2] = tm(data[k + 2])
      out[k + 3] = 255
    }
  }
  ctx.putImageData(img, 0, 0)
  return c.toDataURL('image/png')
}

export function canvasToDataUrl(canvas: HTMLCanvasElement): string {
  return canvas.toDataURL('image/png')
}

export function createCheckerTexture(size = 64, alphaClip = false): DataTexture {
  const data = new Uint8Array(size * size * 4)
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const k = (y * size + x) * 4
      const odd = ((x >> 3) ^ (y >> 3)) & 1
      data[k] = odd ? 220 : 60
      data[k + 1] = odd ? 210 : 75
      data[k + 2] = odd ? 195 : 90
      data[k + 3] = alphaClip ? (odd ? 255 : 0) : 255
    }
  }
  const t = new DataTexture(data, size, size, RGBAFormat, UnsignedByteType)
  t.needsUpdate = true
  return t
}

export function setStatus(text: string) {
  const el = document.getElementById('status')
  if (el) el.textContent = text
  console.info('[Q3-spike]', text)
}

export function lumaOf(r: number, g: number, b: number): number {
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}

export function roiStatsFloat(
  buf: Float32Array,
  width: number,
  height: number,
  roi: readonly [number, number, number, number],
  opts: { channel?: 'luma' | 'r'; validAlpha?: boolean } = {},
): { pixels: number; mean: number; std: number; min: number; max: number; nonFinite: number } {
  const x0 = Math.max(0, Math.floor(roi[0] * width))
  const y0 = Math.max(0, Math.floor(roi[1] * height))
  const x1 = Math.min(width, Math.ceil(roi[2] * width))
  const y1 = Math.min(height, Math.ceil(roi[3] * height))
  const vals: number[] = []
  let nonFinite = 0
  for (let y = y0; y < y1; y++) {
    for (let x = x0; x < x1; x++) {
      const k = (y * width + x) * 4
      if (opts.validAlpha && buf[k + 3] <= 0) continue
      const v = opts.channel === 'r' ? buf[k] : lumaOf(buf[k], buf[k + 1], buf[k + 2])
      if (!Number.isFinite(v)) {
        nonFinite++
        continue
      }
      vals.push(v)
    }
  }
  if (vals.length === 0) return { pixels: 0, mean: 0, std: 0, min: 0, max: 0, nonFinite }
  let sum = 0
  let mn = Infinity
  let mx = -Infinity
  for (const v of vals) {
    sum += v
    if (v < mn) mn = v
    if (v > mx) mx = v
  }
  const mean = sum / vals.length
  let varSum = 0
  for (const v of vals) varSum += (v - mean) ** 2
  return { pixels: vals.length, mean, std: Math.sqrt(varSum / vals.length), min: mn, max: mx, nonFinite }
}

/** High-pass flat-region residual noise (mean pixel deviation from 3x3 local mean) inside ROI. */
export function flatRegionNoise(buf: Float32Array, width: number, height: number, roi: readonly [number, number, number, number]): { pixels: number; meanLuma: number; hpStd: number; relNoise: number } {
  const x0 = Math.max(1, Math.floor(roi[0] * width))
  const y0 = Math.max(1, Math.floor(roi[1] * height))
  const x1 = Math.min(width - 1, Math.ceil(roi[2] * width))
  const y1 = Math.min(height - 1, Math.ceil(roi[3] * height))
  let sumL = 0
  let sumDiff2 = 0
  let n = 0
  const lAt = (x: number, y: number) => {
    const k = (y * width + x) * 4
    return lumaOf(buf[k], buf[k + 1], buf[k + 2])
  }
  for (let y = y0; y < y1; y++) {
    for (let x = x0; x < x1; x++) {
      const c = lAt(x, y)
      if (!Number.isFinite(c)) continue
      let nb = 0
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) nb += lAt(x + dx, y + dy)
      const diff = c - nb / 9
      sumL += c
      sumDiff2 += diff * diff
      n++
    }
  }
  if (n === 0) return { pixels: 0, meanLuma: 0, hpStd: 0, relNoise: 0 }
  const meanLuma = sumL / n
  const hpStd = Math.sqrt(sumDiff2 / n)
  return { pixels: n, meanLuma, hpStd, relNoise: hpStd / Math.max(meanLuma, 1e-4) }
}

export { HalfFloatType }
