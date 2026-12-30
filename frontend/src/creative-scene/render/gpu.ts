import { LinearSRGBColorSpace, NoToneMapping, Source, type Camera, type Object3D, type Texture } from 'three'
import * as tsl from 'three/tsl'
import { NodeMaterial, ViewportTextureNode, WebGPURenderer, type Node, type NodeBuilder } from 'three/webgpu'
import type { TSLNode } from '../materials/patterns.ts'
import { backgroundTicker } from '../host/ticker.ts'
import { adapter } from './probe.ts'
import type { ExportReflectMode } from './engines.ts'
import type { FrameStats } from './sceneRenderer.ts'
import { capabilityOf, type Capability, type StorageLimits } from './trace/capacity.ts'
import type { DepthCheck, HitReport } from './trace/checks.ts'
import type { ShadeMode } from './trace/hit.ts'
import { installLightModel } from './lightModel/nodes.ts'
import { transparentMark } from './passContext.ts'
import { buildLifetime, type BuildLifetime } from './buildLifetime.ts'

// The one place a renderer is made (design「渲染器创建入口」): the viewport,
// the asset preview, the offscreen shooter and the thumbnails all get theirs
// here. It picks the backend (WebGPU, or the same renderer's WebGL2 backend
// when there is no adapter), asks the device for the adapter's texture and
// buffer limits instead of WebGPU's defaults (8192, 256 MiB), owns the frame
// counter, and turns a lost device into one error the callers know.
//
// Frames: three advances nodeFrame from its own rAF loop, and nodes that
// update once per frame (passes, denoise, lights) run once per frameId.
// A run of synchronous shots would be one frame, and a hidden tab has no
// loop at all; so the loop is stopped and whoever draws steps the frame
// (Epic design「帧推进与确定性」). three has no public way to do this: the
// private fields are touched here only, and a unit test keeps them in sight.

/**
 * Gives every viewport texture its own size, and lets it go with its render
 * target. Glass samples what is behind it through module-wide
 * ViewportTextureNodes, which keep a texture per render target, cloned from
 * one (three r186):
 *  - a clone shares its source, so the viewport's and an export's sizes
 *    overwrite each other, and each renderer then remakes the texture in the
 *    middle of a pass while its bindings still name the old one ("Destroyed
 *    texture used in a submit");
 *  - nothing frees a clone, so a pipeline built per picture leaves one behind
 *    for every picture with glass. Nor can one be freed with its target: the
 *    node (and every copy a material took, which reads the node's value)
 *    keeps the texture it was last given until its own pass runs, and is
 *    bound before that. A target's texture goes back to the node instead,
 *    for the next target to take: the count stays flat, and what a node
 *    still holds is never a destroyed texture.
 */
export function ownViewportTextures(node: typeof ViewportTextureNode.prototype) {
  const get = node.getTextureForReference
  type Reference = NonNullable<Parameters<typeof get>[0]>
  type Cached = { _cacheTextures: WeakMap<Reference, Texture>; referenceNode?: Cached }
  const spares = new WeakMap<Cached, Texture[]>()
  node.getTextureForReference = function (this: Cached, reference: Reference | null = null) {
    const base = this.referenceNode ?? this
    const cache = base._cacheTextures
    if (reference === null || cache.has(reference)) return get.call(this, reference)
    let spare = spares.get(base)
    if (!spare) spares.set(base, (spare = []))
    let texture = spare.pop()
    if (texture) {
      cache.set(reference, texture)
    } else {
      texture = get.call(this, reference) as Texture
      const { width, height } = texture.image as { width: number; height: number }
      texture.source = new Source({ width, height })
    }
    const own = texture
    const back = spare
    ;(reference as { addEventListener(type: 'dispose', listener: () => void): void }).addEventListener('dispose', () => {
      cache.delete(reference)
      back.push(own)
    })
    return texture
  }
}
ownViewportTextures(ViewportTextureNode.prototype)

/** The most a material may write: under RGBA16F's 65 504, with room for blending. */
export const MAX_OUTPUT = 60000

/** A failed shared resource may name its consumer in the validation stack.
 * A shader binding mismatch alone still belongs to the individual pass. */
