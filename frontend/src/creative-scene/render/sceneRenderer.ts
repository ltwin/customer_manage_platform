import { ACESFilmicToneMapping, AgXToneMapping, Color, DataTexture, DataUtils, Group, HalfFloatType, Layers, NoToneMapping, RepeatWrapping, Scene, SRGBColorSpace, UnsignedByteType, Vector2, Vector3, type Camera, type DirectionalLight, type Light, type LightShadow, type Mesh, type Object3D, type PerspectiveCamera, type SpotLight } from 'three'
import { Fn, abs, context, dot, float, max, mix, mrt, normalView, pass, renderOutput, step, texture, uniform, uv, vec2, vec4 } from 'three/tsl'
import { MeshBasicNodeMaterial, NodeMaterial, NodeUpdateType, PassNode, QuadMesh, RenderPipeline, RenderTarget, RendererUtils, TempNode, type Node, type NodeBuilder, type NodeFrame } from 'three/webgpu'
import { denoise } from 'three/addons/tsl/display/DenoiseNode.js'
import { smaa } from 'three/addons/tsl/display/SMAANode.js'
import { SimplexNoise } from 'three/addons/math/SimplexNoise.js'
import type { DepthOfField } from '../cameraOptics.ts'
import type { TSLNode } from '../materials/patterns.ts'
import { depthOfField, type Dof } from './dof.ts'
import { DEFAULT_EXPORT_REFLECT_MODE, exportWarmupFrames, PICTURE_AFTER_WARMUP, type Engine, type ExportReflectMode, type Quality } from './engines.ts'
import { DeviceLostError, gpuTestHooks, pageYields, ShotTimeout, yieldToPage, type SceneGPU } from './gpu.ts'
import { withExportJitter } from './jitter.ts'
import { builds, drawBuilt } from './deferredBuild.ts'
import { ao } from './nodes/GTAONode.js'
import { DEFAULT_SHARPNESS, safeSharpen } from './nodes/SafeSharpenNode.js'
import { GILightingPass, tracedShadowBindingFor } from './giSplit.ts'
import { transparentContext, type PassContext } from './passContext.ts'
import { installTransparentTransmission } from './transparentTransmission.ts'
import { realtimeGI, textureOf, type RealtimeGI } from './realtimeGI.ts'
import { collectShadowCasters, maskCountForCasters } from './traced/shadowMask.ts'
import { aimStudio } from './studio.ts'
import { cascadeSunShadow } from './sunShadow.ts'
import { shadowTurning } from './lightModel/shadowFilter.ts'
import { AMBIENT_FILL, viewportSettleFrames } from './probes/cascade.ts'
import { ProbeVolume } from './probes/volume.ts'
import { ProbeView } from './probes/lookup.ts'
import { traceBase, type TraceBase, type TraceHandle } from './trace/base.ts'
import { hitShading } from './trace/hit.ts'
import { applyExposure, preExposure } from '../world/exposure.ts'
import { nightLookNode } from '../world/nightLook.ts'
import { aerialBehind, finishAerial, prepareAerial } from '../world/atmosphere/aerial.ts'
import { applyVolumes } from './volumes/composite.ts'
import { VolumeNode } from './volumes/march.ts'
import { shadowLike } from './volumes/shadow.ts'
import { finishVolumes, prepareVolumes } from './volumes/state.ts'

// The rendered looks (design「导出渲染」, owner 2026-10-19): the scene as
// mounted, lit as its look says (objects/Lighting.tsx), with ambient
// occlusion so contacts and corners read, then the camera's depth of field
// when it is on. The editor viewport, render_view and the exports all draw
// through it, so what the viewport shows is what the export gets. AO comes
// before the blur, so contact shadows out of focus soften with everything
// else. Clay and lit differ only in what is mounted and in the exposure.
//
// The workbench (Epic design「渲染管线组成」): a prepass of the opaque
// surfaces gives the AO its normals and depth, so glass and the grid neither
// cast AO nor hide what is behind them; the picture is drawn with 4× MSAA
// and the AO multiplied over it, as the WebGL GTAOPass did. The canvas is
// linear and tone mapping happens in the output node (render/gpu.ts,
// 'pipeline'), so the transform gizmo, drawn by a pass of its own, is laid
// over the finished picture in sRGB.
//
// The real-time GI (R2) is the other renderer for the rendered view and lit
// in a perspective view: its own passes and composite (render/realtimeGI.ts),
// antialiased by TRAA instead of MSAA, then the same depth of field, tone
// mapping and overlay. The workbench is drawn exactly as before.

/** Viewport helpers the clay look treats apart; an export has none. */
export type Overlays = {
  /** Drawn in the picture but kept out of the AO: the grid's plane would shade what stands on it. */
  aside: () => readonly (Object3D | null)[]
  /** Drawn after AO and depth of field, sharp and unshaded: the transform gizmo. */
  top: () => readonly (Object3D | null)[]
}

const noOverlays: Overlays = { aside: () => [], top: () => [] }

/**
 * The layer of the viewport's helpers: the workbench's picture draws it, the real-time GI a pass of its own
 * over its picture (realtimeGI.ts aside); no prepass does.
 */
export const ASIDE_LAYER = 30
/**
 * The layer of the sky (objects/Lighting.tsx): the picture draws it, the workbench's and the real-time GI's
 * lighting pass alike; no prepass does, as it has no surface there. Not the helpers' layer: a picture to keep
 * has no pass for those.
 */
export const SKY_LAYER = 29
/** The layer only the overlay pass draws; the gizmo's raycaster has to see it too. */
export const OVERLAY_LAYER = 31

const layers = (...ids: number[]) => {
  const l = new Layers()
  l.disableAll()
  for (const id of ids) l.enable(id)
  return l
}

export type Frame = {
  width: number
  height: number
  /** Device pixels per CSS pixel; an export draws at 1. */
  pixelRatio?: number
  /**
   * The pixel ratio the AO is worked out at, when lower than pixelRatio: the
   * viewport's at 1 (CSS pixels), a quarter of the work on a 2× screen, and
   * laid over the full-resolution picture. An export works it out in full.
   */
  aoPixelRatio?: number
  /**
   * The pixel ratio heavy real-time GI screen-space effects (SSGI, SSR, probeLight, SSS)
   * run at when lower than `pixelRatio` (Option B: 1× CSS on a 2× Retina viewport, while
   * `prepass`, `lit`, `seen`, `aside`, `SharpTRAANode`, `DOF`, `AgX` and `SafeSharpenNode`
   * stay at native DPR, and `VolumeNode` keeps its 0.5× CSS baseline). Exports default to `pixelRatio`.
   */
  effectPixelRatio?: number
  /** Blurs by this lens; null keeps the picture sharp. */
  dof: DepthOfField | null
  /** The long side of the camera's picture in device pixels, when it is not the whole frame. */
  pictureLongSide?: number
  /** Ambient occlusion; on unless turned off. */
  ao?: boolean
  /** toneMappingExposure for this frame: 2^exposure_ev for lit under any sky but the physical one, 1 otherwise. */
  exposure?: number
  /**
   * The pre-exposure k for this frame (world/exposure.ts): 1 / (1.2 · 2^EV100)
   * for lit under a physical sky, 1 otherwise. Written onto the scene's lights
   * and the global uniform just before drawing.
   */
  preExposure?: number
  /** The night look's strength for this frame (world/nightLook.ts): lit under a physical sky after dusk, 0 otherwise. */
  nightLook?: number
  /** Wireframe has no surfaces to shade: no AO, no blur. */
  wireframe?: boolean
  /**
   * The renderer (render/engines.ts effectiveEngine); the workbench unless
   * said. The real-time GI needs a perspective camera and surfaces: an
   * orthographic view and wireframe are drawn by the workbench whatever this says.
   */
  engine?: Engine
  /** Real-time GI: interactive unless said; a picture to keep is final. */
  quality?: Quality
  /** Timeline playback in the viewport uses the last warmed probes. */
  playing?: boolean
  /**
   * Averages this renderer's frames after exportWarmupFrames, after
   * the depth of field and before tone mapping: an export's or render_view's
   * frames (R2 design「累积与出图」, Q1 design「关键机制 1」). The viewport does not.
   */
  accumulate?: boolean
  /** Transparent sky/background pass (only used for transparent clay/lit exports and rendered viewport). */
  transparent?: boolean
  /**
   * One-shot discrete temporal history invalidation (camera ID switch, timeline seek,
   * play/pause toggle, scene edit). Never set for continuous orbit or smooth playback.
   */
  invalidateHistory?: boolean
}

export type ViewportHistoryKey = {
  cameraView: string | null
  playing: boolean
  timelineFrame: number
  playbackTick?: number
  scene: object
  sourceScene?: object
}

/**
 * Decides whether a viewport state transition requires one-shot temporal history invalidation
 * (Q1 design「关键机制 3」): discrete camera ID cut, play/pause toggle, manual timeline seek or
 * loop jump, or scene edit — NEVER continuous orbit or smooth playback advance (including
 * multi-step playback catch-up signalled by `playbackTick`).
 */
export function shouldInvalidateViewportHistory(prev: ViewportHistoryKey | null, next: ViewportHistoryKey): boolean {
  if (!prev) return false
  if (prev.cameraView !== next.cameraView) return true
  if (prev.playing !== next.playing) return true
  const isPlaybackAdvance =
    prev.playing &&
    next.playing &&
    (next.playbackTick !== undefined && prev.playbackTick !== undefined
      ? next.playbackTick !== prev.playbackTick
      : next.timelineFrame === prev.timelineFrame + 1)
  if (prev.timelineFrame !== next.timelineFrame && !isPlaybackAdvance) return true
  if (prev.sourceScene !== undefined && next.sourceScene !== undefined) {
    if (prev.sourceScene !== next.sourceScene) return true
    if (!isPlaybackAdvance && prev.scene !== next.scene) return true
    return false
  }
  if (prev.scene !== next.scene) return !isPlaybackAdvance
  return false
}

/**
 * One frame's load (scene-performance「每帧统计」): the draws and triangles
 * three counted in the pipeline's passes, and the CPU milliseconds of all of
 * render(), its preparations (aerial perspective, volumes) included.
 */
export type FrameStats = { readonly draws: number; readonly triangles: number; readonly cpuMs: number }

/**
 * What run draws: three's render counts after it less before. three resets
 * them only as its animation loop begins a frame (r186 Animation.js), never
 * inside a render, so autoReset is left as it is.
 */
export function measure(counts: { readonly drawCalls: number; readonly triangles: number }, run: () => void, started = performance.now()): FrameStats {
  const draws = counts.drawCalls
  const triangles = counts.triangles
  run()
  return { draws: counts.drawCalls - draws, triangles: counts.triangles - triangles, cpuMs: performance.now() - started }
}

/**
 * A colour for something drawn straight onto the 'pipeline' canvas after
 * the picture (drei's axis widget): three writes it linear and nothing
 * encodes it, so it is given encoded once more to show as asked.
 */