function sharedTraceResourceError(message: string): boolean {
  if (!/\btrace_/i.test(message)) return false
  return /\b(?:destroyed|invalid)\s+\[?(?:buffer|texture(?:view)?)\b/i.test(message) ||
    /\b(?:buffer|texture(?:view)?)\b[^\n]{0,160}\s+(?:destroyed|(?:is|was)\s+invalid)\b/i.test(message) ||
    /(?:write|copy)(?:buffer|texture)|out of (?:bounds|memory)|\boom\b/i.test(message)
}

// Shader modules use the pass label. Render pipelines also append their numeric id.
// Both the device latches and TraceBase must agree on which failure owns the error.
export function isolatedTracePassErrors(message: string) {
  const shared = sharedTraceResourceError(message)
  return {
    shadow: !shared && /traced_shadow_mask(?:_\d+)?\b/.test(message),
    gather: !shared && /traced_final_gather(?:_filter)?(?:_\d+)?\b/.test(message),
  }
}

/**
 * Clamps every node material's colour to MAX_OUTPUT before it reaches a
 * buffer (W2, Epic design「曝光的确定」), the materials three maps from the
 * classic ones included. Under a physical sky a camera may overexpose by
 * many stops, and past half float's top SwiftShader writes Inf, which AgX
 * turns into NaN (74 % of a frame black, exposure.md section 2); what is
 * clamped was far overexposed anyway. Full-screen passes (the sky's LUTs,
 * post-processing) go through here too, far below the bound.
 * three 0.186.1 NodeMaterial.setupOutput (fog, premultiplied alpha):
 * compare on every upgrade (patterns「场景着色写法」).
 */
export function clampMaterialOutput(proto: { setupOutput(builder: NodeBuilder, output: Node): Node; outputClamped?: true }) {
  if (proto.outputClamped) return
  const setup = proto.setupOutput
  const { min, vec3, vec4 } = tsl as unknown as Record<string, (...args: TSLNode[]) => TSLNode>
  proto.setupOutput = function (this: unknown, builder: NodeBuilder, output: Node) {
    const o = output as TSLNode
    // A material writing several targets at once (MRT) is left as it is.
    return setup.call(this, builder, o.isOutputStructNode === true ? o : vec4(min(o.rgb, vec3(MAX_OUTPUT)), o.a))
  }
  proto.outputClamped = true
}
clampMaterialOutput(NodeMaterial.prototype as unknown as Parameters<typeof clampMaterialOutput>[0])

/**
 * Unpremultiplies transmissive non-transparent fragment colour before Three's fog
 * mixes toward scene.fog.color and premultiplies back by alpha, avoiding ~25x
 * fog over-brightening when RenderOutputNode unpremultiplies clear glass over
 * empty sky (a ~= 0.04). Gated strictly on builder.context.transparentBackground.
 *
 * Checked against three 0.186.1:
 *   - src/materials/nodes/NodeMaterial.js:1134-1148 (setupFog)
 *   - src/materials/nodes/NodeMaterial.js:1190-1208 (setupOutput)
 */
export function installTransparentFog(
  proto: { setupFog(builder: NodeBuilder, outputNode: Node): Node; transparentFogInstalled?: true } = NodeMaterial.prototype as unknown as {
    setupFog(builder: NodeBuilder, outputNode: Node): Node
    transparentFogInstalled?: true
  },
) {
  if (proto.transparentFogInstalled) return
  const setupFog = proto.setupFog
  const { select, vec3, vec4 } = tsl as unknown as Record<string, (...args: TSLNode[]) => TSLNode>
  proto.setupFog = function (this: { transparent?: boolean; transmission?: number }, builder: NodeBuilder, outputNode: Node) {
    const b = builder as unknown as { fogNode?: unknown; context?: Record<string, unknown> }
    if (!b.fogNode || b.context?.[transparentMark] !== true || this.transparent || !((this.transmission ?? 0) > 0)) {
      return setupFog.call(this, builder, outputNode)
    }
    const o = (outputNode as unknown as TSLNode).toVar()
    const a = o.a.toVar()
    const straightRgb = select(a.greaterThan(1e-6), o.rgb.div(a), vec3(0)).toVar()
    const fogged = (setupFog.call(this, builder, vec4(straightRgb, a) as unknown as Node) as unknown as TSLNode).toVar()
    return vec4(fogged.rgb.mul(a), fogged.a) as unknown as Node
  }
  proto.transparentFogInstalled = true
}


export type Output =
  /** Linear canvas, tone mapping and sRGB in the pipeline's output node, so overlays drawn after it do not wipe the picture. */
  | 'pipeline'
  /** Drawn straight to the canvas with the renderer's own tone mapping and sRGB. */
  | 'direct'

/** Who holds the renderer; the test hooks pick one by it. */
export type Role = 'viewport' | 'offscreen' | 'thumbnail' | 'preview'

export type GPUOptions = {
  canvas: HTMLCanvasElement
  alpha?: boolean
  /** Hardware edge antialiasing for a direct-output preview, without a postprocess pass. */
  antialias?: boolean
  output: Output
  role: Role
  /** One editable scene with a live secondary view. */
  sharedViews?: boolean
}

export class DeviceLostError extends Error {
  constructor(message = '渲染设备丢失') {
    super(message)
    this.name = 'DeviceLostError'
  }
}

/** A picture past its deadline, given up between two of its frames (host/render.ts). */
export class ShotTimeout extends Error {
  constructor() {
    super('出图超时')
    this.name = 'ShotTimeout'
  }
}

export type SceneGPU = {
  readonly sharedViews?: boolean
  readonly renderer: WebGPURenderer
  readonly backend: 'webgpu' | 'webgl2'
  /** A WebGPU device without core-features-and-limits: three draws it with no MSAA. */
  readonly compatibility: boolean
  readonly maxTextureSize: number
  /** Whether the world-space layer is built on this device, and how much one of its buffers may hold (render/trace/capacity.ts). */
  readonly trace: Capability
  isLost(): boolean
  /** Settles when the device is lost; never when it is disposed. */
  readonly lost: Promise<DeviceLostError>
  /**
   * Draws and encodes in one go: what draw puts on the canvas, as an image
   * file. Every screenshot, export and thumbnail comes out through here, so
   * nothing can wait between the drawing and the encoding.
   */
  capture(draw: () => void, type: string, quality?: number): Blob | Promise<Blob>
  /**
   * Settles once the GPU has done the work submitted so far: between the
   * frames of a picture, so the page's other work (lease renewals, progress,
   * cancelling) runs and a long picture does not starve it. Timed by the
   * background ticker, not animation frames, which a hidden tab has none of
   * (r186 dropped renderer.waitForGPU()).
   */
  settle(): Promise<void>
  /** The next frame, a fixed step after the last. */
  advanceFrame(): void
  /**
   * The canvas keeps what it shows till the next frame (advanceFrame): draws to it are left out meanwhile. A WebGPU
   * canvas drawn in a frame starts that frame blank, so over a frame the viewport's picture was not drawn in
   * (sceneRenderer.ts, shaders building) the axis widget drawn after it showed alone on black.
   */
  holdCanvas(): void
  /** Back to frame 0, every node due again: the start of a picture. */
  resetFrames(): void
  /**
   * Compiles the scene's materials ahead of the first picture, on the
   * driver's threads where it can. The WebGL2 backend waits for its parallel
   * compile with requestAnimationFrame, which a hidden tab never calls (the
   * assistant's jobs run in one), so in a hidden tab the first picture
   * compiles them.
   */
  compile(scene: Object3D, camera: Camera): Promise<void>
  /** Set by the viewport's SceneRenderer: compile then goes to its passes' targets instead of the canvas's. */
  compiler: (() => Promise<void>) | null
  /** A GPU resource that lives as long as this device. */
  cache<T extends { dispose(): void }>(key: string, create: () => T): T
  /**
   * Lets a storage buffer's GPU copy go now, not when the attribute is
   * collected (three r186's BufferAttribute.dispose() only sends an event,
   * which nothing hears for a storage buffer): for one no frame still to be
   * drawn binds. A frame already submitted keeps it till the GPU is done.
   */
  release(attribute: object): void
  /**
   * Whether the render pipeline last built for a material marked
   * userData.watchPipeline failed: three logs the failure and skips the
   * material's draws, and nothing else is told (the reflections' trace, S1
   * design A13). Known a GPU round trip after the pipeline is built.
   */
  pipelineFailed(material: object): boolean
  /**
   * Whether a compute pipeline of the probes' (a compute node named probe_…,
   * render/probes/kernels.ts) failed, as pipelineFailed tells for a
   * material (S2 design「能力与显存」: the layer then fails for good).
   */
  computeFailed(): boolean
  /**
   * Whether an uncaptured GPU error attributable to `traced_shadow_mask` occurred on this device
   * (Q4 J6 single-pass failure isolation: never trips TraceBase.fail()).
   */
  shadowMaskFailed(): boolean
  finalGatherFailed(): boolean
  /**
   * Waits for all pending validation scopes queued after `watchPipeline === true` pipeline builds
   * so `pipelineFailed()` is deterministic before accepting an export frame (WebGL2 resolves immediately).
   */
  waitWatchedPipelines(): Promise<void>
  /** Called with each uncaptured device error's message; returns the unsubscribe. */
  onError(listener: (message: string) => void): () => void
  dispose(): void
}

const frameStep = 1 / 60
const textureCeiling = 16384

/** nodeFrame's fields this module steps; three keeps them on renderer._nodes. */
export type FrameState = {
  frameId: number
  time: number
  deltaTime: number
  lastTime?: number
  updateMap: WeakMap<object, unknown>
  updateBeforeMap: WeakMap<object, unknown>
  updateAfterMap: WeakMap<object, unknown>
}

type Internals = {
  _animation: { stop(): void } | null
  _nodes: { nodeFrame: FrameState } | null
  info: { frame: number }
  /** Frees an attribute's GPU buffer (backend.destroyAttribute); null once the renderer is disposed. */
  _attributes: { delete(attribute: object): unknown } | null
  onError(info: { message?: string }): void
}

/** The backend's side of a render pipeline (WebGPUPipelineUtils): error is set once the device has refused it. */
type PipelineBackend = {
  createRenderPipeline(renderObject: { material: { userData: Record<string, unknown> }; pipeline: object }, promises: unknown): void
  createComputePipeline(pipeline: { computeProgram: { name?: string } }, bindings: unknown, promises?: unknown): void
  get(object: object): { error?: boolean }
}

export function advance(frame: FrameState): void {
  frame.frameId++
  frame.deltaTime = frameStep
  frame.time += frameStep
}

/**
 * three tells a node it is due when the frameId it last ran in differs from
 * the current one. Counting from 0 again, the second picture's frame 1 would
 * look done to every node kept from the first; the records go with the count.
 */
export function reset(frame: FrameState): void {
  frame.frameId = 0
  frame.time = 0
  frame.deltaTime = 0
  frame.lastTime = undefined
  frame.updateMap = new WeakMap()
  frame.updateBeforeMap = new WeakMap()
  frame.updateAfterMap = new WeakMap()
}

/** Set by the e2e fixture page; nothing in the app touches them. */
/**
 * Whether the page can be let go and taken up again in a hidden tab: scheduler.yield. three's async builds yield
 * with it, else wait for an animation frame, which a hidden tab never gives (an assistant's picture is often drawn
 * in one). Without it, what is built ahead is built where it is first used, as before (scene-gi-stalls).
 */
export const pageYields = typeof (globalThis as { scheduler?: { yield?: unknown } }).scheduler?.yield === 'function'

/** Lets the page run (scheduler.yield); without it, goes on at once. */
export const yieldToPage = (): Promise<void> => (pageYields ? (globalThis as unknown as { scheduler: { yield(): Promise<void> } }).scheduler.yield() : Promise.resolve())

export const gpuTestHooks = {
  /** Draws through the WebGL2 backend even with an adapter (the backend comparison). */
  forceWebGL: false,
  /** Treats the device as compatibility mode: the workbench drops MSAA for SMAA (no such device to test on). */
  forceCompatibility: false,
  /** Caps the texture size the renderers report: a device too small for an output resolution (R2 AC-R2-6). */
  textureLimit: null as number | null,
  /** The live renderers; programs counts the shader programs each has built (a recompile builds new ones). */
  live: new Set<{ role: Role; info: WebGPURenderer['info']; lose(afterCaptures?: number): void; programs: number }>(),
  /** Loses the device of every live renderer in that role, now or after that many more captures. */
  loseDevice(role: Role, afterCaptures = 0): number {
    let n = 0
    for (const g of gpuTestHooks.live) {
      if (g.role !== role) continue
      g.lose(afterCaptures)
      n++
    }
    return n
  },
  armed: new Map<Role, number>(),
  /** Compiles under way (SceneGPU.compile): a new light shows once its compile is done. */
  compiling: 0,
  /** Compiles started (SceneGPU.compile). */
  compiles: 0,
  /** The viewport's frames since the view last changed (Viewport.tsx LookView): where convergence stopped. */
  viewportFrames: 0,
  /** performance.now() when a physical sky's light (its PMREM) was last made (objects/Lighting.tsx PhysicalLighting). */
  skyLightAt: 0,
  /** Volume marches built (render/volumes/march.ts): none while a scene has no volume, one more per change of its lights. */
  marches: 0,
  /** What the viewport's last frame drew (SceneRenderer.lastFrame; Viewport.tsx LookView, e2e only). */
  lastFrame: null as FrameStats | null,
  /** The viewport's probes after its last frame, and whether it drew with them (SceneRenderer.probeStats; e2e only). */
  probeStats: null as unknown,
  /** The viewport's last frame drawn n times and waited for once, its milliseconds (Viewport.tsx LookView; e2e only). */
  redrawViewport: null as ((n: number) => Promise<number>) | null,
  /** The real-time GI's motion vector at (u, v) of the viewport, in pixels a frame (SceneRenderer.velocityAt; e2e only). */
  velocityAt: null as ((u: number, v: number) => Promise<[number, number] | null>) | null,
  /** Loses the device of the next renderer made in that role (an offscreen job's), after that many captures. */
  loseNext(role: Role, afterCaptures = 0): void {
    gpuTestHooks.armed.set(role, afterCaptures)
  },
  /**
   * The world-space layer's budget in bytes in place of 1 GiB, and, set before the layer is made, the most one of its
   * buffers may hold: pressed down, a scene goes to tier 2, then too large (render/trace/capacity.ts).
   */
  traceBudget: null as number | null,
  /** The skies' sun and moon this many degrees across in place of theirs: 0 draws them without size, the comparison for the cascades' soft shadows (scene-light-radius AC-S1-10). */
  skySunDeg: null as number | null,
  /** A size-0 spot or point light lifts its receivers a fixed 0.05 m, not 1.5 texels: the comparison images for the owner (render/volumes/shadow.ts). */
  stripeFixed: false,
  /**
   * Set before the first renderer: every material's output times 1 + salt·2⁻²³ (salt 1…1000, the picture a level
   * off at most), a number new every load, so its shaders compile anew. A fresh browser profile is not cold: the
   * Metal compiler keeps compiled shaders across launches (scene-light-size S0 soft-shadow-candidates.md「冷启动的
   * 量法」). The renderer's own passes stay as cached as they were. scene-light-radius AC-S1-7 measures by it.
   */
  cold: false,
  /** No world-space layer, as the developer switch (localStorage scene.trace = off) gives. */
  traceOff: false,
  /** Takes the device for one the layer does not support: no such device to test on. */
  traceUnsupported: false,
  /** The layers the world-space layer's texture arrays may have, instead of the device's (render/trace/maps.ts): what does not fit. */
  traceMapLayers: null as number | null,
  /** Holds each build's answer this long: preparing, and an export's wait running out. */
  traceDelayMs: 0,
  /** What the viewport's layer did last (render/trace/base.ts), e2e only. */
  traceStats: null as unknown,
  /** Set to [] and an export's layer, as it turns ready, adds a digest of each of its buffers (render/trace/base.ts): two exports laid out alike or not. */
  traceDigests: null as Record<string, string>[] | null,
  /** Export layers that let their CPU arrays go after a frame (render/trace/base.ts drawn, design A5). */
  traceDropped: 0,
  /** A ray that runs out of goes past clip's cut faces (render/trace/hit.ts CUT_RETRIES) taken as hitting nothing, set before the layer's shaders are built: the leak C5c1's design rules out, for the e2e to see that it catches one. */
  traceCutsLeak: false,
  /** The reflections' hits shaded another way than lit (render/trace/hit.ts ShadeMode), set before their shader is built: what a defect comes from. */
  traceShade: null as ShadeMode | null,
  /** The viewport's layer against its raster, a primary ray a pixel (render/trace/checks.ts; Viewport.tsx LookView, e2e only); null till it is ready. */
  traceDepth: null as ((width?: number, bias?: number) => Promise<DepthCheck | null>) | null,
  /**
   * Set before an export: its first lit picture drawn with the probes reads, after its last frame, the regions'
   * (fractions of the picture: x0, y0, x1, y1) irradiance from the probes and from a per-pixel reference
   * (render/trace/checks.ts probeCheck; host/render.ts shoot) into result.
   */
  probeRegions: null as { regions: Record<string, readonly number[]>; width?: number; passes?: number; bounces?: number; terminal?: 'probes' | 'zero'; result?: unknown } | null,
  /** Q2 A/B comparison: bypasses rough glossy probe fallback in mergeReflectWithEnv when true. */
  probeDisableRoughFallback: false,
  /** S2-U7's comparison: the probes' light times the SSGI's AO at this radius in metres (render/realtimeGI.ts), set before a picture's pipeline is built; null, as shipped. */
  probeAO: null as number | null,
  /** What the probes trace (render/trace/base.ts handle): the proxies, as always; 'original' at tier 1 traces the original instead, for S2's AC-S2-8. */
  probeLayer: 'proxy' as 'proxy' | 'original',
  /** S2-U9's comparison: a picture's probes after its warm-up updated or frozen, in place of engines.ts PICTURE_AFTER_WARMUP; null, as shipped. */
  probeAfterWarm: null as 'update' | 'freeze' | null,
  /** The last picture's warm-up (host/render.ts shoot): its ms, the GPU's work waited for, and the levels it warmed; null without the probes. */
  lastWarm: null as { ms: number; levels: number; after?: unknown; digests?: string[] } | null,
  /** The probes kept and stepped but not drawn: the layer's reflections alone (e2e only: AC-S2-4's which half). */
  probesOff: false,
  /** Set, and a picture digests its probes' buffers after the warm-up and after its last frame into lastWarm.digests (e2e only: AC-S2-4's which half). */
  probeDigest: false,
  /** Lit pictures drawn with the probes, over the page's life (host/render.ts shoot): an export drew them. */
  picturesWithProbes: 0,
  /** S2-U5's comparison: the viewport's probes keep this much history in the A0 updates after an edit (render/probes/kernels.ts); null, none, as shipped. */
  probeFollow: null as number | null,
  /** The viewport asks for no frame of its own while set: the e2e draws them one at a time (redrawViewport), reading between (AC-S2-3). */
  viewportHold: false,
  /** Asks the viewport for a frame (R3F's invalidate; Viewport.tsx LookView, e2e only). */
  invalidateViewport: null as (() => void) | null,
  /** The frames the viewport draws on its own once still (SceneRenderer.settleFrames; Viewport.tsx LookView, e2e only). */
  viewportSettle: 0,
  /** The viewport's picture as the probes light it, width pixels across: each pixel's irradiance luminance, −1 where nothing is hit (render/trace/checks.ts probeView; Viewport.tsx LookView, e2e only); null without. */
  probeView: null as ((width?: number) => Promise<{ width: number; height: number; serial: number; lumas: number[] } | null>) | null,
  /** The viewport's probes read back: each level drawn's mean irradiance as stored over the probes on and gathered (Viewport.tsx LookView, e2e only); null without. */
  probeMean: null as (() => Promise<{ serial: number; levels: number[][]; ages: { data: number; edit: number }[] } | null>) | null,
  /** The same rays shaded at their hits against the raster, mesh by mesh (AC-S1-2; as traceDepth). */
  traceHits: null as ((width?: number, turn?: [number, number, number]) => Promise<HitReport | null>) | null,
  /** The viewport's area lights' faces and their icons' outlines, each as its world half width and height, metres (scene-area-light AC-S2-1; Viewport.tsx LookView, e2e only). */
  areaFaces: null as (() => { lights: number[][]; outlines: number[][] }) | null,
  /** Pose mode's bones as drawn: each head's world position and its point on screen, pixels (scene-pose-mode; Viewport.tsx Controller, e2e only); null outside pose mode. */
  poseBones: null as (() => Record<string, { world: number[]; screen: number[] }> | null) | null,
  /** Bone drag refit timings (scene-pose-mode AC-8): cumulative ms over refitted frames. */
  poseDrag: { frames: 0, skinMs: 0, refitMs: 0, uploadMs: 0 } as { frames: number; skinMs: number; refitMs: number; uploadMs: number },
  /** Refit triangle cap override for AC-8 benchmarking; null uses capacity.ts REFIT_TRIANGLES. */
  refitTriangles: null as number | null,
  /** Q1-U2 comparison: export reflection mode override; null uses DEFAULT_EXPORT_REFLECT_MODE ('raw-history'). */
  exportReflectMode: null as ExportReflectMode | null,
  /** Q1-U2 comparison: optional export SafeSharpenNode sharpness stops (e.g. 2.2); null disables export RCAS. */
  exportSharpen: null as number | null,
  /** Q4 e2e only: disables traced shadow mask when true (A/B comparison against Q1 PCSS baseline). */
  tracedShadowsOff: false,
  finalGatherOff: false,
  /** Physical-sky pictures use the same guard as the viewport. Set false only for offscreen baseline comparisons. */
  probeLeakGuard: true,
  breakFinalGatherPipeline: false as boolean | 'gather' | 'filter',
  fgPassOrderLog: null as { label: string; frameId: number; triangles: number; draws: number }[] | null,
  finalGatherCapture: null as ((renderer: WebGPURenderer, gi: import('./realtimeGI.ts').RealtimeGI, k: number) => void) | null,
  /** Q4 e2e only: injects a real WebGPU validation failure on `traced_shadow_mask` pipeline creation. */
  breakShadowMaskPipeline: false,
  /** Q4 e2e only: records the exact pass execution sequence per frame (e.g. ['prepass','shadowMask','lit']). */
  passOrderLog: null as string[] | null,
}

let pendingPoseSkinMs = 0
let poseDragUploading = false

/** Records CPU skinning time for the current bone drag frame (objects/SkinnedModel.tsx). */
export function recordPoseSkin(ms: number) {
  pendingPoseSkinMs += ms
}

/** Records a refitted drag frame's BVH refit time and arms trace buffer upload timing (render/trace/base.ts). */
export function recordPoseRefit(ms: number) {
  const d = gpuTestHooks.poseDrag
  d.frames++
  d.skinMs += pendingPoseSkinMs
  pendingPoseSkinMs = 0
  d.refitMs += ms
  poseDragUploading = true
  if ((import.meta as { env?: { DEV?: boolean } }).env?.DEV && d.frames % 60 === 0) {
    console.info(
      `[poseDrag] ${d.frames} frames — avg skin ${(d.skinMs / d.frames).toFixed(2)} ms, refit ${(d.refitMs / d.frames).toFixed(2)} ms, upload ${(d.uploadMs / d.frames).toFixed(2)} ms`,
    )
  }
}

/** Clears pending bone drag timing state on non-refit frames or drag end. */
export function endPoseDragFrame() {
  poseDragUploading = false
  pendingPoseSkinMs = 0
}
// The e2e fixture page sets __sceneTest before the editor loads, and __sceneGPUHooks for switches the viewport's device is made with (?gpu=…).
const fixture = globalThis as { __sceneTest?: boolean; __sceneGPUHooks?: Partial<typeof gpuTestHooks> }
if (fixture.__sceneTest) Object.assign(globalThis, { __sceneGPU: Object.assign(gpuTestHooks, fixture.__sceneGPUHooks) })

/**
 * The viewport's answer to each lost device: draw again on a new one, until
 * the third loss within 10 seconds, when a device that keeps failing is not
 * worth another try (Epic design「设备丢失」).
 */
export function lossCounter(windowMs = 10_000, limit = 3): (now: number) => 'rebuild' | 'stop' {
  const times: number[] = []
  return (now) => {
    times.push(now)
    while (now - times[0] >= windowMs) times.shift()
    return times.length >= limit ? 'stop' : 'rebuild'
  }
}

const byRenderer = new WeakMap<object, SceneGPU>()

/** The SceneGPU a renderer was made by: R3F hands components the bare renderer. */
export function gpuOf(renderer: object): SceneGPU {
  const g = byRenderer.get(renderer)
  if (!g) throw new Error('渲染器不是由 createRenderer 创建的')
  return g
}

/** gpuTestHooks.cold: every material's output salted, once a page. */
function saltMaterials() {
  const proto = NodeMaterial.prototype as unknown as { setupOutput: (builder: NodeBuilder, output: TSLNode) => unknown; salted?: true }
  if (proto.salted) return
  const salt = Math.floor(Math.random() * 1000) + 1
  const setupOutput = proto.setupOutput
  const { float, vec4 } = tsl as unknown as Record<string, (...a: unknown[]) => TSLNode>
  proto.setupOutput = function (builder, output) {
    // A colour only: a pass whose output is not a plain vec4 (the volumes' march) keeps its own.
    const plain = (output as unknown as { getNodeType(b: NodeBuilder): string }).getNodeType(builder) === 'vec4'
    return setupOutput.call(this, builder, plain ? vec4(output.rgb.mul(float(1 + salt * 2 ** -23)), output.a) : output)
  }
  proto.salted = true
}

export async function createRenderer(options: GPUOptions): Promise<SceneGPU> {
  const g = await make(options)
  byRenderer.set(g.renderer, g)
  return g
}

async function make({ canvas, alpha = false, antialias = false, output, role, sharedViews }: GPUOptions): Promise<SceneGPU> {
  const found = gpuTestHooks.forceWebGL ? null : await adapter()
  const limits = found?.limits
  // The adapter's storage limits too: the world-space layer binds buffers of up to a GiB and more, six in one fragment.
  const requiredLimits = limits
    ? {
        maxTextureDimension2D: Math.min(limits.maxTextureDimension2D, textureCeiling),
        maxBufferSize: limits.maxBufferSize,
        maxStorageBufferBindingSize: limits.maxStorageBufferBindingSize,
        maxStorageBuffersPerShaderStage: limits.maxStorageBuffersPerShaderStage,
        // The world-space layer's texture arrays (render/trace/maps.ts).
        maxTextureArrayLayers: limits.maxTextureArrayLayers,
      }
    : undefined
  const renderer = new WebGPURenderer({ canvas, alpha, antialias, requiredLimits, forceWebGL: gpuTestHooks.forceWebGL || !found })
  await renderer.init()
  // The document's lights and the skies' sun and moon have a size (render/lightModel/).
  installLightModel(renderer)
  installTransparentFog()
  if (gpuTestHooks.cold) saltMaterials()
  const internals = renderer as unknown as Internals
  internals._animation?.stop()
  // drei's GizmoViewport reads the WebGL renderer's capabilities.
  Object.assign(renderer, { capabilities: { getMaxAnisotropy: () => renderer.getMaxAnisotropy() } })
  if (output === 'pipeline') {
    renderer.toneMapping = NoToneMapping
    renderer.outputColorSpace = LinearSRGBColorSpace
  }
  const backendInfo = renderer.backend as { isWebGPUBackend?: boolean; compatibilityMode?: boolean | null; device?: { destroy(): void; limits: StorageLimits & { maxTextureDimension2D: number } } }
  const backend = backendInfo.isWebGPUBackend ? 'webgpu' : 'webgl2'
  const gl = backend === 'webgl2' ? (renderer.getContext() as WebGL2RenderingContext) : null
  const maxTextureSize = Math.min(backendInfo.device?.limits.maxTextureDimension2D ?? (gl?.getParameter(gl.MAX_TEXTURE_SIZE) as number | undefined) ?? 4096, gpuTestHooks.textureLimit ?? Infinity)
  console.info(`scene renderer (${role}): ${backend}${backendInfo.compatibilityMode ? ' compatibility' : ''}`)

  const device = deviceState(() => gl?.isContextLost() ?? false)
  // Both backends report through onDeviceLost; three's own handler marks the
  // renderer lost (render() then does nothing) and filters out dispose().
  const original = renderer.onDeviceLost.bind(renderer)
  renderer.onDeviceLost = (info) => {
    if (device.isLost() || device.disposed) return
    original(info)
    device.markLost()
  }
  const loseNow = () => {
    if (device.isLost() || device.disposed) return
    // The same path a real loss takes; destroy() alone is filtered out as a dispose.
    renderer.onDeviceLost({ api: backend === 'webgpu' ? 'WebGPU' : 'WebGL', message: 'test', reason: 'unknown', originalEvent: null })
    if (gl) gl.getExtension('WEBGL_lose_context')?.loseContext()
    else backendInfo.device?.destroy()
  }
  const hook = { role, info: renderer.info, lose: (afterCaptures = 0) => device.loseAfter(afterCaptures, loseNow), programs: 0 }
  // Info.createProgram is three's (Pipelines calls it for each program it builds), untyped in @types/three.
  const info = renderer.info as unknown as { createProgram(program: unknown): void }
  const createProgram = info.createProgram.bind(info)
  info.createProgram = (program) => {
    hook.programs++
    createProgram(program)
  }
  gpuTestHooks.live.add(hook)
  const armed = gpuTestHooks.armed.get(role)
  if (armed !== undefined) {
    gpuTestHooks.armed.delete(role)
    hook.lose(armed)
  }

  const frame = () => {
    const f = internals._nodes?.nodeFrame
    if (!f) throw new Error('three 的帧状态不可用')
    return f
  }

  // holdCanvas: draws and clears with no target of their own (the canvas's) do nothing till the next frame.
  let held = false
  const toCanvas = () => held && renderer.getRenderTarget() === null
  const render = renderer.render.bind(renderer)
  renderer.render = (scene, camera) => {
    if (!toCanvas()) render(scene, camera)
  }
  const clear = renderer.clear.bind(renderer)
  renderer.clear = (color, depth, stencil) => {
    if (!toCanvas()) clear(color, depth, stencil)
  }

  // The pipeline last built for each watched material, to tell whether it failed (pipelineFailed).
  const watched = new WeakMap<object, object>()
  // Pending validation fences queued after watchPipeline === true builds (waitWatchedPipelines).
  const pendingValidations = new Set<Promise<unknown>>()
  // Device-scoped latch for uncaptured errors belonging to traced_shadow_mask (Q4 J6 isolation).
  let shadowMaskError = false
  let finalGatherError = false
  // The probes' compute pipelines, by kernel name: the last built of each.
  const computes = new Map<string, object>()
  const pipelines = renderer.backend as unknown as PipelineBackend
  if (backend === 'webgpu') {
    const webgpuDevice = backendInfo.device as
      | {
          pushErrorScope?(filter: string): void
          popErrorScope?(): Promise<unknown>
        }
      | undefined
    const trackFence = (p: Promise<unknown>) => {
      const safe = p.then(
        () => undefined,
        () => undefined,
      )
      pendingValidations.add(safe)
      void safe.finally(() => pendingValidations.delete(safe))
    }
    const createProgram = (renderer.backend as unknown as { createProgram?(p: { stage?: string; name?: string; code?: string }): void }).createProgram
    if (typeof createProgram === 'function') {
      const origCreateProgram = createProgram.bind(renderer.backend)
      ;(renderer.backend as unknown as { createProgram(p: { stage?: string; name?: string; code?: string }): void }).createProgram = (program) => {
        // Q4 e2e hook: inject a real WebGPU WGSL/pipeline validation failure on traced_shadow_mask without touching TraceBase.
        if (gpuTestHooks.breakShadowMaskPipeline && program.stage === 'fragment' && program.name === 'traced_shadow_mask' && typeof program.code === 'string') {
          program.code = program.code.replace('@fragment', '@fragment /* broken_q4_test */ INVALID_WGSL_TOKEN')
        }
        const fail = gpuTestHooks.breakFinalGatherPipeline
        const target = fail === 'filter' ? 'traced_final_gather_filter' : 'traced_final_gather'
        if (fail && program.stage === 'fragment' && program.name === target && typeof program.code === 'string') {
          program.code = program.code.replace('@fragment', '@fragment INVALID_Q5_TEST')
        }
        return origCreateProgram(program)
      }
    }
    const create = pipelines.createRenderPipeline.bind(pipelines)
    pipelines.createRenderPipeline = (renderObject, promises) => {
      const prevLen = Array.isArray(promises) ? promises.length : -1
      create(renderObject, promises)
      if (renderObject.material.userData.watchPipeline === true) {
        watched.set(renderObject.material, renderObject.pipeline)
        if (Array.isArray(promises) && promises.length > prevLen) {
          // Async pipeline path: Three's pushed promise resolves strictly after its await popErrorScope() sets pipelineData.error.
          for (let i = prevLen; i < promises.length; i++) trackFence(promises[i] as Promise<unknown>)
        } else if (webgpuDevice?.pushErrorScope && webgpuDevice?.popErrorScope) {
          // Sync pipeline path: Three already called popErrorScope().then(...); queue an empty FIFO validation fence behind it.
          webgpuDevice.pushErrorScope('validation')
          trackFence(webgpuDevice.popErrorScope())
        }
      }
    }
    // Also watch renderer._pipelines.getForRender cache hits so subsequent shots reusing a failed cached pipeline detect it (Q4 design §5.1).
    const renderPipelines = (
      renderer as unknown as {
        _pipelines?: {
          getForRender?(renderObject: { material?: { userData?: Record<string, unknown> } }, promises?: unknown): object
        }
      }
    )._pipelines
    if (renderPipelines && typeof renderPipelines.getForRender === 'function') {
      const getForRender = renderPipelines.getForRender.bind(renderPipelines)
      renderPipelines.getForRender = (renderObject, promises) => {
        const pipeline = getForRender(renderObject, promises)
        if (renderObject?.material?.userData?.watchPipeline === true && pipeline) {
          watched.set(renderObject.material, pipeline)
        }
        return pipeline
      }
    }
    const createCompute = pipelines.createComputePipeline.bind(pipelines)
    pipelines.createComputePipeline = (pipeline, bindings, promises) => {
      createCompute(pipeline, bindings, promises)
      const name = pipeline.computeProgram.name ?? ''
      if (name.startsWith('probe_')) computes.set(name, pipeline)
    }
    const uploader = renderer.backend as unknown as { updateAttribute?(attribute: { name?: string }): void }
    if (typeof uploader.updateAttribute === 'function') {
      const updateAttribute = uploader.updateAttribute.bind(uploader)
      uploader.updateAttribute = (attribute) => {
        if (!poseDragUploading || !attribute?.name?.startsWith('trace_')) return updateAttribute(attribute)
        const t0 = performance.now()
        updateAttribute(attribute)
        gpuTestHooks.poseDrag.uploadMs += performance.now() - t0
      }
    }
  }
  const errorListeners = new Set<(message: string) => void>()
  const onError = internals.onError.bind(renderer)
  internals.onError = (info) => {
    const msg = info.message ?? ''
    const pass = isolatedTracePassErrors(msg)
    if (pass.shadow) shadowMaskError = true
    if (pass.gather) finalGatherError = true
    onError(info)
    for (const l of errorListeners) l(msg)
  }

  const compatibility = backendInfo.compatibilityMode === true || gpuTestHooks.forceCompatibility
  const lifetime = buildLifetime(renderer)
  // Three r186 WebGLBackend.dispose() is async and already calls WEBGL_lose_context after super.dispose()
  // and textureUtils.dispose(); do not force a premature synchronous loseContext() ahead of rawDispose().
  const dispose = bindUnifiedDispose(renderer, lifetime, device, () => {
    gpuTestHooks.live.delete(hook)
  })
  const gpu: SceneGPU = {
    sharedViews,
    renderer,
    backend,
    compatibility,
    maxTextureSize,
    trace: capabilityOf({ backend, compatibility, limits: backendInfo.device?.limits ?? null, unsupported: gpuTestHooks.traceUnsupported }),
    isLost: () => lifetime.closed || device.isLost(),
    lost: device.lost,
    capture: (draw, type, quality) => {
      if (lifetime.closed) throw new DeviceLostError()
      return device.capture(draw, () => {
        const canvas = renderer.domElement
        if (typeof OffscreenCanvas !== 'undefined' && canvas instanceof OffscreenCanvas) {
          return canvas.convertToBlob({ type, quality })
        }
        // A high-resolution PNG can run into hundreds of MiB. Encode its
        // bitmap directly to a Blob to avoid the base64 URL and byte copies.
        if (type === 'image/png' && Math.max(canvas.width, canvas.height) >= 4096) {
          return canvasPngBlob(canvas, device, () => lifetime.closed)
        }
        return canvasBlob(canvas, type, quality)
      })
    },
    compiler: null,
    async compile(scene, camera) {
      if (lifetime.closed) return
      if (backend !== 'webgpu' && typeof document !== 'undefined' && document.hidden) return
      gpuTestHooks.compiling++
      gpuTestHooks.compiles++
      try {
        await lifetime.track(gpu.compiler ? gpu.compiler() : renderer.compileAsync(scene, camera))
      } finally {
        gpuTestHooks.compiling--
      }
    },
    async settle() {
      if (lifetime.closed || device.isLost() || device.disposed) return
      const queue = (backendInfo.device as { queue?: { onSubmittedWorkDone(): Promise<void> } } | undefined)?.queue
      if (queue) return queue.onSubmittedWorkDone()
      if (!gl) return
      const sync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0)
      if (!sync) return
      gl.flush()
      try {
        while (!gl.isContextLost() && gl.clientWaitSync(sync, 0, 0) === gl.TIMEOUT_EXPIRED) await backgroundTicker().wait(1)
      } finally {
        gl.deleteSync(sync)
      }
    },
    advanceFrame() {
      held = false
      const f = frame()
      advance(f)
      internals.info.frame = f.frameId
    },
    holdCanvas() {
      held = true
    },
    resetFrames() {
      reset(frame())
      internals.info.frame = 0
    },
    cache: (key, create) => {
      if (lifetime.closed) throw new DeviceLostError()
      return device.cache(key, create)
    },
    release: (attribute) => void internals._attributes?.delete(attribute),
    pipelineFailed(material) {
      const p = watched.get(material)
      return p !== undefined && pipelines.get(p).error === true
    },
    computeFailed() {
      for (const p of computes.values()) if (pipelines.get(p).error === true) return true
      return false
    },
    shadowMaskFailed() {
      return shadowMaskError
    },
    finalGatherFailed() {
      return finalGatherError
    },
    async waitWatchedPipelines() {
      if (lifetime.closed || device.isLost() || device.disposed) return
      while (pendingValidations.size > 0 && !lifetime.closed && !device.isLost() && !device.disposed) {
        const batch = [...pendingValidations]
        await Promise.all(batch)
      }
      // Yield one microtask so Three's own popErrorScope().then() callback has latched pipelineData.error.
      await Promise.resolve()
    },
    onError(listener) {
      errorListeners.add(listener)
      return () => errorListeners.delete(listener)
    },
    dispose,
  }
  return gpu
}

/**
 * Binds Three's bare `renderer.dispose()` (called by R3F on unmount) and `SceneGPU.dispose()`
 * onto one strictly idempotent teardown path: captures `rawDispose`, closes `BuildLifetime`
 * once (releasing device caches and awaiting `rawDispose()` without recursion after in-flight
 * async compiles settle), and overwrites `renderer.dispose`.
 */
export function bindUnifiedDispose(
  renderer: Pick<WebGPURenderer, 'dispose'>,
  lifetime: BuildLifetime,
  device: Pick<DeviceState, 'dispose'>,
  onDisposeStart: () => void,
  onAfterRawDispose?: () => void,
): () => void {
  const rawDispose = renderer.dispose.bind(renderer)
  let disposed = false
  let done: Promise<void> | null = null
  const teardown = (): Promise<void> => {
    if (disposed) return done ?? Promise.resolve()
    disposed = true
    onDisposeStart()
    // compute compilation cannot be cancelled in three r186. Its shaders may still reference the cached trace
    // layer, so keep both the device and its cached resources until those builds (and their cleanup) finish.
    let rawDone: Promise<void> = Promise.resolve()
    const closed = lifetime.close(() => {
      device.dispose()
      rawDone = Promise.resolve(rawDispose()).then(() => {
        onAfterRawDispose?.()
      })
    })
    done = closed ? closed.then(() => rawDone) : rawDone
    return done
  }
  renderer.dispose = teardown
  return () => {
    void teardown()
  }
}