export function overlayColor(hex: string): string {
  // Color decodes the hex to linear; written as is, that linear value shows
  // as if it were sRGB. Encoding twice makes what is written the sRGB value.
  const c = new Color(hex)
  const encode = (x: number) => (x <= 0.0031308 ? x * 12.92 : 1.055 * x ** (1 / 2.4) - 0.055)
  return `#${[c.r, c.g, c.b].map((x) => Math.round(Math.min(1, encode(encode(x))) * 255).toString(16).padStart(2, '0')).join('')}`
}

/**
 * DenoiseNode's noise texture (generateDefaultNoise, three r186), but from a
 * fixed seed: three's seeds it with Math.random, and with a pipeline per
 * picture no two exports of the same scene would be alike (AC-R1-3).
 */
function fixedNoise(size = 64): DataTexture {
  let seed = 0x5eed
  const random = () => {
    seed = (seed + 0x6d2b79f5) | 0
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
  const simplex = new SimplexNoise({ random })
  const data = new Uint8Array(size * size * 4)
  const at = (x: number, y: number) => (simplex.noise(x, y) * 0.5 + 0.5) * 255
  for (let i = 0; i < size; i++) {
    for (let j = 0; j < size; j++) {
      const k = (i * size + j) * 4
      data[k] = at(i, j)
      data[k + 1] = at(i + size, j)
      data[k + 2] = at(i, j + size)
      data[k + 3] = at(i + size, j + size)
    }
  }
  const texture = new DataTexture(data, size, size)
  texture.wrapS = RepeatWrapping
  texture.wrapT = RepeatWrapping
  texture.needsUpdate = true
  return texture
}

type StandIn = { meshes: Group; lights: Scene; shadows: (() => void)[] }

/**
 * What SceneRenderer.compile compiles: one copy of each kind of visible mesh
 * where the mesh is (geometry and material shared, its flags kept), and the
 * visible lights copied into a scene with the same environment and fog. A
 * copied light gets a shadow node of the kind its light has (three's
 * LightShadow.copy leaves it out, and the default one builds another shader:
 * the real materials compiled again on the next frame).
 */
function standIn(scene: Scene): StandIn {
  const shadows: (() => void)[] = []
  const lights = new Scene()
  lights.environment = scene.environment
  lights.environmentIntensity = scene.environmentIntensity
  lights.environmentRotation.copy(scene.environmentRotation)
  lights.fog = scene.fog
  const meshes = new Group()
  const kinds = new Set<string>()
  scene.updateMatrixWorld()
  scene.traverseVisible((o) => {
    const copyAt = (c: Object3D) => {
      c.matrixAutoUpdate = false
      c.matrix.copy(o.matrixWorld)
      return c
    }
    if ((o as Light).isLight) {
      const copy = o.clone(false) as Light
      const undo = shadowLike(o as Light, copy, cascadeSunShadow)
      if (undo) shadows.push(undo)
      lights.add(copyAt(copy))
      return
    }
    const mesh = o as Mesh
    if (!mesh.isMesh) return
    const materials = Array.isArray(mesh.material) ? mesh.material : [mesh.material]
    // What a pipeline depends on: the vertex layout, not the geometry itself.
    const layout = [...Object.keys(mesh.geometry.attributes).sort(), mesh.geometry.index ? 'indexed' : '']
    const kind = [mesh.type, ...layout, ...materials.map((m) => m.uuid), mesh.castShadow, mesh.receiveShadow, mesh.layers.mask].join('|')
    if (kinds.has(kind)) return
    kinds.add(kind)
    meshes.add(copyAt(mesh.clone(false)))
  })
  lights.updateMatrixWorld()
  return { meshes, lights, shadows }
}

/** Lets three free what it keeps for a stand-in: its meshes' render objects (and their pipelines), its lights' shadow maps. */
function disposeStandIn({ meshes, lights, shadows }: StandIn) {
  for (const undo of shadows) undo()
  for (const m of meshes.children) m.dispose()
  for (const l of lights.children as (Light & { shadow?: LightShadow })[]) {
    // Never drawn into, so three never set up freeing its textures; the materials bound the depth.
    l.shadow?.map?.depthTexture?.dispose()
    l.dispose()
  }
}

/** A stand-in being compiled: its meshes, and the passes it compiles for (with the target each compiles into) by their MRT (null: none). */
type Compiling = { meshes: ReadonlySet<Object3D>; passes: ReadonlyMap<Node | null, { node: PassNode; target: RenderTarget }> }
type RenderContext = { mrt: Node | null }
type RenderObjects = { get(object: Object3D, material: unknown, scene: unknown, camera: unknown, lightsNode: unknown, renderContext: RenderContext, ...rest: unknown[]): unknown }
type NodeManager = { getForRenderAsync(renderObject: { object: Object3D; context: RenderContext }): Promise<unknown> }
const compiling = new Set<Compiling>()
const wrapped = new WeakSet<object>()

/**
 * compileAsync (three r186) takes the renderer's target, MRT and context as
 * each render object is made and its material built, a task or more after
 * the call, with them as the frames have left them by then. The target and
 * MRT give a material its outputs; the context matters to the
 * real-time GI: its prepass and lighting pass draw the same materials, told
 * apart by the lighting pass's context (render objects and built materials
 * are cached by material and context, not by MRT). Compiled with the frames'
 * context, the two passes' stand-ins shared one built material, and one of
 * them got a shader of the wrong number of outputs (WebGPU refuses its
 * pipeline); the lighting pass's real meshes then compiled on the next frame,
 * holding the viewport for seconds. A render object reads the context when
 * made and a material reads all three when its build starts
 * (NodeBuilder.prebuild, synchronously), so for a stand-in's mesh the pass's
 * are set around those two calls alone.
 */
function asItsPass(renderer: SceneGPU['renderer']) {
  const inPass = <T>(object: Object3D, renderContext: RenderContext, call: () => T): T => {
    for (const c of compiling) {
      const pass = c.meshes.has(object) ? c.passes.get(renderContext.mrt) : undefined
      if (!pass) continue
      const target = renderer.getRenderTarget()
      const mrt = renderer.getMRT()
      const context = renderer.contextNode
      renderer.setRenderTarget(pass.target)
      renderer.setMRT(pass.node.getMRT())
      if (pass.node instanceof TransparentScenePass || pass.node instanceof GILightingPass)
        renderer.contextNode = pass.node.contextFor(context as PassContext)
      try {
        return call()
      } finally {
        renderer.setRenderTarget(target)
        renderer.setMRT(mrt)
        renderer.contextNode = context
      }
    }
    return call()
  }
  const { _objects: objects, _nodes: nodes } = renderer as unknown as { _objects: RenderObjects; _nodes: NodeManager }
  if (!wrapped.has(objects)) {
    wrapped.add(objects)
    const get = objects.get.bind(objects)
    objects.get = (object, material, scene, camera, lightsNode, renderContext, ...rest) => inPass(object, renderContext, () => get(object, material, scene, camera, lightsNode, renderContext, ...rest))
  }
  if (!wrapped.has(nodes)) {
    wrapped.add(nodes)
    const build = nodes.getForRenderAsync.bind(nodes)
    nodes.getForRenderAsync = (renderObject) => inPass(renderObject.object, renderObject.context, () => build(renderObject))
  }
}

/**
 * The call depths each pass has drawn its scene at. three r186 keeps a render context per target, MRT and depth of
 * nested render calls, and a built material per render context (RenderObject.getMaterialCacheKey); a pass's scene
 * is drawn inside the pipeline's quads, at more than one depth when nodes at different depths ask for it. Drawing a
 * pass alone at its depths builds what its frames will draw with.
 */
const passDepths = new WeakMap<PassNode, Set<number>>()

/** Keeps passDepths for a pass: its scene renders one call below the one that asks for it. */
function trackDepth(renderer: SceneGPU['renderer'], node: PassNode) {
  const internals = renderer as unknown as { _callDepth: number }
  const before = node.updateBefore.bind(node)
  node.updateBefore = (frame) => {
    let depths = passDepths.get(node)
    if (!depths) passDepths.set(node, (depths = new Set()))
    depths.add(internals._callDepth + 1)
    return before(frame)
  }
}

/**
 * Starts building what a pipeline's scene passes draw with, drawing nothing (drawBuilt dry): each pass alone at its
 * depths. True once nothing is left to build.
 */
function buildPasses(renderer: SceneGPU['renderer'], built: Built): boolean {
  return drawBuilt(renderer, () => built.scenePasses.forEach((n) => drawPassAlone(renderer, n)), true)
}

/** Draws a pass's scene alone, at each depth its frames draw it at (passDepths); none known, nothing. */
function drawPassAlone(renderer: SceneGPU['renderer'], node: PassNode) {
  const internals = renderer as unknown as { _callDepth: number }
  const was = internals._callDepth
  for (const depth of [...(passDepths.get(node) ?? [])]) {
    internals._callDepth = depth - 1
    try {
      node.updateBefore({ renderer } as unknown as Parameters<PassNode['updateBefore']>[0])
    } finally {
      internals._callDepth = was
    }
  }
}

/**
 * What the scene's passes build shaders for, hashed: the visible lights (three builds every lit material again for
 * another set: LightsNode.customCacheKey, their ids, shadows, a spot's map) and the visible meshes' materials and
 * their versions (a model loaded, a material swapped).
 */
function shadingOf(scene: Scene): number {
  let h = 0
  const add = (n: number) => (h = (Math.imul(h, 31) + n) | 0)
  scene.traverseVisible((o) => {
    const l = o as Light & { map?: { id: number } | null }
    if (l.isLight) {
      add(l.id)
      add(l.castShadow ? 1 : 0)
      add(l.map?.id ?? -1)
      return
    }
    const mesh = o as Mesh
    if (!mesh.isMesh) return
    add(mesh.id)
    for (const m of Array.isArray(mesh.material) ? mesh.material : [mesh.material]) {
      add((m as unknown as { id: number }).id)
      add(m.version)
    }
  })
  return h
}

type Shadowing = DirectionalLight | SpotLight

const lightAt = /*@__PURE__*/ new Vector3()
const targetAt = /*@__PURE__*/ new Vector3()

/**
 * The light the real-time GI traces contact shadows from (R2 design「实时 GI
 * 管线」): the sun (Lighting.tsx marks it) while it is up; else the
 * shadow-casting light that lights the scene most, a directional light by
 * its intensity, a spot by its intensity over the distance to its target
 * squared, both where the world has them. A point light has no one direction
 * to trace along.
 */
export function mainLight(scene: Object3D): Shadowing | null {
  let sun: Shadowing | null = null
  let best: Shadowing | null = null
  let most = 0
  scene.traverseVisible((o) => {
    const light = o as Shadowing
    if (!(light as DirectionalLight).isDirectionalLight && !(light as SpotLight).isSpotLight) return
    if (light.intensity <= 0) return
    if (light.userData.sun === true) {
      sun = light
      return
    }
    if (!light.castShadow) return
    const lux = (light as SpotLight).isSpotLight ? light.intensity / Math.max(light.getWorldPosition(lightAt).distanceToSquared(light.target.getWorldPosition(targetAt)), 0.01) : light.intensity
    if (lux > most) {
      most = lux
      best = light
    }
  })
  return sun ?? best
}

/**
 * How a frame is drawn, which decides the pipeline: the real-time GI or the
 * workbench; the real-time GI's world-space layer, once ready (S1); its
 * probes, once warm (S2).
 */
type Look = {
  wireframe: boolean
  blur: boolean
  transparent: boolean
  gi: boolean
  quality: Quality
  accumulate: boolean
  exportReflectMode: ExportReflectMode
  exportSharpen: number | null
  trace: TraceHandle | null
  world: ProbeView | null
  /** 0: off, 1: 1-attachment RGBA8 shadow mask (0..4 casters), 2: 2-attachment mask (5..8 casters). */
  tracedShadows: 0 | 1 | 2
  finalGather: boolean
}

const keyOf = ({ wireframe, blur, transparent, gi, quality, accumulate, exportReflectMode, exportSharpen, trace, world, tracedShadows, finalGather }: Look) =>
  wireframe
    ? 'wire'
    : `${gi ? `gi-${quality}${trace ? `+trace-${trace.key}` : ''}${world ? '+probes' : ''}${world?.guardPhysicalSky ? '+guard' : ''}${tracedShadows > 0 ? `+tshad${tracedShadows}` : ''}${finalGather ? '+fg' : ''}` : 'shaded'}${blur ? '+dof' : ''}${transparent ? '+transparent' : ''}${accumulate ? '+acc' : ''}${exportReflectMode !== DEFAULT_EXPORT_REFLECT_MODE ? `+ref-${exportReflectMode}` : ''}${exportSharpen !== null ? `+sharp-${exportSharpen}` : ''}`

/** A picture's warm-up frames dispatched in one run, some 40 ms of the page's time (warm). */
const WARM_CHUNK = 16

/**
 * Whether the viewport may keep drawing with a's pipeline while b's shaders build (SceneRenderer.render): what a
 * draws with stays as it was, the same world-space layer if any and the probes through the same view. Into or
 * within the real-time GI (the layer or the probes coming on, the solid view to the rendered one, the blur), not
 * out of it or into or out of wireframe: those build as before.
 */
const keeps = (a: Look, b: Look) => b.gi && a.wireframe === b.wireframe && a.transparent === b.transparent && (!a.trace || a.trace.key === b.trace?.key) && (!a.world || a.world === b.world)

/**
 * While the viewport has no built pipeline on screen yet (`built === null`), let the first
 * compatible GI `next` pipeline finish compiling and break the black screen instead of discarding
 * it mid-compile when `+trace` or `+probes` arrive; user mode/DOF/transparency toggles or trace
 * invalidation still drop `next` immediately.
 */
export const shouldKeepFirstNext = (
  built: Pick<Look, 'gi'> | null,
  next: Pick<Look, 'gi' | 'blur' | 'wireframe' | 'transparent' | 'trace' | 'world'> | null,
  target: Pick<Look, 'gi' | 'blur' | 'wireframe' | 'transparent' | 'trace' | 'world'>,
): boolean =>
  !built &&
  next !== null &&
  keeps(next as Look, target as Look) &&
  next.gi === target.gi &&
  next.blur === target.blur

/** The pipeline's structure apart from what it draws with (keyOf without the layer's and probes' serials): its passes draw at the same depths. */
const shapeOf = (look: Look) =>
  `${look.gi}|${look.wireframe}|${look.transparent}|${look.quality}|${look.blur}|${look.accumulate}|${look.trace !== null}|${look.world !== null}|${look.tracedShadows}|${look.finalGather}`

/** Device-scoped latch disabling traced shadows after a single-pass failure (Q4 J6: keeps TraceBase probes/reflections alive). */
const tracedShadowsDisabled = new WeakSet<SceneGPU>()
const finalGatherDisabled = new WeakSet<SceneGPU>()
export function clearFinalGatherDisabled(gpu: SceneGPU) { finalGatherDisabled.delete(gpu) }

/** Resets the device-scoped traced-shadow disable latch (unit tests / e2e teardown only). */
export function clearTracedShadowsDisabled(gpu: SceneGPU) {
  tracedShadowsDisabled.delete(gpu)
}

/** The depths a picture's scene passes draw at, each pass's in the pipeline's order, by its shape (SceneRenderer.prepare). */
const pictureDepths = new Map<string, Set<number>[]>()

const accumulateSize = /*@__PURE__*/ new Vector2()
const canvasSize = /*@__PURE__*/ new Vector2()
let accumulateState: ReturnType<typeof RendererUtils.resetRendererState> | undefined

/**
 * Equal-weight running-average blend factor for zero-based sample index `k`:
 * `1` on warmup (`k < 0`) and the first valid sample (`k === 0`, overwriting the buffer),
 * and `1 / (k + 1)` for `k > 0`.
 */
export function accumulateWeight(sampleIndex: number): number {
  return sampleIndex <= 0 ? 1 : 1 / (sampleIndex + 1)
}

/**
 * Drives pre-capture frames before `g.capture()` draws the final (`frames`-th) frame.
 * For `realtime_gi` accumulation (`trackExportGI`), continues drawing until `drawnExportCount()`
 * reaches `frames - 1` so a mid-export `trace().fail(true)` pipeline fallback still delivers
 * a full sample sequence (`k = frames - 1 - settleWarmup` on capture), bounded by `maxAttempts`
 * (`frames * 2`) alongside `signal`, `isLost`, and `deadline`.
 */
export async function runExportPreCaptureFrames(opts: {
  frames: number
  trackExportGI: boolean
  drawnExportCount: () => number
  drawOne: () => void
  settle: () => Promise<void>
  isLost: () => boolean
  signal?: AbortSignal
  deadline?: number
  onProgress?: (completed: number) => void
  maxAttempts?: number
}): Promise<number> {
  const target = opts.frames - 1
  if (target <= 0) return 0
  const limit = opts.maxAttempts ?? opts.frames * 2
  let attempts = 0
  let completed = 0
  while (completed < target && attempts < limit) {
    if (opts.signal?.aborted) throw new DOMException('Aborted', 'AbortError')
    attempts++
    opts.drawOne()
    await opts.settle()
    if (opts.signal?.aborted) throw new DOMException('Aborted', 'AbortError')
    if (opts.isLost()) throw new DeviceLostError()
    if (opts.deadline !== undefined && performance.now() > opts.deadline) throw new ShotTimeout()
    completed = opts.trackExportGI ? opts.drawnExportCount() : attempts
    if (completed > 0 && (completed % 4 === 0 || completed === target)) opts.onProgress?.(Math.min(completed, target))
  }
  return attempts
}

/**
 * Whole-picture export capture & validation loop (Q4 design §5.2):
 * drives pre-capture frames AND final `captureFinal()` under a shared draw budget
 * (`maxTotalDraws = frames * 2`), waiting on `waitWatchedPipelines()` and verifying
 * `checkFallback() === false`, unchanged `exportGeneration`, and full `drawnExportCount >= frames`
 * before accepting a candidate image. Discards any failed/mid-fallback candidate and retries
 * cleanly from `k = -settleWarmup`; throws when the shared budget is exhausted.
 */
export async function runExportCaptureLoop<T>(opts: {
  frames: number
  trackExportGI: boolean
  drawnExportCount: () => number
  /** Permit one pending submission only for static, fully initialized FG pictures. */
  allowOverlap?: () => boolean
  exportGeneration: () => number
  drawOne: () => void
  captureFinal: () => T | Promise<T>
  settle: () => Promise<void>
  waitWatchedPipelines: () => Promise<void>
  checkFallback: () => boolean
  fallbackDomains?: () => number
  onRetry?: () => void
  isLost: () => boolean
  signal?: AbortSignal
  deadline?: number
  onProgress?: (completed: number) => void
  maxTotalDraws?: number
}): Promise<{ result: T; totalDraws: number; generation: number }> {
  const checkGuards = () => {
    if (opts.signal?.aborted) throw new DOMException('Aborted', 'AbortError')
    if (opts.isLost()) throw new DeviceLostError()
    if (opts.deadline !== undefined && performance.now() > opts.deadline) throw new ShotTimeout()
  }
  const targetPre = Math.max(0, opts.frames - 1)
  if (!opts.trackExportGI) {
    let draws = 0
    while (draws < targetPre) {
      checkGuards()
      draws++
      opts.drawOne()
      await opts.settle()
      checkGuards()
      if (draws % 4 === 0 || draws === targetPre) opts.onProgress?.(draws)
    }
    checkGuards()
    const result = await opts.captureFinal()
    draws++
    return { result, totalDraws: draws, generation: opts.exportGeneration() }
  }

  // The optional caller budget is a ceiling. Only a new domain in a later generation
  // can grant another full retry. Simultaneous failures invalidate one candidate.
  const ceiling = opts.maxTotalDraws ?? Infinity
  let limit = Math.min(ceiling, opts.frames * 2)
  let known = opts.fallbackDomains?.() ?? 0
  let failedGeneration: number | undefined
  let retries = 0
  const invalidated = () => {
    if (!opts.checkFallback()) return false
    if (!opts.fallbackDomains) return true
    const mask = opts.fallbackDomains()
    const generation = opts.exportGeneration()
    if (!(mask & ~known) || retries >= 2) throw new Error('导出图渲染管线多次降级后仍未能完成完整图像，请重试')
    known |= mask
    if (failedGeneration !== undefined && generation !== failedGeneration) {
      limit = Math.min(ceiling, opts.frames * 3)
    }
    failedGeneration = generation
    retries++
    opts.onRetry?.()
    return true
  }
  let totalDraws = 0
  let pendingFallback = false
  while (totalDraws < limit) {
    checkGuards()
    // Pre-capture frames: draw until current generation reaches frames - 1 without pending fallback.
    while ((pendingFallback || opts.drawnExportCount() < targetPre) && totalDraws < limit) {
      checkGuards()
      pendingFallback = false
      totalDraws++
      opts.drawOne()
      const pending = opts.drawnExportCount()
      // Avoid a CPU/GPU bubble every sample. The WebGPU queue keeps
      // writes, draws and ping-pong targets ordered. Bound the batch to
      // two and retain compilation, progress and pre-capture fences.
      const overlap = pending >= 5 && (pending & 1) === 1 && pending < targetPre && totalDraws < limit && opts.allowOverlap?.()
      let retry = false
      try {
        if (!overlap) await opts.settle()
        await opts.waitWatchedPipelines()
        checkGuards()
        retry = invalidated()
      } catch (error) {
        if (overlap) await opts.settle()
        throw error
      }
      if (retry) {
        if (overlap) await opts.settle()
        // Fallback just latched: force next drawOne() to rebuild into fallback generation instead of capturing.
        pendingFallback = true
        continue
      }
      const completed = opts.drawnExportCount()
      if (completed > 0 && (completed % 4 === 0 || completed === targetPre)) opts.onProgress?.(Math.min(completed, targetPre))
    }
    if (pendingFallback || opts.drawnExportCount() < targetPre || totalDraws >= limit) break

    // Pre-capture guard: if a fallback is already latched, rebuild in the fallback generation instead of capturing.
    if (invalidated()) {
      pendingFallback = true
      continue
    }

    // Final capture frame + post-capture validation fence.
    checkGuards()
    const genBefore = opts.exportGeneration()
    totalDraws++
    const candidate = await opts.captureFinal()
    await opts.waitWatchedPipelines()
    checkGuards()
    const tripped = invalidated()
    const genAfter = opts.exportGeneration()
    const countAfter = opts.drawnExportCount()
    if (!tripped && genAfter === genBefore && countAfter >= opts.frames) {
      return { result: candidate, totalDraws, generation: genAfter }
    }
    // Discard failed / partial candidate and retry cleanly in the fallback generation.
    if (tripped) pendingFallback = true
  }
  throw new Error('导出图渲染管线多次降级后仍未能完成完整图像，请重试')
}

/**
 * The running equal-weight average of a picture's frames, in linear half float:
 * for zero-based sample index `k` (shared with `withExportJitter` in GI export):
 * - `k < 0`: warmup/settle frame (evaluates upstream input, overwritten cleanly at `k = 0`);
 * - `k === 0`: exact overwrite (`weight = 1`, hard-selected so stale/uninitialized target data never blends in);
 * - `k > 0`: `mix(previous, input, 1 / (k + 1))`.
 * Two targets in turn; the node is the latest average.
 */
export class AccumulateNode extends TempNode {
  private readonly input: Node<'vec4'>
  private readonly warmup: number
  private targets: [RenderTarget, RenderTarget] = [new RenderTarget(1, 1, { type: HalfFloatType, depthBuffer: false }), new RenderTarget(1, 1, { type: HalfFloatType, depthBuffer: false })]
  private readonly weight = uniform(1)
  private readonly previous = texture(this.targets[0].texture)
  private readonly latest = texture(this.targets[1].texture)
  private readonly material = new NodeMaterial()
  private readonly quad = new QuadMesh(this.material)
  private frames = 0
  private externalSampleIndex: number | null = null
  private _lastSampleIndex = -1
  private _lastWeight = 1

  constructor(input: Node<'vec4'>, warmup: number) {
    super('vec4')
    this.input = input
    this.warmup = warmup
    this.updateBeforeType = NodeUpdateType.FRAME
  }

  /** Latches the zero-based sample index `k` shared with `withExportJitter` before `pipeline.render()`. */
  setSampleIndex(k: number | null) {
    this.externalSampleIndex = k
  }

  /** Resets frame counter and shared sample index for a fresh accumulation sequence. */
  reset() {
    this.frames = 0
    this.externalSampleIndex = null
    this._lastSampleIndex = -1
    this._lastWeight = 1
    this.weight.value = 1
  }

  // Secondary light buffers have separate quad materials. Keeping them out
  // of the presentation shader preserves its 16-texture binding budget.
  private _companions: AccumulateNode[] = []
  attach(...buffers: AccumulateNode[]) {
    this._companions = buffers
  }

  get resolvedTexture() {
    return this.targets[0].texture
  }

  get lastSampleIndex(): number {
    return this._lastSampleIndex
  }

  get lastWeight(): number {
    return this._lastWeight
  }

  setup(builder?: NodeBuilder) {
    for (const buffer of this._companions) buffer.setup(builder)
    this.material.fog = false
    const shared = (builder as unknown as { getSharedContext?: () => unknown } | undefined)?.getSharedContext?.()
    if (shared) this.material.contextNode = context(shared as never)
    const prev = this.previous.sample(uv()).toConst()
    const curr = this.input.toConst()
    const blended = mix(prev, curr, this.weight).toConst()
    this.material.fragmentNode = this.weight.greaterThanEqual(1).select(curr, blended)
    this.material.needsUpdate = true
    return this.latest
  }

  updateBefore(frame: NodeFrame): undefined {
    const renderer = frame.renderer!
    const { width, height } = renderer.getDrawingBufferSize(accumulateSize)
    for (const t of this.targets) t.setSize(width, height)
    const [read, write] = this.targets
    const k = this.externalSampleIndex !== null ? this.externalSampleIndex : this.frames - this.warmup
    this.frames++
    this._lastSampleIndex = k
    const w = accumulateWeight(k)
    this._lastWeight = w
    this.weight.value = w
    this.previous.value = read.texture
    // Made on the first call (three's own nodes keep theirs the same way).
    accumulateState = RendererUtils.resetRendererState(renderer, accumulateState as never)
    renderer.setMRT(null)
    renderer.setRenderTarget(write)
    this.quad.render(renderer)
    RendererUtils.restoreRendererState(renderer, accumulateState)
    this.latest.value = write.texture
    this.targets = [write, read]
    for (const buffer of this._companions) {
      buffer.setSampleIndex(k)
      buffer.updateBefore(frame)
    }
    return undefined
  }

  dispose() {
    super.dispose()
    for (const t of this.targets) t.dispose()
    this.material.dispose()
  }
}

/** three's typings leave most display nodes untyped; these all give a colour. */
const vec4Of = (node: Node) => node as Node<'vec4'>

/**
 * A pass drawn without the scene's background, cleared to transparent: the
 * overlay pass, where only the gizmo may cover the picture, and wireframe's
 * picture, whose plain background is laid under it after tone mapping (the
 * WebGL viewport drew wireframe straight to the canvas, where the clear
 * colour is not tone mapped).
 */
class BackgroundlessPass extends PassNode {
  updateBefore(frame: Parameters<PassNode['updateBefore']>[0]) {
    const scene = this.scene as Scene
    const renderer = frame.renderer!
    const background = scene.background
    const alpha = renderer.getClearAlpha()
    scene.background = null
    renderer.setClearAlpha(0)
    try {
      return super.updateBefore(frame)
    } finally {
      scene.background = background
      renderer.setClearAlpha(alpha)
    }
  }
}

/**
 * Transparent sky/background Workbench pass: clears RGB+alpha to (0, 0, 0, 0)
 * and injects transparentContext(base) while keeping clearColor and context
 * untouched for subsequent non-transparent passes on the same renderer.
 */
class TransparentScenePass extends BackgroundlessPass {
  contextFor(base: PassContext): PassContext {
    return transparentContext(base)
  }

  updateBefore(frame: Parameters<PassNode['updateBefore']>[0]) {
    const renderer = frame.renderer!
    const base = renderer.contextNode
    const prevColor = renderer.getClearColor(new Color())
    const prevAlpha = renderer.getClearAlpha()
    renderer.setClearColor(0x000000, 0)
    renderer.contextNode = this.contextFor(base as PassContext)
    try {
      return super.updateBefore(frame)
    } finally {
      renderer.contextNode = base
      renderer.setClearColor(prevColor, prevAlpha)
    }
  }
}

type SmaaInternals = {
  setup(builder: NodeBuilder): unknown
  textureNode: TSLNode & { uvNode?: TSLNode }
  _invSize: TSLNode
  _materialEdges: { fragmentNode: unknown; needsUpdate: boolean }
}

/**
 * Expands upstream SMAANode edge detection to four channels max(|dR|, |dG|, |dB|, |dA|)
 * so dark silhouettes (< 0.1 sRGB) over transparent backgrounds are detected and blended.
 *
 * Checked against three 0.186.1 examples/jsm/tsl/display/SMAANode.js:
 *   - lines 284-351 (SMAAEdgeDetection)
 *   - lines 656-658 (_materialEdges assignment)
 */
export function installTransparentSMAA(aa: SmaaInternals): void {
  const origSetup = aa.setup.bind(aa)
  aa.setup = (builder: NodeBuilder) => {
    const result = origSetup(builder)
    const smaaThreshold = 0.1
    const edge = (c: TSLNode, sampleUV: TSLNode): TSLNode => {
      const t = abs(c.sub(aa.textureNode.sample(sampleUV))) as unknown as TSLNode
      return max(max(t.r, t.g), max(t.b, t.a))
    }
    const edges4ch = Fn(() => {
      const uvNode = aa.textureNode.uvNode || uv()
      const vOffset0 = vec4(uvNode.xy, uvNode.xy).add(vec4(aa._invSize.xy, aa._invSize.xy).mul(vec4(-1.0, 0.0, 0.0, -1.0))).toVertexStage()
      const vOffset1 = vec4(uvNode.xy, uvNode.xy).add(vec4(aa._invSize.xy, aa._invSize.xy).mul(vec4(1.0, 0.0, 0.0, 1.0))).toVertexStage()
      const vOffset2 = vec4(uvNode.xy, uvNode.xy).add(vec4(aa._invSize.xy, aa._invSize.xy).mul(vec4(-2.0, 0.0, 0.0, -2.0))).toVertexStage()
      const threshold = vec2(smaaThreshold, smaaThreshold)
      const delta = vec4().toVar()
      const c = aa.textureNode.sample(uvNode).toVar()
      delta.x = edge(c, vOffset0.xy)
      delta.y = edge(c, vOffset0.zw)
      const edges = step(threshold, delta.xy).toVar()
      dot(edges, vec2(1.0, 1.0)).equal(0).discard()
      delta.z = edge(c, vOffset1.xy)
      delta.w = edge(c, vOffset1.zw)
      let maxDelta: TSLNode = max(max(delta.x, delta.y), max(delta.z, delta.w)).toVar()
      delta.z = edge(c, vOffset2.xy)
      delta.w = edge(c, vOffset2.zw)
      maxDelta = max(maxDelta, max(delta.z, delta.w))
      edges.xy.mulAssign(vec2((step as unknown as (...args: unknown[]) => TSLNode)(float(0.5).mul(maxDelta), delta.xy)))
      return vec4(edges, 0, 0)
    })
    aa._materialEdges.fragmentNode = edges4ch()
    aa._materialEdges.needsUpdate = true
    return result
  }
}

type Built = {
  key: string
  look: Look
  /** Every pass that draws the scene, the overlay's too: drawn alone while new lights' materials build (render). */
  scenePasses: PassNode[]
  pipeline: RenderPipeline
  /** The scene passes with the layers each draws, to compile for (SceneRenderer.compile). */
  passes: { node: PassNode; layers: Layers }[]
  /** The AO node, when the look has one: its resolution follows aoPixelRatio. */
  ao: ReturnType<typeof ao> | null
  aoOn: { value: number } | null
  /** The night look's strength, a uniform of the output node. */
  nightLook: { value: number }
  /** The blur, when the look has it. */
  dof: Dof | null
  /** Wireframe's plain background, laid under the tone-mapped picture. */
  background: { value: Color }
  /** The real-time GI's graph, when this is one. */
  gi: RealtimeGI | null
  /** Multi-frame accumulation node (exports / render_view), driven by shared zero-based sample index `k` in GI export. */
  accumulate: AccumulateNode | null
  channels?: { diffuse: AccumulateNode; specular: AccumulateNode }
  /** Unjittered settle warmup frames skipped before equal-weight export SSAA begins (`0` or `2`). */
  settleWarmup: number
  dispose(): void
}

export class SceneRenderer {
  private readonly gpu: SceneGPU
  private readonly scene: Scene
  private readonly overlays: Overlays
  /** The viewport's renderer, the one with overlays to draw; an export's has none. */
  private readonly viewport: boolean
  private tracing?: TraceBase
  private built: Built | null = null
  /** The viewport's next pipeline, drawn while its shaders build in the background and taken up once they are (render). */
  private next: Built | null = null
  /** Where a first pipeline draws while none is shown yet (aside). */
  private scratch: RenderTarget | null = null
  /** What the last frame drawn shaded (shadingOf). */
  private shading: number | null = null
  private width = -1
  private height = -1
  private pixelRatio = -1
  private aoPixelRatio = -1
  private effectPixelRatio = -1
  /** Monotonic count of export/render_view frames actually rendered by this SceneRenderer (Q1 design「关键机制 1」). */
  private drawnExportFrames = 0
  /** Monotonic generation incremented each time `built` is replaced (used by runExportCaptureLoop to reject mixed-generation captures). */
  private _exportGeneration = 0
  /**
   * The last compile's stand-in, kept until the next compile is done: three
   * frees a pipeline nothing draws with, and the meshes it stood in for take
   * its pipelines only on the frame after the light shows. Each is freed in
   * turn, so a session of light edits does not pile them up.
   */
  private kept: { standIn: StandIn; order: number } | null = null
  private compiles = 0
  private disposed = false
  private stats: FrameStats = { draws: 0, triangles: 0, cpuMs: 0 }
  /**
   * The probes (S2 design「持有者」): the viewport's kept across its pipelines
   * while the proxies they trace are the same layer; a picture's its own.
   */
  private probes: ProbeVolume | null = null
  /** The viewport's probes for more levels, warming in the background while these draw (S2 design「级数」). */
  private growing: ProbeVolume | null = null
  /** What the pipelines read the probes through, and the volume bound to it the last frame drawn with them. */
  private view: ProbeView | null = null
  private viewing: ProbeVolume | null = null
  /** A picture's probes warmed (warm): frozen from then on, if pictures freeze them (engines.ts PICTURE_AFTER_WARMUP). */
  private warmedVolume: { volume: ProbeVolume; preExposure: number } | null = null
  /** Frames this renderer has stepped its probes for: their rays' turn and random numbers come from it alone (P3). */
  private frames = 0

  /** `camera` is the one camera every frame is drawn from; the passes keep it. */
  private readonly camera: Camera
  /** The viewport's: asks for a frame once what compiles ahead of it is ready. */
  private readonly redraw: (() => void) | null

  private readonly splitLight: boolean

  constructor(gpu: SceneGPU, scene: Scene, camera: Camera, overlays: Overlays = noOverlays, redraw: (() => void) | null = null, splitLight = false) {
    this.splitLight = splitLight
    installTransparentTransmission()
    this.gpu = gpu
    this.camera = camera
    this.scene = scene
    this.overlays = overlays
    this.viewport = overlays !== noOverlays
    this.redraw = redraw
    // With staged builds, new lights become visible to the next frame's actual passes. render() holds the last
    // picture until those shaders are ready. The older stand-in compile targets the previous look during a mode
    // switch and races the staged builders over three's shared node state. Keep it only for the synchronous path.
    if (this.viewport) gpu.compiler = () => pageYields ? Promise.resolve() : this.compile()
  }

  /**
   * Compiles the scene for this pipeline's passes as they draw it, with the
   * lights it has at the moment of the call (objects/SceneLights.tsx shows a
   * new light only for that moment). Two things in WebGPU (three r186) keep
   * a plain compileAsync from it, and a new light held the viewport for 5
   * seconds while every lit material compiled on the next frame:
   *  - a pipeline belongs to its target's formats: compiling for the canvas
   *    leaves the passes (MSAA, half float, the normals MRT) to compile on
   *    their first frame;
   *  - compileAsync builds the materials later, a few per task, with the
   *    scene's lights as the frames have left them by then.
   * So each pass compiles a stand-in: one copy of each kind of mesh (sharing
   * geometry and material) lit by copies of the lights in a scene of its
   * own. three keeps programs and pipelines by their code and state, so the
   * real meshes find them ready. Before the first frame, the canvas's.
   */
  compile(): Promise<void> {
    const renderer = this.gpu.renderer
    const { scene, camera } = this
    if (!this.built) return renderer.compileAsync(scene, camera)
    const next = standIn(scene)
    const { meshes, lights } = next
    const order = ++this.compiles
    // A pipeline depends on its target's formats and samples, not its size. The
    // pass itself may be resized or rebuilt (the look changing) while this compiles:
    // its targets would be freed under the compile.
    const targets = this.built.passes.map(({ node }) => {
      const t = node.renderTarget.clone()
      t.setSize(1, 1)
      return t
    })
    asItsPass(renderer)
    const entry: Compiling = { meshes: new Set(meshes.children), passes: new Map(this.built.passes.map(({ node }, i) => [node.getMRT(), { node, target: targets[i] }])) }
    compiling.add(entry)
    // compileAsync reads the target before its first await (the MRT and context again later: asItsPass).
    const compiles = this.built.passes.map(({ node, layers: drawn }, i) => {
      const target = renderer.getRenderTarget()
      const targetMRT = renderer.getMRT()
      const mask = camera.layers.mask
      renderer.setRenderTarget(targets[i])
      renderer.setMRT(node.getMRT())
      camera.layers.mask = drawn.mask
      try {
        return renderer.compileAsync(meshes, camera, lights)
      } finally {
        renderer.setRenderTarget(target)
        renderer.setMRT(targetMRT)
        camera.layers.mask = mask
      }
    })
    const freeTargets = () => {
      compiling.delete(entry)
      for (const t of targets) {
        t.dispose()
        // A cloned target's depth is not its own to three, which leaves it out of dispose().
        t.depthTexture?.dispose()
      }
    }
    return Promise.all(compiles).then(
      () => {
        freeTargets()
        // Compiles may finish out of order; the last one asked for is the scene as it is.
        if (this.disposed || (this.kept && this.kept.order > order)) return disposeStandIn(next)
        if (this.kept) disposeStandIn(this.kept.standIn)
        this.kept = { standIn: next, order }
      },
      (error: unknown) => {
        freeTargets()
        disposeStandIn(next)
        throw error
      },
    )
  }

  private build(look: Look, effectScale = 1): Built {
    const { wireframe, blur } = look
    const { scene, camera, gpu } = this
    const disposables: { dispose(): void }[] = []
    const own = <T extends { dispose(): void }>(n: T) => (disposables.push(n), n)
    const msaa = gpu.compatibility ? 0 : 4
    let passes: Built['passes']
    let picture: Node<'vec4'>
    const background = uniform(new Color())
    let aoNode: ReturnType<typeof ao> | null = null
    let aoOn: { value: number } | null = null
    let dof: Dof | null = null
    let gi: RealtimeGI | null = null
    let accumulateNode: AccumulateNode | null = null
    let channels: Built['channels']
    const settleWarmup = look.gi && look.accumulate ? exportWarmupFrames('realtime_gi', look.exportReflectMode) : 0
    if (look.gi) {
      // The viewport's helpers, apart from the GI and laid over it (realtimeGI.ts aside); an export has none.
      let aside: PassNode | null = null
      if (this.viewport) {
        aside = own(new BackgroundlessPass(PassNode.COLOR, scene, camera, { samples: 0 }))
        aside.setLayers(layers(ASIDE_LAYER))
        aside.getTexture('output').type = UnsignedByteType
      }
      const tracedShadowConfig =
        look.tracedShadows > 0 && look.trace
          ? {
              layer: look.trace.reflect,
              tables: look.trace.tables,
              tier: look.trace.tier,
              binding: gpu.cache('tracedShadowBinding', () => tracedShadowBindingFor(gpu.renderer)),
              maskCount: look.tracedShadows as 1 | 2,
            }
          : null
      gi = own(
        realtimeGI(scene, camera, {
          viewport: this.viewport,
          quality: look.quality,
          layers: layers(0),
          pictureLayers: look.transparent ? layers(0) : layers(0, SKY_LAYER),
          aside: aside && { color: aside.getTextureNode(), depth: aside.getTextureNode('depth') },
          noise: fixedNoise,
          mainLight: () => mainLight(scene),
          redraw: this.redraw,
          // The reflections' hits lit by the probes as the screen is (S2 design「命中点的间接光」).
          trace: look.trace && hitShading(look.trace.reflect, look.trace.tables, scene, look.world && { probes: look.world, fill: AMBIENT_FILL }),
          world: look.trace && look.world ? { probes: look.world, ambient: look.trace.tables.ambient, fill: AMBIENT_FILL, ao: gpuTestHooks.probeAO } : null,
          transparent: look.transparent,
          accumulate: look.accumulate,
          exportReflectMode: look.exportReflectMode,
          effectScale,
          tracedShadows: tracedShadowConfig,
          finalGather: look.finalGather && look.trace ? { layer: look.trace.reflect, tables: look.trace.tables, tier: look.trace.tier } : null,
        }),
      )
      if (gpuTestHooks.passOrderLog) {
        const hookPass = (label: string, node: { updateBefore(frame: unknown): unknown } | null | undefined) => {
          if (!node) return
          const orig = node.updateBefore.bind(node)
          node.updateBefore = (f: unknown) => {
            const isPrepare = typeof (f as { frameId?: unknown } | null)?.frameId !== 'number'
            gpuTestHooks.passOrderLog?.push(isPrepare ? `prepare:${label}` : label)
            return orig(f)
          }
        }
        hookPass('prepass', gi.prepass)
        hookPass('shadowMask', gi.shadowMask)
        hookPass('lit', gi.passes[0]?.node)
      }
      passes = aside ? [...gi.passes, { node: aside, layers: layers(ASIDE_LAYER) }] : gi.passes
      aoOn = gi.aoOn
      picture = gi.color
      if (blur) {
        dof = depthOfField(picture, gi.depth, 128, look.transparent)
        disposables.push(dof)
        picture = dof.output
      }
      if (look.accumulate) {
        accumulateNode = own(new AccumulateNode(picture, settleWarmup))
        picture = accumulateNode as unknown as Node<'vec4'>
        if (this.splitLight) {
          if (blur) throw new Error('分层光照须使用无景深机位')
          const diffuse = own(new AccumulateNode(gi.indirectDiffuse, settleWarmup))
          const specular = own(new AccumulateNode(gi.indirectSpecular, settleWarmup))
          channels = { diffuse, specular }
          accumulateNode.attach(diffuse, specular)
        }
      }
    } else {
      const beautyLayers = look.transparent ? layers(0, ASIDE_LAYER) : layers(0, ASIDE_LAYER, SKY_LAYER)
      const beauty = own(
        wireframe
          ? new BackgroundlessPass(PassNode.COLOR, scene, camera, { samples: msaa })
          : look.transparent
            ? new TransparentScenePass(PassNode.COLOR, scene, camera, { samples: msaa })
            : pass(scene, camera, { samples: msaa }),
      )
      beauty.setLayers(beautyLayers)
      passes = [{ node: beauty, layers: beautyLayers }]
      picture = beauty
      if (!wireframe) {
        // Multisampled depth cannot be sampled by the AO: the prepass has none.
        const prepass = own(pass(scene, camera, { samples: 0 }))
        // Leaves out what three lists as transparent: the slots renderPolicy calls see-through
        // (materials/principled.ts), which sets the material's transparent from it.
        prepass.transparent = false
        // The surfaces' own normals, as GTAOPass drew them (MeshNormalMaterial over the scene): no
        // maps, and no lights, so a new light compiles only the picture's materials.
        prepass.overrideMaterial = own(new MeshBasicNodeMaterial())
        prepass.setLayers(layers(0))
        prepass.setMRT(mrt({ output: normalView }))
        passes.push({ node: prepass, layers: layers(0) })
        const normal = prepass.getTextureNode()
        const depth = prepass.getTextureNode('depth')
        aoNode = own(ao(depth, normal, camera))
        // GTAOPass's Poisson denoise, as it was set up there.
        const clean = own(denoise(aoNode.getTextureNode(), depth, normal, camera))
        clean.lumaPhi.value = 10
        clean.depthPhi.value = 2
        clean.normalPhi.value = 3
        clean.radius.value = 8
        ;(clean.noiseNode as unknown as { value: DataTexture }).value = own(fixedNoise())
        // Frame.ao = false multiplies by one rather than rebuilding.
        const on = uniform(1)
        aoOn = on
        picture = vec4(beauty.rgb.mul(mix(float(1), vec4Of(clean).r, on)), beauty.a)
        // The aerial perspective after the AO (design「合成顺序」), before the blur; off it is the picture as it was.
        picture = vec4Of(aerialBehind(picture, depth, camera))
        // Then the volumes, the air before and behind them apart (Epic revision v9); none drawn, the picture as it was.
        const volumes = own(new VolumeNode(depth, camera, [beauty], this.redraw))
        picture = vec4Of(applyVolumes(picture, depth, camera, volumes))
        // AO comes before the blur, so contact shadows out of focus soften with everything else.
        if (blur) {
          dof = depthOfField(picture, depth, 128, look.transparent)
          disposables.push(dof)
          picture = dof.output
        }
        // The soft shadows' turning kernels averaged, frame one on (scene-light-radius design「workbench 的出图累积」).
        if (look.accumulate) {
          accumulateNode = own(new AccumulateNode(picture, 0))
          picture = accumulateNode as unknown as Node<'vec4'>
        }
      }
    }
    // The night look before the tone mapping (Epic revision v5): at 0 the picture is as it was. Wireframe's lines keep their colours.
    const nightLook = uniform(0)
    if (!wireframe) picture = nightLookNode(picture, nightLook)
    // AgX (W1 scene-display-look): bright saturated colours go towards white
    // without turning into another hue. Wireframe keeps ACES Filmic, so its
    // lines and colours stay exactly what they were.
    let output = vec4Of(renderOutput(picture, wireframe ? ACESFilmicToneMapping : AgXToneMapping, SRGBColorSpace))
    if (wireframe) output = vec4(output.rgb.add(vec4Of(renderOutput(vec4(background, 1), NoToneMapping, SRGBColorSpace)).rgb.mul(output.a.oneMinus())), 1)
    // Premultiplied-safe, div-by-zero-safe gentle RCAS on real-time GI after AgX and before OVERLAY_LAYER Gizmo
    // (Q1 design「关键机制 4」). Explicitly owns both its input RTT and node for clean disposal.
    const sharpenStops = look.gi ? (this.viewport ? DEFAULT_SHARPNESS : look.exportSharpen) : null
    if (sharpenStops !== null) {
      const sharpenInput = own(textureOf(output))
      output = vec4Of(own(safeSharpen(sharpenInput, sharpenStops, true, look.transparent)))
    }
    // The real-time GI is antialiased by its SharpTRAA (viewport) or SSAA accumulation (export).
    if (msaa === 0 && !gi) {
      const aa = own(smaa(output))
      if (look.transparent) installTransparentSMAA(aa as unknown as SmaaInternals)
      output = vec4Of(aa)
    }
    const pipeline = new RenderPipeline(gpu.renderer)
    pipeline.outputColorTransform = false
    pipeline.outputNode = look.transparent ? output : vec4(output.rgb, 1)
    let overlayPass: PassNode | null = null
    if (this.viewport) {
      const overlay = own(new BackgroundlessPass(PassNode.COLOR, scene, camera, { samples: msaa }))
      overlayPass = overlay
      overlay.setLayers(layers(OVERLAY_LAYER))
      // Premultiplied sRGB over the finished picture.
      const top = vec4Of(renderOutput(overlay, NoToneMapping, SRGBColorSpace))
      pipeline.outputNode = vec4(output.rgb.mul(top.a.oneMinus()).add(top.rgb), look.transparent ? mix(output.a, float(1), top.a) : float(1))
    }
    const scenePasses = [...passes.map((p) => p.node), ...(overlayPass ? [overlayPass] : [])]
    for (const node of scenePasses) trackDepth(gpu.renderer, node)
    return {
      key: keyOf(look),
      look,
      scenePasses,
      dof,
      pipeline,
      passes,
      ao: aoNode,
      aoOn,
      nightLook,
      background,
      gi,
      accumulate: accumulateNode,
      channels,
      settleWarmup,
      dispose() {
        pipeline.dispose()
        for (const d of disposables) d.dispose()
      },
    }
  }

  /** The probes as the last render() left them, and whether it drew with them (e2e, gpu.ts probeStats); null without. */
  get probeStats(): (ProbeVolume['stats'] & { drawn: boolean }) | null {
    return this.probes && { ...this.probes.stats, drawn: this.viewing === this.probes && this.built?.key.includes('+probes') === true }
  }

  /**
   * The frames the viewport draws on its own once still (S2 design「收敛与重绘」): the probes drawn, their slowest
   * level's catching up and settling; else the engine's own convergeFrames.
   */
  settleFrames(engine: Engine): number {
    const drawn = this.probeStats?.drawn ? this.probes : null
    return viewportSettleFrames(engine, drawn !== null, drawn?.levels ?? 0, drawn?.periods ?? [])
  }

  /** The probes this renderer holds, drawn or not (e2e: a picture's after its warm-up, host/render.ts). */
  get heldProbes(): ProbeVolume | null {
    return this.probes
  }

  /** The probes and the layer the last render() drew with (e2e, checks.ts probeCheck); null without the probes. */
  get world(): { volume: ProbeVolume; handle: TraceHandle } | null {
    const handle = this.trace().handle()
    return this.probes && handle && this.probeStats?.drawn ? { volume: this.probes, handle } : null
  }

  /** What the last render() drew (e2e performance checks, P2's statistics overlay). */
  get lastFrame(): FrameStats {
    return this.stats
  }

  /** Valid frames drawn by the current export GI accumulation pipeline (resets to 0 on pipeline fallback rebuild). */
  get drawnExportCount(): number {
    return this.drawnExportFrames
  }

  /** Monotonic generation of the active export pipeline (increments on every `built` rebuild). */
  get exportGeneration(): number {
    return this._exportGeneration
  }

  get canOverlapSamples(): boolean {
    return !!this.built?.look.finalGather && !this.viewport
  }

  private sharedTraceFailed = false

  get fallbackDomains(): number {
    return (this.shadowFallbackActive ? 1 : 0) | (this.finalGatherFallbackActive ? 2 : 0) | (this.sharedTraceFailed ? 4 : 0)
  }

  get finalGatherFallbackActive(): boolean {
    return finalGatherDisabled.has(this.gpu)
  }

  /** Whether this device has latched J6 single-pass fallback off traced shadows (while keeping TraceBase alive). */
  get shadowFallbackActive(): boolean {
    return tracedShadowsDisabled.has(this.gpu)
  }

  /**
   * Checks watched pipelines and device error latches for J6 single-pass shadow failure
   * (disables traced shadows on this device WITHOUT calling `trace().fail(true)`) as well
   * as shared reflection/probe failures (which fail TraceBase as before).
   * Returns true whenever the currently active `built` pipeline is invalidated by a tripped
   * fallback (whether tripped synchronously during render or asynchronously during validation),
   * staying true until `built` has rebuilt without the failed feature.
   */
  checkFallback(): boolean {
    let invalid = false
    const gather = this.built?.gi?.tracedFinalGather
    const filter = this.built?.gi?.tracedFinalGatherFilter
    if ((gather && this.gpu.pipelineFailed(gather)) || (filter && this.gpu.pipelineFailed(filter)) || this.gpu.finalGatherFailed()) {
      finalGatherDisabled.add(this.gpu)
    }
    if (this.built?.look.finalGather && this.finalGatherFallbackActive) invalid = true
    const shadowMat = this.built?.gi?.tracedShadow
    if ((shadowMat && this.gpu.pipelineFailed(shadowMat)) || this.gpu.shadowMaskFailed()) {
      tracedShadowsDisabled.add(this.gpu)
    }
    if (this.built && this.built.look.tracedShadows > 0 && tracedShadowsDisabled.has(this.gpu)) {
      invalid = true
    }
    if (this.built?.look.trace) {
      if (this.built.gi?.traced && this.gpu.pipelineFailed(this.built.gi.traced)) {
        this.trace().fail(true)
      }
      if (this.probes && this.gpu.computeFailed()) {
        this.trace().fail(true)
      }
      if (this.trace().state.state === 'failed') {
        this.sharedTraceFailed = true
        invalid = true
      }
    }
    return invalid
  }

  /**
   * The real-time GI's motion vector at (u, v) of its prepass, in its pixels a frame, as the last frame drew it
   * (e2e only: a still view moves nowhere, gi-jitter diagnosis 2026-11-09). None without the GI.
   */
  async velocityAt(u: number, v: number): Promise<[number, number] | null> {
    const prepass = this.built?.gi?.prepass
    if (!prepass) return null
    const target = prepass.renderTarget
    const index = target.textures.indexOf(prepass.getTexture('velocity'))
    const x = Math.floor(u * target.width)
    const y = Math.floor(v * target.height)
    const half = (await this.gpu.renderer.readRenderTargetPixelsAsync(target, x, y, 1, 1, index)) as Uint16Array
    return [(DataUtils.fromHalfFloat(half[0]) * target.width) / 2, (DataUtils.fromHalfFloat(half[1]) * target.height) / 2]
  }

  /**
   * The device's world-space layer (render/trace/base.ts): the viewport's
   * commits builds as they come and asks for frames while it does; an
   * export's packs once, in order.
   */
  trace(): TraceBase {
    const base = this.tracing ??= traceBase(this.gpu, this.scene, { incremental: this.viewport })
    base.redraw = this.redraw
    return base
  }

  /**
   * The probes for the layer the base serves: these, or new ones for another
   * layer (a cold start). Grown past their levels (the scene, or the camera
   * pulled back from it), the viewport's warm ones keep drawing while ones
   * with more levels warm in the background, and give way once those are warm.
   */
  private probesFor(handle: TraceHandle, camera: Camera): ProbeVolume {
    const p = this.probes
    if (!p || !!p.nodes.guardPhysicalSky !== this.guardPhysicalSky() || p.layer !== handle.probes || (p.outgrown && !(this.viewport && p.warm))) {
      this.dropProbes()
      return (this.probes = this.newProbes(handle, camera))
    }
    if (!p.outgrown) return p
    if (this.growing?.outgrown) this.dropGrowing()
    this.growing ??= this.newProbes(handle, camera)
    if (!this.growing.warm) return p
    p.dispose()
    this.probes = this.growing
    this.growing = null
    return this.probes
  }

  private guardPhysicalSky() {
    // Keep one estimator and history throughout movement and settling.
    // Local-light scenes retain their colour bleed. Only offscreen tests can select the old estimator.
    return !!this.scene.userData.physical && (this.viewport || gpuTestHooks.probeLeakGuard)
  }

  private newProbes(handle: TraceHandle, camera: Camera): ProbeVolume {
    const gpu = this.gpu
    const volume = new ProbeVolume(gpu.renderer, handle, this.scene, this.trace(), camera, this.viewport ? 'viewport' : 'picture', (a) => gpu.release(a))
    volume.nodes.guardPhysicalSky = this.guardPhysicalSky()
    return volume
  }

  private dropGrowing() {
    this.growing?.dispose()
    this.growing = null
  }

  private dropProbes(): null {
    this.dropGrowing()
    this.probes?.dispose()
    this.probes = null
    this.warmedVolume = null
    return null
  }

  /**
   * A picture's warm-up (S2 design「导出预热与时限」): its probes from a cold
   * start, n frames before the first is drawn, each after the frame's own
   * steps (the frame advanced, the exposure, the base in step), no raster.
   * Nothing without the layer. The kernels built first, in the background;
   * the frames dispatched WARM_CHUNK at a time, the page let go between
   * (scene-gi-stalls): the GPU takes them in the same order.
   */
  async warm(camera: Camera, frame: Frame, n: number, onProgress?: (done: number) => void, signal?: AbortSignal) {
    const perspective = (camera as PerspectiveCamera).isPerspectiveCamera === true
    if (frame.engine !== 'realtime_gi' || frame.wireframe === true || !perspective) return
    const handle = this.trace().handle()
    if (!handle) return
    const probes = this.probesFor(handle, camera)
    this.warmedVolume = null
    await probes.compiled()
    for (let i = 0; i < n; ) {
      if (signal?.aborted) return
      if (i > 0) await yieldToPage()
      if (this.disposed || signal?.aborted) return
      // Written and dispatched in one synchronous run, as a frame's (world/exposure.ts preExposure).
      applyExposure(this.scene, frame.preExposure ?? 1)
      try {
        if (this.scene.matrixWorldAutoUpdate) this.scene.updateMatrixWorld()
        for (const end = Math.min(n, i + WARM_CHUNK); i < end; i++) {
          this.gpu.advanceFrame()
          this.trace().sync()
          probes.step(this.frames++, camera)
        }
      } finally {
        preExposure.value = 1
      }
      onProgress?.(i)
    }
    if (probes.warm && n > 0) this.warmedVolume = { volume: probes, preExposure: frame.preExposure ?? 1 }
  }

  /** Draws a frame into the renderer's canvas. */

  /** How frame is drawn from camera, and the probes it draws with (render). */
  private lookOf(camera: Camera, frame: Frame) {
    const wireframe = frame.wireframe === true
    const perspective = (camera as PerspectiveCamera).isPerspectiveCamera === true
    const dof = !wireframe && perspective ? frame.dof : null
    const gi = frame.engine === 'realtime_gi' && !wireframe && perspective
    const quality = frame.quality ?? 'interactive'
    const accumulate = !wireframe && frame.accumulate === true
    const exportReflectMode =
      !this.viewport && gi && quality === 'final' && accumulate
        ? (gpuTestHooks.exportReflectMode ?? DEFAULT_EXPORT_REFLECT_MODE)
        : DEFAULT_EXPORT_REFLECT_MODE
    const exportSharpen = !this.viewport && gi ? gpuTestHooks.exportSharpen : null
    const trace = gi ? this.trace().handle() : null
    const transparent = !wireframe && frame.transparent === true
    const wantsTracedShadows =
      gi && quality === 'final' && accumulate && trace !== null && !tracedShadowsDisabled.has(this.gpu) && !gpuTestHooks.tracedShadowsOff
    const tracedShadows: 0 | 1 | 2 = wantsTracedShadows
      ? maskCountForCasters(collectShadowCasters(this.scene, transparent ? layers(0) : layers(0, SKY_LAYER)).length)
      : 0
    const look: Look = {
      wireframe,
      blur: dof !== null,
      transparent,
      gi,
      quality,
      // The real-time GI's frames, or the workbench's soft shadows' (host/render.ts).
      accumulate,
      exportReflectMode,
      exportSharpen,
      // As last frame's sync left it: becoming ready asks for the frame that draws with it (base.ts).
      trace,
      world: null,
      finalGather: false,
      tracedShadows,
    }
    // The probes once warm: the viewport warms them in the background first, drawing as before (S2 design「就绪的那一刻」).
    // Another display mode or an orthographic view keeps them, unstepped: only another layer, or none, lets them go.
    const probes = look.trace ? this.probesFor(look.trace, camera) : gi ? this.dropProbes() : null
    if (probes?.warm && !gpuTestHooks.probesOff) {
      if (!this.view || !!this.view.guardPhysicalSky !== !!probes.nodes.guardPhysicalSky) this.view = new ProbeView(probes.nodes)
      look.world = this.view
    }
    look.finalGather = !this.viewport && gi && quality === 'final' && accumulate && !!trace && !!look.world &&
      !finalGatherDisabled.has(this.gpu) && !gpuTestHooks.finalGatherOff && gpuTestHooks.probeAO === null
    return { look, probes, dof }
  }

  /**
   * A picture's scene materials built in the background before its first frame (scene-gi-stalls): its scene passes
   * gone through alone, drawing nothing (buildPasses), at the depths an earlier picture of the same kind drew them at
   * (pictureDepths); three built them all in its first frame, some 0.5 s for a scene of models. The first picture
   * of a kind draws as before.
   */
  async prepare(camera: Camera, frame: Frame) {
    if (this.viewport || !pageYields) return
    const { look } = this.lookOf(camera, frame)
    if (this.built?.key === keyOf(look)) return
    const depths = pictureDepths.get(shapeOf(look))
    if (!depths) return
    const key = keyOf(look)
    if (this.built?.key !== key) {
      this.built?.dispose()
      this.built = this.build(look)
      this._exportGeneration++
      this.drawnExportFrames = 0
      this.width = -1
    }
    const built = this.built
    if (built.scenePasses.length !== depths.length) return
    built.scenePasses.forEach((n, i) => passDepths.set(n, new Set(depths[i])))
    while (!this.disposed && !this.gpu.isLost() && !buildPasses(this.gpu.renderer, built)) await builds(this.gpu.renderer)
  }

  /** True only when this call drew the canvas; captures must skip shader warm-up frames. */
  render(camera: Camera, frame: Frame): boolean {
    const started = performance.now()
    if (camera !== this.camera) throw new Error('SceneRenderer 只画构造时的摄像机')
    // Keep camera.matrixWorld / matrixWorldInverse current before prepareAerial,
    // prepareVolumes, TRAANode.updateBefore and TemporalReprojectNode.updateBefore
    // snapshot them ahead of prepass's own _updateCamera().
    camera.updateMatrixWorld()
    // Check single-pass shadow failure BEFORE selecting/building the pipeline for this draw (Q4 design §5.2).
    this.checkFallback()
    const renderer = this.gpu.renderer
    const { look, probes, dof } = this.lookOf(camera, frame)
    this.tracing?.setPaused(Boolean(frame.playing))
    const { wireframe, gi } = look
    const ratio = frame.pixelRatio ?? 1
    const aoRatio = Math.min(frame.aoPixelRatio ?? ratio, ratio)
    const effectRatio = Math.min(frame.effectPixelRatio ?? ratio, ratio)
    const effectScale = effectRatio / ratio
    const key = keyOf(look)
    if (this.built?.key === key) {
      this.dropNext()
    } else if (this.viewport && pageYields && (!this.built || keeps(this.built.look, look))) {
      // The pipeline shown so far keeps drawing, or none is yet, while the next one's shaders build in the
      // background (scene-gi-stalls): the reflections' alone held the page 0.3 s as the layer or the probes came on,
      // the scene's lit materials and the GI's nodes some 0.2 s twice as the rendered view opened.
      if (this.next?.key !== key && !shouldKeepFirstNext(this.built?.look ?? null, this.next?.look ?? null, look)) {
        this.dropNext()
        this.next = this.build(look, effectScale)
      }
    } else {
      this.dropNext()
      this.built?.dispose()
      this.built = this.build(look, effectScale)
      this._exportGeneration++
      this.drawnExportFrames = 0
      this.width = -1
    }
    const built = this.built
    const next = this.next
    const prevPhysW = Math.round(this.width * this.pixelRatio)
    const prevPhysH = Math.round(this.height * this.pixelRatio)
    const physW = Math.max(1, Math.round(frame.width * ratio))
    const physH = Math.max(1, Math.round(frame.height * ratio))
    const resized =
      this.width > 0 &&
      (physW !== prevPhysW || physH !== prevPhysH || effectRatio !== this.effectPixelRatio)
    // R3F sets the renderer's pixel ratio on resizes of its own: it is checked as well as remembered.
    if (
      ratio !== this.pixelRatio ||
      renderer.getPixelRatio() !== ratio ||
      aoRatio !== this.aoPixelRatio ||
      effectRatio !== this.effectPixelRatio ||
      frame.width !== this.width ||
      frame.height !== this.height
    ) {
      this.pixelRatio = ratio
      this.aoPixelRatio = aoRatio
      this.effectPixelRatio = effectRatio
      this.width = frame.width
      this.height = frame.height
      // The canvas's size only when it changes: set at all, even to the same, it is blank till drawn again (WebGPU),
      // and a new pipeline's or a new renderer's first frames may leave it as it is (holdCanvas below).
      const size = renderer.getSize(canvasSize)
      if (renderer.getPixelRatio() !== ratio || size.width !== frame.width || size.height !== frame.height) {
        renderer.setPixelRatio(ratio)
        renderer.setSize(frame.width, frame.height, false)
      }
      if (built?.ao) built.ao.resolutionScale = aoRatio / ratio
      built?.gi?.setEffectScale(effectScale)
      built?.dof?.setSize(physW, physH)
    }
    if (next) {
      // Synchronize the live next pipeline alongside built on every tick/resize.
      if (next.ao) next.ao.resolutionScale = aoRatio / ratio
      next.gi?.setEffectScale(effectScale)
      next.dof?.setSize(physW, physH)
    }
    if (resized || frame.invalidateHistory === true) {
      // Discrete history invalidation & resize synchronize across BOTH live built and next pipelines.
      built?.gi?.resetHistory()
      next?.gi?.resetHistory()
    }
    const bg = this.scene.background
    for (const b of [built, next]) {
      if (!b) continue
      if (dof && b.dof) {
        const persp = camera as PerspectiveCamera
        b.dof.setLens(dof, persp.near, persp.far, frame.pictureLongSide ?? Math.max(frame.width, frame.height) * ratio)
      }
      if (b.aoOn) b.aoOn.value = frame.ao === false ? 0 : 1
      if (b.gi?.retraceMax) b.gi.retraceMax.value = frame.playing ? 0 : b.gi.retraceMaxDefault
      b.nightLook.value = frame.nightLook ?? 0
      b.background.value.copy(bg instanceof Color ? bg : renderer.getClearColor(new Color()))
    }
    // Clay's studio light comes from the view's upper left (render/studio.ts).
    aimStudio(this.scene, camera)
    for (const o of this.overlays.aside()) o?.traverse((c) => c.layers.set(ASIDE_LAYER))
    for (const o of this.overlays.top()) o?.traverse((c) => c.layers.set(OVERLAY_LAYER))
    // The output node reads the exposure from the renderer as it draws.
    const exposure = renderer.toneMappingExposure
    renderer.toneMappingExposure = frame.exposure ?? 1
    // Written and drawn in one synchronous call: no await between (world/exposure.ts preExposure).
    applyExposure(this.scene, frame.preExposure ?? 1)
    // The layer in step with the scene, its light rows as exposed for this frame (S1 design「主流程」), its meshes
    // where this frame draws them: three brings matrixWorld up to date only as it renders.
    if (gi && !frame.playing) {
      if (this.scene.matrixWorldAutoUpdate) this.scene.updateMatrixWorld()
      this.trace().sync()
      const frozen = probes && this.warmedVolume?.volume === probes && probes.warm &&
        this.warmedVolume.preExposure === (frame.preExposure ?? 1) && (gpuTestHooks.probeAfterWarm ?? PICTURE_AFTER_WARMUP) === 'freeze'
      if (probes && !frozen) {
        this.warmedVolume = null
        // A cold start's levels every frame till they are warm, the viewport asking for frames meanwhile.
        const warming = !probes.warm
        const frame = this.frames++
        probes.step(frame, camera, warming)
        this.growing?.step(frame, camera, true)
        if (warming || this.growing) this.redraw?.()
      }
    }
    // The volume drawn, as this frame's step left it (a frozen picture's as its warm-up did).
    this.viewing = look.world && probes
    if (look.world && probes) look.world.bind(probes.nodes)
    prepareAerial(this.scene, renderer, camera, !wireframe)
    prepareVolumes(this.scene, camera, !wireframe)
    // Soft shadows' kernels turn frame by frame only where frames are averaged: each pipeline's own.
    const turning = (b: Built) => (shadowTurning.value = b.look.gi || b.look.accumulate ? 1 : 0)
    try {
      // Other lights or materials than the last frame drawn (a new light, the lights shown once compiled, a model
      // loaded): their shaders build. The viewport keeps its last picture while they build in the background, the
      // scene's passes gone through alone (buildPasses; scene-gi-stalls: 0.15–0.6 s at once on a frame); the
      // pipelines' nodes keep their history. Keep the last picture until ready: a time limit must not turn an
      // asynchronous build into a multi-second synchronous build on slower devices or complex scenes.
      const shading = this.viewport && pageYields && built ? shadingOf(this.scene) : null
      if (shading !== null && this.shading !== null && shading !== this.shading) {
        const ready = buildPasses(renderer, built!) && (!next || buildPasses(renderer, next))
        if (!ready) {
          this.stats = { draws: 0, triangles: 0, cpuMs: performance.now() - started }
          this.gpu.holdCanvas()
          this.redraw?.()
          return false
        }
      }
      if (shading !== null) this.shading = shading
      // The next pipeline first, with what of it is built: the one shown draws over it. Once it draws whole, it is
      // the one shown from now on. With none shown yet it draws aside, the canvas left as it was meanwhile.
      let whole = false
      this.stats = measure(
        renderer.info.render,
        () => {
          if (next) {
            turning(next)
            if (built) whole = drawBuilt(renderer, () => next.pipeline.render())
            else {
              whole = drawBuilt(renderer, () => this.aside(() => next.pipeline.render()))
              this.gpu.holdCanvas()
            }
          }
          if (!whole && built) {
            turning(built)
            const exportGI = !this.viewport && built.look.gi && built.look.quality === 'final' && built.look.accumulate
            if (exportGI) {
              // Latch zero-based sample index k ONCE synchronously so Halton64 jitter,
              // ShadowMaskNode R2 sampling, and AccumulateNode equal weights 1/(k+1) stay locked.
              const k = this.drawnExportFrames - built.settleWarmup
              built.accumulate?.setSampleIndex(k)
              built.gi?.setShadowSampleIndex?.(k)
              built.gi?.setFinalGatherSampleIndex?.(k)
              const drawingSize = renderer.getDrawingBufferSize(canvasSize)
              const jitterW = drawingSize.width > 0 ? drawingSize.width : physW
              const jitterH = drawingSize.height > 0 ? drawingSize.height : physH
              withExportJitter(camera as PerspectiveCamera, jitterW, jitterH, k, () => {
                built.pipeline.render()
                // Diagnostic replays must use exactly the same projection as the source ray.
                if (k >= 0 && built.gi?.gatherFilter) gpuTestHooks.finalGatherCapture?.(renderer, built.gi, k)
              })
              gpuTestHooks.fgPassOrderLog?.push({ label: 'composite', frameId: renderer.info.frame, triangles: renderer.info.render.triangles, draws: renderer.info.render.drawCalls })
              this.drawnExportFrames++
            } else {
              built.pipeline.render()
            }
          }
        },
        started,
      )
      // The depths a picture's scene passes drew at, for the next picture of its kind (prepare).
      const shown = this.built
      if (!this.viewport && shown) pictureDepths.set(shapeOf(shown.look), shown.scenePasses.map((n) => new Set(passDepths.get(n))))
      if (next) {
        if (whole) {
          this.built = next
          this.next = null
          built?.dispose()
          this.width = -1
        }
        // Drawn aside, whole: the canvas gets it on the next frame.
        this.redraw?.()
      }
      if (look.trace) {
        // Drawn: the layer's buffers are on the GPU whole.
        this.trace().drawn()
      }
      // Check both single-pass shadow mask isolation (does not fail TraceBase) and shared reflection/probe failures.
      this.checkFallback()
      return !!built
    } finally {
      renderer.toneMappingExposure = exposure
      preExposure.value = 1
      finishAerial()
      finishVolumes()
    }
  }

  /** Draws into a target of its own, not the canvas: a first pipeline's frames while its shaders build (its output quad builds for the canvas after). */
  private aside(draw: () => void) {
    const renderer = this.gpu.renderer
    const was = renderer.getRenderTarget()
    this.scratch ??= new RenderTarget(1, 1)
    renderer.setRenderTarget(this.scratch)
    try {
      draw()
    } finally {
      renderer.setRenderTarget(was)
    }
  }

  /**
   * Retain only the compiled, static final graph between shots of an unchanged scene.
   * A fresh ProbeVolume is rebound through ProbeView on the next shot. SSAA starts with
   * unit weight and the reflection history clears before the first new ray is traced.
   */
  resetPicture(): boolean {
    const built = this.built
    if (this.viewport || !built?.look.finalGather || !built.gi || !built.accumulate || this.checkFallback()) return false
    this.dropProbes()
    this.viewing = null
    this.frames = 0
    this.drawnExportFrames = 0
    built.accumulate.reset()
    built.channels?.diffuse.reset()
    built.channels?.specular.reset()
    built.gi.resetHistory()
    return true
  }

  // Resolve two cumulative plates from the finished HDR buffers. Never
  // advance the scene, redraw rays, or sample a discarded fallback frame.
  async lightPlates(frame: Frame, signal?: AbortSignal) {
    const built = this.built
    if (!built?.accumulate || !built.channels) throw new Error('实时 GI 光照通道未就绪')
    const renderer = this.gpu.renderer
    const full = texture(built.accumulate.resolvedTexture)
    const specular = texture(built.channels.specular.resolvedTexture)
    const night = uniform(frame.nightLook ?? 0)
    const capture = async (node: Node<'vec4'>) => {
      signal?.throwIfAborted()
      const pipeline = new RenderPipeline(renderer)
      pipeline.outputColorTransform = false
      pipeline.outputNode = vec4Of(renderOutput(nightLookNode(node, night), AgXToneMapping, SRGBColorSpace))
      try {
        const blob = await this.gpu.capture(() => {
          const saved = renderer.toneMappingExposure
          renderer.toneMappingExposure = frame.exposure ?? 1
          try {
            pipeline.render()
          } finally {
            renderer.toneMappingExposure = saved
          }
        }, 'image/png')
        await this.gpu.settle()
        signal?.throwIfAborted()
        return blob
      } finally {
        pipeline.dispose()
      }
    }
    const indirect = texture(built.channels.diffuse.resolvedTexture)
    const diffuse = await capture(vec4(full.rgb.sub(specular.rgb).max(0), full.a))
    const direct = await capture(vec4(full.rgb.sub(specular.rgb).sub(indirect.rgb).max(0), full.a))
    return { diffuse, direct }
  }

  private dropNext() {
    this.next?.dispose()
    this.next = null
  }

  dispose() {
    this.disposed = true
    this.dropNext()
    this.scratch?.dispose()
    this.dropProbes()
    if (this.kept) disposeStandIn(this.kept.standIn)
    this.kept = null
    this.built?.dispose()
    this.built = null
    if (this.viewport) this.gpu.compiler = null
  }
}