export type DeviceState = {
  isLost(): boolean
  readonly lost: Promise<DeviceLostError>
  readonly disposed: boolean
  markLost(): void
  /** Draws, then encodes unless the device is lost by then; a lost device throws DeviceLostError. */
  capture<T>(draw: () => void, encode: () => T): T
  cache<T extends { dispose(): void }>(key: string, create: () => T): T
  /** Calls lose now, or right after that many more captures have drawn. */
  loseAfter(captures: number, lose: () => void): void
  dispose(): void
}

/**
 * What a device's holder tracks besides the renderer: whether it is lost,
 * the resources that die with it, and the test hook's countdown.
 * contextLost reads a WebGL context's own flag, which is set at once, where
 * onDeviceLost arrives in a later task.
 */
export function deviceState(contextLost: () => boolean = () => false): DeviceState {
  let lost = false
  let disposed = false
  let settle: (err: DeviceLostError) => void = () => {}
  const promise = new Promise<DeviceLostError>((resolve) => (settle = resolve))
  const cached = new Map<string, { dispose(): void }>()
  const release = () => {
    for (const c of cached.values()) c.dispose()
    cached.clear()
  }
  let countdown = 0
  let pending: (() => void) | null = null
  const isLost = () => lost || contextLost()
  return {
    isLost,
    lost: promise,
    get disposed() {
      return disposed
    },
    markLost() {
      if (lost || disposed) return
      lost = true
      release()
      settle(new DeviceLostError())
    },
    capture(draw, encode) {
      if (isLost()) throw new DeviceLostError()
      draw()
      if (pending && --countdown === 0) {
        const lose = pending
        pending = null
        lose()
      }
      if (isLost()) throw new DeviceLostError()
      return encode()
    },
    cache(key, create) {
      if (lost || disposed) throw new DeviceLostError()
      let c = cached.get(key)
      if (!c) {
        c = create()
        cached.set(key, c)
      }
      return c as ReturnType<typeof create>
    },
    loseAfter(captures, lose) {
      if (captures > 0) {
        countdown = captures
        pending = lose
      } else lose()
    },
    dispose() {
      disposed = true
      release()
    },
  }
}

/**
 * The canvas as an image file, encoded now. toBlob encodes in an idle task,
 * which a background tab starts only after a throttled timeout: a hidden
 * page running the assistant's jobs would wait a second or more per image.
 */
export function canvasBlob(canvas: HTMLCanvasElement, type: string, quality?: number): Blob {
  const url = canvas.toDataURL(type, quality)
  if (!url.startsWith(`data:${type};base64,`)) {
    throw new Error('图片编码失败')
  }
  const text = atob(url.slice(url.indexOf(',') + 1))
  const bytes = new Uint8Array(text.length)
  for (let i = 0; i < text.length; i++) bytes[i] = text.charCodeAt(i)
  return new Blob([bytes], { type })
}

/**
 * Encodes a high-resolution canvas bitmap as PNG via toBlob while racing GPU
 * device loss so callers can recover instead of hanging or misclassifying it.
 */
export function canvasPngBlob(
  canvas: Pick<HTMLCanvasElement, 'toBlob'>,
  device: Pick<DeviceState, 'isLost' | 'lost'>,
  isClosed: () => boolean = () => false,
): Promise<Blob> {
  if (isClosed() || device.isLost()) return Promise.reject(new DeviceLostError())
  const encoded = new Promise<Blob>((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (isClosed() || device.isLost()) reject(new DeviceLostError())
      else if (blob?.type === 'image/png') resolve(blob)
      else reject(new Error('PNG 编码失败'))
    }, 'image/png')
  })
  return Promise.race([
    encoded,
    device.lost.then((err) => {
      throw err
    }),
  ])
}
